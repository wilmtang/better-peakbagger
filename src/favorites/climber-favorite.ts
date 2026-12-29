// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — custom favorite toggle on public climber pages.

import { settings as S } from '../settings/settings.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { favoriteClimbers as F } from './favorite-climbers.ts';
import { fetchPeakbaggerDocument } from '../peakbagger/peakbagger-request.ts';
import { peakbaggerError } from '../peakbagger/peakbagger-error.ts';
import { numericParam, ownerClimberId } from '../profile/profile-backup-core.ts';
import { observeClimberMembership, type ClimberMembershipState } from './climber-membership.ts';
import { changeBuddy, applyBuddyProfileState } from './buddy-client.ts';
import { climberProfileFeedback } from './climber-profile-feedback.ts';
import { reserveBuddyPresentation } from './buddy-presentation.ts';
import { buddyIntentState } from './climber-card-state.ts';
import { beginBuddyCacheRead, publishBuddyCache } from './buddy-cache.ts';

const fetchDocument = fetchPeakbaggerDocument as unknown as (
    url: string | null,
    options?: { kind?: string; signal?: AbortSignal },
) => Promise<{ kind: string; error?: { code?: string }; document?: Document }>;

interface FavoriteEntry {
    cid: number;
    name: string;
    addedAt: number;
    source: string;
}

interface FavoritesList {
    schemaVersion: number;
    entries: FavoriteEntry[];
}

type MembershipState = ClimberMembershipState;

interface PendingBuddyMutation {
    action: 'add' | 'remove';
    cid: number;
}

interface SavedBuddyAttributes {
    title: string | null;
    disabled: string | null;
    description: string | null;
    /** The unavailable reason this copy last wrote into the title. */
    reason: string | null;
}

type BuddyControlElement = HTMLElement & {
    disabled?: boolean;
    id: string;
    value?: string;
    form?: HTMLFormElement | null;
};

type FavoriteMutation =
    | { kind: 'add'; entry: FavoriteEntry }
    | { kind: 'remove'; cid: number };

const BUDDY_MUTATION_SESSION_KEY = 'bpbPendingBuddyMutation';
const BUDDY_MUTATION_MAX_AGE_MS = 5 * 60 * 1000;
const BUDDY_CONTROL_SELECTOR = F.BUDDY_CONTROL_SELECTOR;

(() => {
    'use strict';

    const pageCid = numericParam(location.href, 'cid', document.baseURI);
    const ownCid = ownerClimberId(document);
    const heading = document.querySelector('#TitleLabel h1');
    const host = heading?.parentElement;
    const name = F.climberNameFromDocument(document);
    if (pageCid == null || pageCid === ownCid || !heading || !host || !name) return;
    const feedback = climberProfileFeedback();

    let mode = Schema.DEFAULTS.favoritesSource;
    let favorites = F.cleanFavorites(null) as FavoritesList;
    let button: HTMLButtonElement | null = null;
    let busy = false;
    let errorMessage = '';
    let activeBuddyMutation: PendingBuddyMutation | null = null;
    let membership: MembershipState | null = null;
    // Serialize postback refreshes so an overlapping remove never begins its cache
    // epoch while an earlier add refresh is still reading or publishing.
    let buddyRefreshQueue: Promise<void> = Promise.resolve();
    const buddyTitles = new WeakMap<Element, SavedBuddyAttributes>();
    const busyBuddyAria = new WeakMap<Element, string | null>();
    const ignoreSaving = () => document.getElementById('bpb-climber-ignore')?.getAttribute('aria-busy') === 'true';
    const buddyLock = () => buddyIntentState({ cid: pageCid, ownerCid: ownerClimberId(document), membership });
    const buddyActionBlocked = () => {
        const view = buddyLock();
        return view.buddyInFlight || view.buddyCheckBlocked;
    };
    const additionBlocked = () => ignoreSaving() || !membership?.ignored || !!membership.error || !!membership.blockedIds?.has(pageCid);
    const blockedReason = () => ignoreSaving()
        ? 'Saving ignored climbers…'
        : membership?.error || (!membership?.ignored
            ? 'Loading climber lists…'
            : membership.ignored.entries.some(entry => entry.cid === pageCid)
                ? `Unignore ${name} before adding to favorites or your Buddy List.`
                : 'Finish the pending ignored-climber sync before adding to favorites or your Buddy List.');
    const setAttribute = (element: Element, attribute: string, value: string | null) => {
        if (element.getAttribute(attribute) === value) return;
        if (value === null) element.removeAttribute(attribute);
        else element.setAttribute(attribute, value);
    };

    const mutateFavorites = async (mutation: FavoriteMutation): Promise<FavoritesList> => {
        const response = await chrome.runtime.sendMessage({
            type: F.MUTATION_MESSAGE_TYPE,
            mutation,
        }) as { ok?: boolean; favorites?: unknown; error?: { message?: string } } | undefined;
        if (!response?.ok) throw new Error(response?.error?.message || 'Favorite climbers are unavailable.');
        favorites = F.cleanFavorites(response.favorites) as FavoritesList;
        return favorites;
    };

    const takePendingBuddyMutation = (): PendingBuddyMutation | null => {
        let raw: string | null = null;
        try {
            raw = sessionStorage.getItem(BUDDY_MUTATION_SESSION_KEY);
            sessionStorage.removeItem(BUDDY_MUTATION_SESSION_KEY);
        } catch { return null; }
        if (!raw) return null;
        let value: { version?: unknown; cid?: unknown; action?: unknown; at?: unknown } | null = null;
        try { value = JSON.parse(raw); }
        catch { return null; }
        const age = Date.now() - Number(value?.at);
        return value?.version === 1
            && value.cid === pageCid
            && (value.action === 'add' || value.action === 'remove')
            && Number.isFinite(age) && age >= 0 && age <= BUDDY_MUTATION_MAX_AGE_MS
            ? { action: value.action, cid: pageCid }
            : null;
    };

    const buddyActionForControl = F.buddyControlAction as (control: Element | null | undefined) => 'add' | 'remove' | null;

    const buddyControls = (root: Node | null | undefined): BuddyControlElement[] => {
        const controls: BuddyControlElement[] = [];
        if (root && root instanceof Element && root.matches?.(BUDDY_CONTROL_SELECTOR)) {
            controls.push(root as BuddyControlElement);
        }
        if (root && 'querySelectorAll' in root && typeof root.querySelectorAll === 'function') {
            controls.push(...(root.querySelectorAll(BUDDY_CONTROL_SELECTOR) as NodeListOf<BuddyControlElement>));
        }
        return controls;
    };

    const decorateBuddyControls = (root: Node | null | undefined) => {
        for (const control of buddyControls(root)) {
            const action = buddyActionForControl(control);
            if (!action) continue;
            control.classList.add('bpb-native-buddy-action');
            reserveBuddyPresentation(control);
            if (buddyActionBlocked() || (action === 'add' && additionBlocked())) {
                if (!buddyTitles.has(control)) {
                    buddyTitles.set(control, {
                        title: control.getAttribute('title'),
                        disabled: busyBuddyAria.has(control)
                            ? busyBuddyAria.get(control) ?? null
                            : control.getAttribute('aria-disabled'),
                        description: control.getAttribute('aria-describedby'),
                        reason: null,
                    });
                }
                const saved = buddyTitles.get(control)!;
                const reason = buddyActionBlocked()
                    ? buddyLock().buddyCheckBlocked
                        ? 'Check buddy status from the original account.'
                        : 'Buddy change in progress.'
                    : blockedReason();
                // The store and an unpacked build can both be enabled, each with
                // its own reason. Write only a new reason, or one the other copy
                // cleared: undoing its title from the observer never ends.
                if (saved.reason !== reason || !control.dataset.bpbBuddyBlocked) {
                    saved.reason = reason;
                    setAttribute(control, 'title', reason);
                }
                control.dataset.bpbBuddyBlocked = 'true';
                setAttribute(control, 'aria-disabled', 'true');
                setAttribute(control, 'aria-describedby', [buddyTitles.get(control)?.description,
                    'bpb-climber-membership-note'].filter(Boolean).join(' '));
            } else if (buddyTitles.has(control)) {
                const original = buddyTitles.get(control)!;
                delete control.dataset.bpbBuddyBlocked;
                setAttribute(control, 'title', original.title);
                setAttribute(control, 'aria-disabled', original.disabled);
                setAttribute(control, 'aria-describedby', original.description);
                buddyTitles.delete(control);
            }
        }
    };

    const injectBuddyStyle = () => {
        if (document.getElementById('bpb-native-buddy-action-style')) return;
        const style = document.createElement('style');
        style.id = 'bpb-native-buddy-action-style';
        style.textContent = `
.bpb-native-buddy-action { transition: filter 120ms ease; }
.bpb-native-buddy-action[data-bpb-buddy-blocked] { opacity:.5; cursor:not-allowed; }
.bpb-native-buddy-action[data-bpb-buddy-pending="true"] { cursor:wait; }
.bpb-native-buddy-action:hover:not(:disabled):not([aria-disabled="true"]) { filter: brightness(.92); }
.bpb-native-buddy-action:focus-visible { outline: 2px solid #1f5597; outline-offset: 2px; }
html[data-bpb-theme="dark"] .bpb-native-buddy-action:hover:not(:disabled):not([aria-disabled="true"]) { filter: brightness(1.18); }
html[data-bpb-theme="dark"] .bpb-native-buddy-action:focus-visible { outline-color: #7ab6ff; }
@media (prefers-reduced-motion: reduce) { .bpb-native-buddy-action { transition: none; } }
`;
        document.head.appendChild(style);
    };

    const clearRememberedBuddyMutation = (mutation: PendingBuddyMutation) => {
        try {
            const raw = sessionStorage.getItem(BUDDY_MUTATION_SESSION_KEY);
            const remembered = raw ? JSON.parse(raw) as { version?: unknown; cid?: unknown; action?: unknown } : null;
            if (remembered?.version === 1
                && remembered.cid === mutation.cid
                && remembered.action === mutation.action) {
                sessionStorage.removeItem(BUDDY_MUTATION_SESSION_KEY);
            }
        } catch { /* a blocked or malformed page store needs no cleanup */ }
    };

    const rememberBuddyMutation = (control: BuddyControlElement | null | undefined) => {
        if (!control || control.disabled) return;
        const action = buddyActionForControl(control);
        if (!action) return;
        if (action === 'add') control.dataset.bpbBuddyPending = 'true';
        activeBuddyMutation = { action, cid: pageCid };
        try {
            sessionStorage.setItem(BUDDY_MUTATION_SESSION_KEY, JSON.stringify({
                version: 1,
                action,
                cid: pageCid,
                at: Date.now(),
            }));
        } catch { /* a blocked page store only disables automatic refresh */ }
    };

    const installBuddyMutationListener = () => {
        if (ownCid == null) return;
        injectBuddyStyle();
        decorateBuddyControls(document);
        // Supported real-site controls use the same reserved, confirmed path
        // as the card. Keep the legacy observer for other native markup.
        let savingBuddy = false;
        let buddyError = '';
        let buddyWarning = '';
        const saveBuddy = async (control: BuddyControlElement, checkOnly = false) => {
            if (savingBuddy) return;
            busyBuddyAria.set(control, control.getAttribute('aria-disabled'));
            savingBuddy = true;
            control.setAttribute('aria-disabled', 'true');
            control.dataset.bpbBuddyPending = 'true';
            const retry = (event: Event) => { if (event.isTrusted === true) void saveBuddy(control, true); };
            feedback.set('buddy', {
                text: checkOnly ? 'Checking buddy status…' : 'Saving buddy…',
                busy: true,
                priority: 110,
                retry: buddyError || buddyWarning ? retry : null,
                retryLabel: 'Check status',
                retryName: 'Check buddy status',
            });
            try {
                const result = await changeBuddy({
                    api: chrome,
                    target: { cid: pageCid, name },
                    ownerCid: ownCid,
                    action: control.id === 'RemoveBuddy' ? 'remove' : 'add',
                    checkOnly,
                    origin: location.origin,
                    currentOwner: () => ownerClimberId(document),
                }) as { buddy: boolean; warning?: string };
                applyBuddyProfileState(document, result.buddy);
                reserveBuddyPresentation(control);
                buddyError = '';
                buddyWarning = result.warning || '';
                feedback.set('buddy', {
                    text: buddyWarning ? 'Check lists.' : result.buddy ? 'Buddy added.' : 'Buddy removed.',
                    error: buddyWarning,
                    retry: buddyWarning ? retry : null,
                    disabled: buddyActionBlocked,
                    retryLabel: 'Check status',
                    retryName: 'Check buddy status',
                    priority: buddyWarning ? 80 : 20,
                });
                feedback.announce(buddyWarning || (result.buddy ? 'Climbing buddy added.' : 'Climbing buddy removed.'));
            } catch (error) {
                buddyError = (error as Error).message;
                feedback.set('buddy', {
                    text: 'Unconfirmed.',
                    error: buddyError,
                    retry,
                    disabled: buddyActionBlocked,
                    retryLabel: 'Check status',
                    retryName: 'Check buddy status',
                    priority: 80,
                });
                feedback.announce(buddyError);
            } finally {
                control.disabled = false;
                delete control.dataset.bpbBuddyPending;
                control.setAttribute('aria-disabled', 'false');
                savingBuddy = false;
                busyBuddyAria.delete(control);
                decorateBuddyControls(document);
            }
        };
        if (document.querySelector('#AddBuddy, #RemoveBuddy')) {
            feedback.registerBuddyCheck((event: Event) => {
                if (event.isTrusted !== true) return;
                const control = document.querySelector<BuddyControlElement>('#AddBuddy, #RemoveBuddy');
                if (control) void saveBuddy(control, true);
                else feedback.set('buddy', { text: 'Unavailable.', error: 'Open the climber profile to check buddy status.', priority: 80 });
            });
        }
        const interceptBuddy = (event: Event) => {
            const control = event.type === 'submit'
                ? ((event as SubmitEvent).submitter as BuddyControlElement | null)
                : ((event.target as Element | null)?.closest?.('#AddBuddy, #RemoveBuddy') as BuddyControlElement | null);
            if (!control || !['AddBuddy', 'RemoveBuddy'].includes(control.id)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const pending = membership?.buddyIntents?.some(entry => entry.cid === pageCid && entry.status !== 'confirmed');
            if (event.isTrusted !== true || savingBuddy || buddyActionBlocked() || (control.id === 'AddBuddy' && additionBlocked() && !pending)) return;
            void saveBuddy(control, pending);
        };
        document.addEventListener('click', interceptBuddy, true);
        document.addEventListener('submit', interceptBuddy, true);
        const observer = new MutationObserver(records => {
            for (const record of records) {
                if (record.type === 'attributes') decorateBuddyControls(record.target);
                if ((record.target as Element | null)?.id === 'bpb-climber-ignore' && record.attributeName === 'aria-busy') {
                    decorateBuddyControls(document);
                    mount();
                }
                for (const node of record.addedNodes || []) decorateBuddyControls(node);
            }
            if (!activeBuddyMutation) return;
            const expectedAction = activeBuddyMutation.action === 'add' ? 'remove' : 'add';
            if (!buddyControls(document).some(control => buddyActionForControl(control) === expectedAction)) return;
            const mutation = activeBuddyMutation;
            activeBuddyMutation = null;
            for (const control of buddyControls(document)) delete control.dataset.bpbBuddyPending;
            clearRememberedBuddyMutation(mutation);
            void refreshAfterBuddyMutation(mutation);
        });
        observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['aria-label', 'aria-busy', 'disabled', 'title', 'value'],
            childList: true,
            subtree: true,
        });
        document.addEventListener('click', (event: MouseEvent) => {
            const control = (event.target as Element | null)?.closest?.(BUDDY_CONTROL_SELECTOR) as BuddyControlElement | null;
            if (buddyActionForControl(control) && (buddyActionBlocked() || (buddyActionForControl(control) === 'add' && additionBlocked()))) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            rememberBuddyMutation(control);
        }, true);
        document.addEventListener('submit', (event: SubmitEvent) => {
            const fallback = (event.target as Element | null)?.querySelector?.('button[type="submit"], input[type="submit"], input[type="image"]') as BuddyControlElement | null;
            const control = (event.submitter as BuddyControlElement | null) || fallback;
            if (buddyActionForControl(control) && (buddyActionBlocked() || (buddyActionForControl(control) === 'add' && additionBlocked()))) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            rememberBuddyMutation(control);
        }, true);
    };

    const runRefreshAfterBuddyMutation = async (mutation: PendingBuddyMutation | null) => {
        if (!mutation || ownCid == null) return;
        try {
            const snapshot = await beginBuddyCacheRead(chrome);
            const [settings, result] = await Promise.all([
                S.get(),
                fetchDocument(F.signedInBuddyListUrl(location.origin), { kind: 'buddies' }),
            ]);
            if (result.kind !== 'ok') {
                if (result.error?.code === 'rate-limit') {
                    const message = `${peakbaggerError.message(result.error)} Your saved favorites were kept.`;
                    feedback.set('buddy', {
                        text: 'Unavailable.',
                        error: message,
                        priority: 80,
                        retryLabel: 'Check status',
                        retryName: 'Check buddy status',
                        retry: (event: Event) => {
                            if (event.isTrusted === true) void refreshAfterBuddyMutation(mutation);
                        },
                    });
                    feedback.announce(message);
                }
                return;
            }
            const responseOwner = ownerClimberId(result.document);
            if (responseOwner !== ownCid) return;
            const entries = F.parseBuddyDocument(result.document) as { cid: number; name: string }[];
            feedback.set('buddy', null);
            const target = entries.find(entry => entry.cid === pageCid);
            const confirmed = mutation.action === 'add' ? !!target : !target;
            await publishBuddyCache(chrome, snapshot, { ownerCid: ownCid, entries, fetchedAt: Date.now() });
            if (confirmed && settings.favoritesSource === 'custom') {
                if (mutation.action === 'add') {
                    await mutateFavorites({
                        kind: 'add',
                        entry: {
                            ...(target || { cid: pageCid, name }),
                            addedAt: Date.now(),
                            source: 'buddy',
                        },
                    });
                } else if (settings.removeFavoriteWhenBuddyRemoved) {
                    await mutateFavorites({ kind: 'remove', cid: pageCid });
                }
            }
        } catch { /* preserve the last valid cache and custom list on any failure */ }
    };

    const refreshAfterBuddyMutation = (mutation: PendingBuddyMutation | null): Promise<void> => {
        if (!mutation || ownCid == null) return Promise.resolve();
        const run = buddyRefreshQueue.catch(() => {}).then(() => runRefreshAfterBuddyMutation(mutation));
        buddyRefreshQueue = run;
        return run;
    };

    const pendingBuddyMutation = takePendingBuddyMutation();
    installBuddyMutationListener();
    void refreshAfterBuddyMutation(pendingBuddyMutation);

    const injectStyle = () => {
        if (document.getElementById('bpb-climber-favorite-style')) return;
        const style = document.createElement('style');
        style.id = 'bpb-climber-favorite-style';
        style.textContent = `
#TitleLabel.bpb-climber-favorite-host { display: inline-flex; align-items: center; justify-content: center;
    flex-wrap: wrap; gap: 8px; max-width: 100%; vertical-align: middle; }
#TitleLabel.bpb-climber-favorite-host > h1 { flex: 0 1 auto; min-width: 0; }
#bpb-climber-favorite { appearance: none; display: inline-flex; flex: 0 0 auto; align-items: center;
    justify-content: center; box-sizing: border-box; width: 32px; height: 32px; margin: 0; padding: 0 0 2px;
    border: 1px solid #8c8c8c; border-radius: 3px; background: #ffffff; color: #1f5597;
    font: 600 20px/1 Arial, Helvetica, sans-serif; cursor: pointer; }
#bpb-climber-favorite:hover { border-color: #1f5597; background: #e9eff7; }
#bpb-climber-favorite:focus-visible { outline: 2px solid #1f5597; outline-offset: 2px; }
#bpb-climber-favorite[aria-pressed="true"] { border-color: #1f5597; background: #1f5597; color: #fff; }
#bpb-climber-favorite:is(:disabled,[aria-disabled="true"]) { cursor: not-allowed; opacity: .58; }
#bpb-climber-favorite[aria-busy="true"] { cursor: wait; }
html[data-bpb-theme="dark"] #bpb-climber-favorite { border-color: #74787c; background: #2b2f34; color: #7ab6ff; }
html[data-bpb-theme="dark"] #bpb-climber-favorite:focus-visible { outline-color: #7ab6ff; }
html[data-bpb-theme="dark"] #bpb-climber-favorite:hover { border-color: #7ab6ff; background: #363a3d; }
html[data-bpb-theme="dark"] #bpb-climber-favorite[aria-pressed="true"] { border-color: #7ab6ff; background: #3b75bb; color: #fff; }
`;
        document.head.appendChild(style);
    };

    const included = () => favorites.entries.some(entry => entry.cid === pageCid);
    const paint = () => {
        if (!button) return;
        const active = included();
        const actionLabel = !active && additionBlocked() ? blockedReason() : active
            ? `Remove ${name} from your Better Peakbagger favorite`
            : `Add ${name} to your Better Peakbagger favorites`;
        button.textContent = active ? '★' : '☆';
        button.setAttribute('aria-pressed', String(active));
        button.setAttribute('aria-label', actionLabel);
        setAttribute(button, 'aria-busy', String(busy));
        const unavailable = busy || (!active && (additionBlocked() || favorites.entries.length >= F.LIMIT));
        button.disabled = unavailable && !busy;
        button.setAttribute('aria-disabled', String(unavailable));
        button.title = errorMessage || (!active && favorites.entries.length >= F.LIMIT
            ? `Favorites can hold up to ${F.LIMIT.toLocaleString('en-US')} climbers.`
            : actionLabel);
        button.setAttribute('aria-describedby', 'bpb-climber-membership-note');
        feedback.set('favorite', {
            text: busy ? 'Saving favorites…' : errorMessage ? 'Favorites not saved.' : '',
            error: errorMessage,
            busy,
            disabled: button.disabled && !busy,
            priority: busy ? 100 : 80,
            retry: errorMessage || busy ? () => { void toggle(); } : null,
        });
        if (errorMessage) feedback.announce(errorMessage);
    };

    const unmount = () => {
        if (button) button.remove();
        button = null;
        host.classList.remove('bpb-climber-favorite-host');
        feedback.set('favorite', null);
    };

    const toggle = async () => {
        if (busy || button?.disabled) return;
        busy = true;
        errorMessage = '';
        paint();
        try {
            if (included()) {
                await mutateFavorites({ kind: 'remove', cid: pageCid });
            } else {
                await mutateFavorites({
                    kind: 'add',
                    entry: { cid: pageCid, name, addedAt: Date.now(), source: 'manual' },
                });
            }
            feedback.announce(included() ? 'Favorite added.' : 'Favorite removed.');
        } catch (error) {
            errorMessage = (error as Error).message || 'Favorite climbers are unavailable. Try again.';
        } finally {
            busy = false;
            paint();
        }
    };

    const mount = () => {
        if (mode !== 'custom') return unmount();
        if (!button) {
            injectStyle();
            button = document.createElement('button');
            button.id = 'bpb-climber-favorite';
            button.type = 'button';
            button.addEventListener('click', () => { void toggle(); });
            host.classList.add('bpb-climber-favorite-host');
            heading.insertAdjacentElement('afterend', button);
        }
        paint();
    };

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[F.FAVORITES_KEY]) return;
        favorites = F.cleanFavorites(changes[F.FAVORITES_KEY].newValue) as FavoritesList;
        mount();
    });
    S.subscribe((settings: { favoritesSource?: unknown }) => {
        mode = Schema.favoritesSource(settings.favoritesSource);
        mount();
    });
    observeClimberMembership(chrome, (state: MembershipState) => {
        membership = state;
        if (state.favorites) favorites = state.favorites;
        decorateBuddyControls(document);
        mount();
    });

    void S.get().then(settings => {
        mode = Schema.favoritesSource(settings.favoritesSource);
        favorites = membership?.favorites || favorites;
        mount();
    }).catch(() => { unmount(); });
})();
