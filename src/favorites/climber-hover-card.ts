// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { dom as D } from '../ui/dom.ts';
import { createStableText } from '../ui/stable-text.ts';
import { settings as S } from '../settings/settings.ts';
import { createPageLifecycle } from '../ui/page-lifecycle.ts';
import { trustedAction } from '../ui/trusted-action.ts';
import { fetchPeakbaggerDocument } from '../peakbagger/peakbagger-request.ts';
import { peakbaggerError } from '../peakbagger/peakbagger-error.ts';
import { ownerClimberId } from '../profile/profile-backup-core.ts';
import { favoriteClimbers as F } from './favorite-climbers.ts';
import { observeClimberMembership, type ClimberMembershipState } from './climber-membership.ts';
import { mutateIgnored } from './ignored-client.ts';
import { climberCardTarget, climberCardState, climberFullName, climberProfileLists, SAVED_BUDDY_ACCOUNT_MESSAGE, type ClimberCardStateOptions } from './climber-card-state.ts';
import { changeBuddy, applyBuddyProfileState } from './buddy-client.ts';
import { beginBuddyCacheRead, publishBuddyCache } from './buddy-cache.ts';

const OPEN_DELAY = 1000, FOCUS_DELAY = 350, CLOSE_DELAY = 200, COPIED_DELAY = 1500;
const EXCLUDED = 'nav, header, .mainmenu, .mainbanner, [contenteditable], textarea, [data-bpb-climber-ui], #bpb-report-editor';

type ClimberTarget = NonNullable<ReturnType<typeof climberCardTarget>>;
interface ClimberRecord { anchor: HTMLAnchorElement; target: ClimberTarget; trigger: HTMLElement; host: HTMLElement;
    lists?: ReturnType<typeof climberProfileLists>; focusContext?: { row: Element; parent: Element; index: number }; }
interface CardOperation { kind: string; cid: ClimberTarget['cid']; removing?: boolean; checkOnly?: boolean; recovery?: boolean }
const COPY_ICON = 'M6.5 5.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zM3.5 10.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1';
const COPIED_ICON = 'M3 8.5l3.25 3.25L13 5';
const icon = (path: string) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16', fill: 'none', stroke: 'currentColor',
        'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    shape.setAttribute('d', path); svg.append(shape);
    return svg;
};
// The JS-inferred signature of this helper reflects its default values, not its contract.
const fetchDocument = fetchPeakbaggerDocument as unknown as (url: string, options: { kind: string; signal: AbortSignal }) =>
    Promise<{ kind: string; error?: Parameters<typeof peakbaggerError.exception>[0]; document: Document }>;

const mount = () => {
    if (window !== window.top || document.getElementById('bpb-climber-card')) return;
    const records = new Map<Element, ClimberRecord>();
    const profileLists = new Map();
    let current: ClimberRecord | null = null, membership: ClimberMembershipState | null = null, settings: ClimberCardStateOptions['settings'] = null, settingsError = '';
    let observer: ReturnType<typeof observeClimberMembership> | null = null, unsubscribe: (() => void) | null = null, settingsGeneration = 0;
    let openTimer: ReturnType<typeof setTimeout> | undefined, closeTimer: ReturnType<typeof setTimeout> | undefined, positionFrame: number | null = null, mutationFrame: number | null = null;
    let hovered: ClimberRecord | null = null, suppressed: ClimberRecord | null = null, operation: CardOperation | null = null, readController: AbortController | null = null;
    let error = '', notice = '', fullFailure = '', noticeNeedsCheck = false, active = true, explicitOpen = false;
    let focusedRecord: ClimberRecord | null = null;
    let copyState: 'idle' | 'copied' | 'manual' = 'idle', copyAttempt = 0, copyTimer: ReturnType<typeof setTimeout> | undefined;
    let copyMessage = '', announcedFailure = '';
    const listen = <E extends Event = Event>(node: EventTarget, type: string, handler: (event: E) => void, options?: AddEventListenerOptions) => {
        node.addEventListener(type, handler as EventListener, options);
        listeners.push(() => node.removeEventListener(type, handler as EventListener, options));
    };
    const listeners: (() => void)[] = [];
    const button = (text: string, props: Record<string, string> = {}) => D.element('button', { type: 'button', text, 'data-bpb-climber-ui': '', ...props });
    const title = D.element('div', { id: 'bpb-climber-card-name', class: 'bpb-climber-card-name' });
    // Pressing the name focuses this wrapper, which keeps a hovered card open
    // while a selection drag strays outside it. The name itself is a scroller.
    const nameArea = D.element('div', { class: 'bpb-climber-card-name-area', tabindex: '-1' }, [title]);
    const copyIcon = icon(COPY_ICON), copiedIcon = icon(COPIED_ICON);
    const copyButton = button('', { class: 'bpb-climber-card-copy' });
    copyButton.append(copyIcon, copiedIcon);
    const nameRow = D.element('div', { class: 'bpb-climber-card-name-row' }, [nameArea, copyButton]);
    const profile = D.element('a', { text: 'View profile ↗', class: 'bpb-climber-card-profile' });
    const ascents = D.element('a', { text: 'All ascents ↗', class: 'bpb-climber-card-profile' });
    const buddyList = D.element('a', { text: 'Buddy list ↗', class: 'bpb-climber-card-profile' });
    const reverseList = D.element('a', { text: 'Reverse buddy list ↗', class: 'bpb-climber-card-profile' });
    const links = D.element('div', { class: 'bpb-climber-card-links' }, [profile, ascents, buddyList, reverseList]);
    const closeButton = button('×', { class: 'bpb-climber-card-close', 'aria-label': 'Close climber actions' });
    const buddy = button('Add climbing buddy', { id: 'bpb-climber-card-buddy', class: 'bpb-climber-card-action bpb-climber-card-buddy' });
    const signIn = D.element('a', { class: 'bpb-climber-card-action bpb-climber-card-buddy',
        text: 'Sign in to add a climbing buddy ↗', href: `${location.origin}/Default.aspx`, hidden: '' });
    const favorite = button('Add favorite climber', { id: 'bpb-climber-card-favorite', class: 'bpb-climber-card-action' });
    const sourceText = D.element('span', { text: 'Favorites follow your Buddy List.' });
    const sourceSettings = button('Use custom favorites…', { class: 'bpb-climber-card-settings' });
    const source = D.element('div', { class: 'bpb-climber-card-source' }, [sourceText, sourceSettings]);
    const favoriteSizing = D.element('div', { class: 'bpb-climber-card-action bpb-climber-card-sizing', 'aria-hidden': 'true' });
    const sourceSizing = D.element('div', { class: 'bpb-climber-card-source-sizing bpb-climber-card-sizing', 'aria-hidden': 'true' }, [
        D.element('span', { text: sourceText.textContent }), D.element('span', { class: 'bpb-climber-card-settings-sizing', text: sourceSettings.textContent }),
    ]);
    const favoriteSlot = D.element('div', { class: 'bpb-climber-card-favorite-slot' }, [favoriteSizing, sourceSizing, favorite, source]);
    const ignore = button('Ignore climber', { id: 'bpb-climber-card-ignore', class: 'bpb-climber-card-action bpb-climber-card-ignore',
        'aria-describedby': 'bpb-climber-card-ignore-detail' });
    const actionLabels = ['Add climbing buddy', 'Remove climbing buddy', 'Check buddy status',
        'Add favorite climber', 'Remove favorite climber', 'Ignore climber', 'Unignore climber', 'Saving…', 'Checking…', 'Removing…', 'Adding…'];
    const buddyText = createStableText(buddy), favoriteText = createStableText(favorite), ignoreText = createStableText(ignore);
    for (const text of [buddyText, favoriteText, ignoreText]) text.reserve(actionLabels);
    createStableText(favoriteSizing).reserve(actionLabels);
    const detail = D.element('div', { id: 'bpb-climber-card-ignore-detail', class: 'bpb-climber-card-detail' });
    const contextSizing = D.element('div', { class: 'bpb-climber-card-detail bpb-climber-card-context-sizing' });
    createStableText(contextSizing).reserve(['Show their reports again', 'Remove from both lists to ignore', 'Remove from favorites to ignore',
        'Remove from your Buddy List to ignore', 'Refresh your Buddy List before ignoring', 'Ignored climbers can hold up to 1,500 entries.', 'Hide their reports',
        'Checking lists…', 'Check buddy status.', "Couldn't finish.", 'Settings unavailable.', 'Lists unavailable.', 'Loading lists…',
        'Buddy change in progress.', 'Check original account.', 'Unignore to add to lists.', 'Finish list sync first.',
        'Favorites are full.', 'Saved; check lists.', 'Saved.', 'Press Ctrl/Cmd+C to copy.', SAVED_BUDDY_ACCOUNT_MESSAGE]);
    const summaryText = D.element('div', { class: 'bpb-climber-card-feedback-summary' });
    const retry = button('Retry', { class: 'bpb-climber-card-retry', hidden: '' });
    const cacheRecovery = D.element('a', { class: 'bpb-climber-card-cache-recovery',
        text: 'Open saved account ↗', hidden: '', target: '_blank', rel: 'noopener noreferrer' });
    const retryText = createStableText(retry); retryText.reserve(['Check status', 'Check lists']);
    const failureText = D.element('p');
    const failureDetails = D.element('details', { class: 'bpb-climber-card-feedback-details', hidden: '' }, [
        D.element('summary', { text: 'Details' }), failureText,
    ]);
    const recovery = D.element('div', { class: 'bpb-climber-card-recovery', hidden: '' }, [retry, failureDetails, cacheRecovery]);
    const statusContext = D.element('div', { class: 'bpb-climber-card-context', tabindex: '-1', role: 'region',
        'aria-label': 'Climber status' }, [detail, summaryText]);
    const feedback = D.element('div', { class: 'bpb-climber-card-feedback', id: 'bpb-climber-card-feedback' }, [statusContext, recovery]);
    // Measure the largest footer outside layout. Placement leaves room for
    // recovery below the actions, without painting an empty footer at idle.
    const feedbackSizing = D.element('div', { class: 'bpb-climber-card-feedback-sizing', 'aria-hidden': 'true' }, [
        contextSizing,
        D.element('div', { class: 'bpb-climber-card-recovery' }, [
            D.element('span', { class: 'bpb-climber-card-sizing', 'aria-hidden': 'true', text: 'Check status' }),
            D.element('span', { class: 'bpb-climber-card-sizing', 'aria-hidden': 'true', text: 'Details' }),
        ]),
    ]);
    const heading = D.element('div', { class: 'bpb-climber-card-heading' }, [D.element('div', {}, [nameRow, links]), closeButton]);
    const main = D.element('div', { class: 'bpb-climber-card-main' }, [buddy, signIn, favoriteSlot,
        D.element('div', { class: 'bpb-climber-card-ignore-section' }, [ignore]),
    ]);
    const card = D.element('div', { id: 'bpb-climber-card', role: 'dialog', popover: 'manual', hidden: '',
        'data-bpb-climber-ui': '', 'aria-labelledby': title.id }, [
        heading, main, feedback, feedbackSizing,
    ]);
    const announcement = D.element('div', { id: 'bpb-climber-card-announcement', role: 'status',
        'aria-live': 'polite', 'data-bpb-climber-ui': '' });
    document.body.append(card, announcement);

    const isVisible = (node: Element | null | undefined) => node?.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"]')
        && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
    const targetFor = (anchor: Element | null | undefined, ownerCid = ownerClimberId(document)) => {
        const target = anchor?.matches?.('a[href]') && !anchor.closest(EXCLUDED)
            ? climberCardTarget(anchor.getAttribute('href'), anchor.textContent, document.baseURI) : null;
        return target?.cid === ownerCid ? null : target;
    };
    const pageBuddy = (cid: ClimberTarget['cid'] | undefined) => {
        const target = climberCardTarget(location.href, 'Viewed climber', document.baseURI);
        if (target?.cid !== cid) return { nativeBuddy: false, buddyPending: false };
        return {
            nativeBuddy: [...document.querySelectorAll(F.BUDDY_CONTROL_SELECTOR)]
                .some(control => !control.closest('[data-bpb-climber-ui]') && F.buddyControlAction(control) === 'remove'),
            buddyPending: !!document.querySelector('[data-bpb-buddy-pending="true"]')
                || document.getElementById('bpb-climber-favorite')?.getAttribute('aria-busy') === 'true',
        };
    };
    const viewState = () => {
        const input = { cid: current?.target.cid, ownerCid: ownerClimberId(document),
            settings: settingsError ? null : settings, membership, busy: !!operation, ...pageBuddy(current?.target.cid) };
        return climberCardState(input);
    };
    const unavailable = (control: HTMLButtonElement, disabled: boolean, ownsOperation: boolean | undefined = false) => {
        // Firefox blurs a physically disabled active button. Its explicit
        // operation guard plus aria-disabled preserves focus without permitting
        // another activation; unrelated unavailable controls still leave Tab order.
        control.disabled = disabled && !ownsOperation;
        control.setAttribute('aria-disabled', String(disabled));
    };
    const setCopyState = (state: typeof copyState) => {
        clearTimeout(copyTimer);
        copyState = state;
        copyIcon.toggleAttribute('hidden', state === 'copied');
        copiedIcon.toggleAttribute('hidden', state !== 'copied');
    };
    // Also retires a clipboard write still in flight, so its late result
    // cannot mark or select another climber's name. Its message leaves the live
    // region so that an identical one is announced again.
    const resetCopy = () => {
        copyAttempt++; setCopyState('idle');
        if (copyMessage && announcement.textContent === copyMessage) announcement.textContent = '';
        copyMessage = '';
    };
    const announceCopy = (message: string) => { announcement.textContent = copyMessage = message; };
    // The fallback instruction yields to whatever the reader does next.
    const endManualCopy = () => { if (copyState === 'manual') resetCopy(); };
    resetCopy();
    const paint = () => {
        if (!current || !active) return;
        const view = viewState();
        // Rewriting identical text would drop the reader's selection.
        if (title.textContent !== current.target.name) {
            title.textContent = current.target.name;
            const label = `Copy “${climberFullName(current.target.name)}”`;
            copyButton.title = label;
            copyButton.setAttribute('aria-label', label);
            resetCopy();
        }
        profile.href = current.target.url ?? '';
        ascents.href = `${location.origin}/climber/ClimbListC.aspx?cid=${current.target.cid}&sort=ascentdated&j=-1&y=9999`;
        buddyList.href = F.buddyListUrl(current.target.cid, location.origin) ?? '';
        reverseList.href = `${location.origin}/report/report.aspx?r=rb&cid=${current.target.cid}`;
        buddyList.hidden = current.lists?.buddy === false;
        reverseList.hidden = current.lists?.reverse === false;
        const signedOut = ownerClimberId(document) == null;
        buddy.hidden = view.self || signedOut;
        signIn.hidden = view.self || !signedOut;
        buddyText.set(view.buddyInFlight && !operation ? 'Saving…' : operation?.kind === 'buddy' ? operation.checkOnly ? 'Checking…'
            : operation.removing ? 'Removing…' : 'Adding…' : view.buddyIntent && view.buddyIntent.status !== 'confirmed' ? 'Check buddy status'
            : view.buddy ? 'Remove climbing buddy' : 'Add climbing buddy');
        unavailable(buddy, !!operation || view.buddyInFlight || view.buddyCheckBlocked || (!view.buddyIntent && view.buddyBlocked),
            operation?.kind === 'buddy' && !operation.recovery);
        buddy.setAttribute('aria-busy', String(operation?.kind === 'buddy'));
        buddy.setAttribute('aria-pressed', String(view.buddy));
        favorite.hidden = view.self || view.custom !== true;
        favoriteText.set(operation?.kind === 'favorite' ? 'Saving…'
            : view.favorite ? 'Remove favorite climber' : 'Add favorite climber');
        unavailable(favorite, view.favoriteDisabled, operation?.kind === 'favorite');
        favorite.setAttribute('aria-pressed', String(view.favorite));
        favorite.setAttribute('aria-busy', String(operation?.kind === 'favorite'));
        source.hidden = view.self || view.custom !== false;
        main.hidden = view.self;
        if (ignore.parentElement) ignore.parentElement.hidden = view.self;
        ignoreText.set(operation?.kind === 'ignore' ? 'Saving…' : view.ignored ? 'Unignore climber' : 'Ignore climber');
        unavailable(ignore, view.ignoreDisabled, operation?.kind === 'ignore');
        ignore.setAttribute('aria-pressed', String(view.ignored));
        ignore.setAttribute('aria-busy', String(operation?.kind === 'ignore'));
        detail.textContent = view.ignoreDetail;
        const failure = error || settingsError || membership?.error || (noticeNeedsCheck ? notice : '');
        // A standing failure is announced once; later paints must not talk
        // over newer announcements such as a copied name.
        if (failure && failure !== announcedFailure && announcement.textContent !== failure) announcement.textContent = failure;
        announcedFailure = failure;
        summaryText.textContent = copyState === 'manual' ? 'Press Ctrl/Cmd+C to copy.' : operation?.kind === 'check' ? 'Checking lists…'
            : error ? /buddy/i.test(error) ? 'Check buddy status.' : "Couldn't finish."
                : settingsError ? 'Settings unavailable.' : membership?.error ? 'Lists unavailable.'
                    : !membership?.ignored ? 'Loading lists…' : view.buddyInFlight ? 'Buddy change in progress.'
                        : view.buddyCheckBlocked ? 'Check original account.' : view.buddyIntent?.status !== 'confirmed' && view.buddyIntent ? 'Check buddy status.'
                            : view.ignored ? 'Unignore to add to lists.' : view.pending ? 'Finish list sync first.'
                                : view.favoriteLimit ? 'Favorites are full.' : noticeNeedsCheck ? 'Saved; check lists.'
                                    : view.cachedBuddyBlocked ? '' : notice ? 'Saved.' : '';
        summaryText.hidden = !summaryText.textContent;
        detail.hidden = !summaryText.hidden;
        if (failure) { fullFailure = failure; failureText.textContent = failure; }
        else if (failureDetails.open && fullFailure) failureText.textContent = notice || `Previous message: ${fullFailure}`;
        failureDetails.hidden = !failure && !failureDetails.open;
        feedback.hidden = view.self;
        feedbackSizing.hidden = view.self;
        retry.hidden = !(error || settingsError || membership?.error || view.buddyIntent?.status === 'confirmed' || (operation && !retry.hidden));
        cacheRecovery.hidden = !view.cachedBuddyBlocked || !!failure;
        if (view.savedBuddyOwnerCid) cacheRecovery.href = F.climberPageUrl(view.savedBuddyOwnerCid) ?? '';
        recovery.hidden = retry.hidden && failureDetails.hidden && cacheRecovery.hidden;
        unavailable(retry, !!operation || !!view.buddyIntent && (view.buddyInFlight || view.buddyCheckBlocked),
            operation?.kind === 'check' || operation?.recovery);
        retry.setAttribute('aria-busy', String(operation?.kind === 'check' || !!operation?.recovery));
        retryText.set(view.buddyIntent ? 'Check status' : 'Check lists');
        retry.setAttribute('aria-label', view.buddyIntent ? 'Check buddy status' : 'Check lists and settings');
        card.setAttribute('aria-busy', String(!!operation));
        // Feedback may grow, but must not flip or lift a card under an active
        // pointer. Scrolling/resizing still repositions it against its anchor.
        if (card.hidden || !card.style.top) schedulePosition();
    };
    const clearTimers = () => { clearTimeout(openTimer); clearTimeout(closeTimer); openTimer = closeTimer = undefined; };
    const rememberFocusContext = (record: ClimberRecord) => {
        const row = record.host.closest('tr, article, li') || record.host;
        const parent = row.parentElement;
        if (parent) record.focusContext = { row, parent, index: [...parent.children].indexOf(row) };
    };
    const replacementFocus = (record: ClimberRecord) => {
        const context = record.focusContext;
        if (!context) return null;
        const { row, parent } = context;
        const siblings = [...parent.children] as HTMLElement[];
        const liveIndex = siblings.indexOf(row as HTMLElement);
        const next = liveIndex < 0 ? context.index : liveIndex + 1;
        const controls = 'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex]';
        const eligible = (node: HTMLElement) => node.tabIndex >= 0 && !record.host.contains(node)
            && !card.contains(node) && isVisible(node);
        for (const sibling of [...siblings.slice(next), ...siblings.slice(0, next).reverse()]) {
            const candidates = [...(sibling.matches(controls) ? [sibling] : []), ...sibling.querySelectorAll<HTMLElement>(controls)];
            const candidate = candidates.find(eligible);
            if (candidate) return candidate;
        }
        const scope = (parent.isConnected ? parent : document.querySelector('main')) as HTMLElement | null;
        const control = [...(scope?.querySelectorAll<HTMLElement>(controls) || [])].find(eligible);
        if (control) return control;
        if (scope && isVisible(scope)) {
            if (!scope.hasAttribute('tabindex')) scope.tabIndex = -1;
            return scope;
        }
        return null;
    };
    const retireFocus = (record: ClimberRecord) => {
        const focused = card.contains(document.activeElement) && current === record
            || document.activeElement === record.trigger
            || (focusedRecord === record && document.activeElement === document.body);
        return focused ? replacementFocus(record) : null;
    };
    // Replacement focus keeps the keyboard's place; it is not a request for that climber's card.
    const moveFocus = (target: HTMLElement | null) => {
        if (!target) return;
        suppressed = recordAt(target) ?? suppressed;
        target.focus({ preventScroll: true });
    };
    const close = ({ restore = false, suppress = false } = {}) => {
        clearTimers();
        if (!current) return;
        const old = current;
        const focused = card.contains(document.activeElement);
        if (suppress) suppressed = old;
        old.trigger.setAttribute('aria-expanded', 'false');
        try { if (card.matches(':popover-open')) card.hidePopover(); } catch { /* portal fallback */ }
        card.hidden = true; current = null; explicitOpen = false; announcedFailure = ''; resetCopy();
        document.body.append(card);
        if (focusedRecord === old) focusedRecord = null;
        if (restore && focused && isVisible(old.trigger)) old.trigger.focus({ preventScroll: true });
    };
    const position = () => {
        positionFrame = null;
        if (!current || card.hidden || !active) return;
        if (!isVisible(current.anchor) || !targetFor(current.anchor)) {
            const fallback = retireFocus(current);
            close();
            moveFocus(fallback);
            return;
        }
        rememberFocusContext(current);
        const rect = current.anchor.getBoundingClientRect();
        const viewport = window.visualViewport;
        // Firefox can briefly report -scrollY during a resize. Negative
        // offsets must not move the visible band away from onscreen anchors.
        const leftEdge = Math.max(0, viewport?.offsetLeft || 0), topEdge = Math.max(0, viewport?.offsetTop || 0);
        const width = viewport?.width || innerWidth, height = viewport?.height || innerHeight;
        if (rect.bottom < topEdge || rect.top > topEdge + height) { close({ restore: true }); return; }
        card.style.maxWidth = `${Math.max(0, width - 24)}px`;
        const size = card.getBoundingClientRect();
        const styles = getComputedStyle(card);
        const spacing = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom)
            + parseFloat(styles.borderTopWidth) + parseFloat(styles.borderBottomWidth);
        const block = (node: HTMLElement) => node.hidden ? 0 : node.getBoundingClientRect().height
            + parseFloat(getComputedStyle(node).marginTop) + parseFloat(getComputedStyle(node).marginBottom);
        const primaryRoom = main.hidden ? 0 : Math.min(main.scrollHeight,
            Math.max(buddy.getBoundingClientRect().height, favoriteSlot.getBoundingClientRect().height, ignore.getBoundingClientRect().height));
        // Worst-case account copy must not reserve the only room in which an
        // enlarged keyboard action can fit. Keep recovery outside the scrolling
        // context and cap the same reservation used by both context surfaces.
        const recoveryRoom = block(feedbackSizing.querySelector<HTMLElement>('.bpb-climber-card-recovery')!);
        const feedbackMargin = parseFloat(getComputedStyle(feedbackSizing).marginTop);
        card.style.setProperty('--bpb-card-context-space', `${Math.max(0,
            height - 24 - spacing - block(heading) - primaryRoom - recoveryRoom - feedbackMargin - 8)}px`);
        statusContext.tabIndex = statusContext.scrollHeight > statusContext.clientHeight + 1 ? 0 : -1;
        const fixedHeight = spacing + block(heading) + block(feedbackSizing);
        const naturalHeight = fixedHeight + (main.hidden ? 0 : main.scrollHeight);
        const below = Math.max(0, topEdge + height - rect.bottom - 18);
        const above = Math.max(0, rect.top - topEdge - 18);
        const placeBelow = below >= naturalHeight || below >= above;
        const side = placeBelow ? below : above;
        const readingRoom = Math.max(primaryRoom, failureDetails.open ? Math.min(120, parseFloat(getComputedStyle(feedback).fontSize) * 3 + 20) : 0);
        const overlay = side < fixedHeight + readingRoom;
        const available = Math.max(0, Math.min(overlay ? height - 24 : side, naturalHeight));
        const top = overlay ? Math.max(topEdge + 12, Math.min(rect.top - available / 2, topEdge + height - available - 12))
            : placeBelow ? rect.bottom + 6 : rect.top - available - 6;
        card.style.left = `${Math.max(leftEdge + 12, Math.min(rect.left, leftEdge + width - size.width - 12))}px`;
        card.style.top = `${Math.max(topEdge + 12, top)}px`;
        card.style.setProperty('--bpb-card-detail-space', `${Math.max(0, available - fixedHeight - 8)}px`);
        // The footer never scrolls away with the action body. Limited viewports
        // scroll the body/details independently. Cap the body up front so the
        // footer can grow downward without shrinking or moving the actions.
        card.style.maxHeight = `${available}px`;
        main.style.maxHeight = `${Math.max(0, available - fixedHeight)}px`;
    };
    function schedulePosition() {
        if (positionFrame == null) positionFrame = requestAnimationFrame(position);
    }
    const open = (record: ClimberRecord, explicit = false) => {
        if (!active || !isVisible(record.anchor) || !targetFor(record.anchor)
            || (!explicit && suppressed === record) || (operation && operation.cid !== record.target.cid)) return;
        clearTimers();
        if (current !== record) {
            if (current && card.contains(document.activeElement) && !explicit) return;
            close(); current = record; error = ''; notice = ''; noticeNeedsCheck = false;
            failureDetails.open = false; fullFailure = ''; failureText.textContent = '';
            rememberFocusContext(record);
            record.target = targetFor(record.anchor)!;
            // Freeze navigation for this opening so a completed buddy request
            // cannot move the actions or remove a focused link. Reuse its
            // profile evidence on the next opening, without another request.
            record.lists = profileLists.get(record.target.cid)
                || climberProfileLists(document, location.href, record.target.cid);
            record.host.append(card); // Natural keyboard order follows the actions trigger.
        }
        record.trigger.setAttribute('aria-expanded', 'true'); card.hidden = false;
        paint();
        try { if (!card.matches(':popover-open')) card.showPopover(); } catch { /* tested fixed-position portal fallback */ }
        position();
        if (explicit) {
            explicitOpen = true;
            suppressed = null;
            const first = [buddy, signIn, favorite, ignore, profile].find(control => !control.hidden
                && !('disabled' in control && control.disabled) && control.getAttribute('aria-disabled') !== 'true');
            first?.focus({ preventScroll: true });
            if (first && main.contains(first)) {
                const target = first.getBoundingClientRect(), body = main.getBoundingClientRect();
                // Explicit opening must reveal its chosen keyboard target in
                // the local scroller, without scrolling the document.
                if (target.top < body.top) main.scrollTop += target.top - body.top;
                else if (target.bottom > body.bottom) main.scrollTop += target.bottom - body.bottom;
            }
        }
    };
    const requestOpen = (record: ClimberRecord, delay = OPEN_DELAY) => {
        clearTimeout(openTimer); clearTimeout(closeTimer);
        if (suppressed !== record) openTimer = setTimeout(() => open(record), delay);
    };
    const requestClose = () => {
        clearTimeout(openTimer); clearTimeout(closeTimer);
        closeTimer = setTimeout(() => {
            if (!current || current === hovered || card.matches(':hover')
                || current.host.contains(document.activeElement) || operation) return;
            close();
        }, CLOSE_DELAY);
    };
    const removeRecord = (record: ClimberRecord) => {
        const fallback = retireFocus(record);
        if (current === record) close();
        if (hovered === record) hovered = null;
        if (suppressed === record) suppressed = null;
        record.trigger.remove();
        if (record.host.isConnected) {
            if (record.host.contains(record.anchor)) record.host.replaceWith(record.anchor);
            else record.host.remove();
        }
        records.delete(record.anchor);
        if (focusedRecord === record) focusedRecord = null;
        moveFocus(fallback);
    };
    const decorate = (root: Element, ownerCid = ownerClimberId(document)) => {
        const anchors = root.matches?.('a[href]') ? [root as HTMLAnchorElement] : [];
        anchors.push(...(root.querySelectorAll?.<HTMLAnchorElement>('a[href]') || []));
        // Reading geometry between wrapper insertions repeatedly lays out an
        // entire ascent table. Measure the batch before changing its DOM.
        const visible = anchors.filter(anchor => !records.has(anchor) && targetFor(anchor, ownerCid) && isVisible(anchor));
        for (const anchor of visible) {
            const target = targetFor(anchor, ownerCid)!;
            const trigger = button('⋯', { class: 'bpb-climber-actions-trigger',
                'aria-label': `Climber actions for ${target.name}`, 'aria-haspopup': 'dialog',
                'aria-expanded': 'false', 'aria-controls': card.id, 'data-bpb-climber-ui': '' });
            const host = D.element('span', { class: 'bpb-climber-link' });
            anchor.replaceWith(host); host.append(anchor, trigger);
            const record: ClimberRecord = { anchor, target, trigger, host };
            records.set(anchor, record);
            trigger.addEventListener('click', (event: Event) => {
                if (event.isTrusted !== true) return;
                if (current === record && explicitOpen && !card.hidden) close({ restore: true, suppress: true });
                else open(record, true);
            });
        }
    };
    const recordAt = (eventTarget: EventTarget | null) => {
        const node = eventTarget as Element | null;
        const anchor = node?.closest?.('a[href]');
        if (anchor && !records.has(anchor)) decorate(anchor);
        const trigger = node?.closest?.('.bpb-climber-actions-trigger');
        return records.get(anchor as Element) || records.get(trigger?.previousElementSibling as Element);
    };
    const refreshSettings = async () => {
        const token = ++settingsGeneration;
        try {
            const config = await S.requireCurrent();
            if (active && token === settingsGeneration) { settings = config; settingsError = ''; paint(); }
        } catch {
            if (active && token === settingsGeneration) { settingsError = "Couldn't load your settings. Try again."; paint(); }
        }
    };
    const subscribe = () => {
        observer = observeClimberMembership(chrome, (value: typeof membership) => { if (active) { membership = value; paint(); } });
        unsubscribe = S.subscribe((value: typeof S.DEFAULTS) => { settingsGeneration++; settings = value; settingsError = ''; paint(); });
        void refreshSettings();
    };
    const stopReads = () => {
        settingsGeneration++; observer?.stop(); unsubscribe?.(); readController?.abort();
        observer = unsubscribe = null;
    };
    const mutate = async (kind: string, event: Event) => {
        if (event.isTrusted !== true || !current || operation || !active) return;
        const view = viewState();
        if ((kind === 'favorite' && (view.custom !== true || view.favoriteDisabled))
            || (kind === 'ignore' && view.ignoreDisabled)) return;
        const target = { ...current.target }, owner = ownerClimberId(document);
        const removing = kind === 'favorite' ? view.favorite : view.ignored;
        endManualCopy();
        operation = { kind, cid: target.cid }; error = ''; notice = ''; noticeNeedsCheck = false; paint();
        try {
            // A saved absence is not proof of current server absence. Only an
            // explicit Ignore addition reads the signed-in Buddy List.
            if (kind === 'ignore' && !removing && owner != null) {
                readController = new AbortController();
                const snapshot = await beginBuddyCacheRead(chrome);
                const result = await fetchDocument(F.buddyListUrl(owner, location.origin) as string,
                    { kind: 'buddies', signal: readController.signal });
                if (active && result.kind !== 'ok') throw peakbaggerError.exception(result.error);
                if (!active || ownerClimberId(document) !== owner
                    || ownerClimberId(result.document) !== owner) throw new Error("Couldn't verify your Buddy List. Try again.");
                const entries = F.parseBuddyDocument(result.document);
                await publishBuddyCache(chrome, snapshot, { ownerCid: owner, entries, fetchedAt: Date.now() });
                if (entries.some(entry => entry.cid === target.cid)) throw new Error('Remove from your Buddy List before ignoring.');
            }
            if (!active || ownerClimberId(document) !== owner) throw new Error('Your account changed. Review the climber and try again.');
            const mutation = removing ? { kind: 'remove', cid: target.cid } : {
                kind: 'add', entry: { cid: target.cid, name: target.name, addedAt: Date.now(),
                    ...(kind === 'favorite' ? { source: 'manual' } : {}) },
            };
            if (kind === 'favorite') {
                const response = await chrome.runtime.sendMessage({ type: F.MUTATION_MESSAGE_TYPE, mutation });
                if (!response?.ok) throw new Error(response?.error?.message || 'Favorites could not be saved. Try again.');
            } else await mutateIgnored(chrome, mutation);
            notice = kind === 'favorite' ? `${target.name} ${removing ? 'removed from' : 'added to'} favorites.`
                : `${target.name}'s reports are ${removing ? 'visible again' : 'now hidden'}.`;
            announcement.textContent = notice;
            await observer?.refresh();
        } catch (failure) {
            const message = (failure as Error).message || 'This change could not be saved. Try again.';
            announcement.textContent = message;
            if (current?.target.cid === target.cid) error = message;
        } finally {
            readController = null; operation = null;
            if (current?.target.cid === target.cid) paint();
        }
    };
    listen(favorite, 'click', event => { void mutate('favorite', event); });
    listen(ignore, 'click', event => { void mutate('ignore', event); });
    const mutateBuddy = async (event: Event, checkOnly = false) => {
        if (event.isTrusted !== true || !current || operation || !active || buddy.disabled) return;
        const view = viewState(), target = { ...current.target }, owner = ownerClimberId(document);
        if (owner == null || view.self) return;
        checkOnly ||= !!view.buddyIntent && view.buddyIntent.status !== 'confirmed';
        endManualCopy();
        operation = { kind: 'buddy', cid: target.cid, removing: view.buddy, checkOnly, recovery: event.currentTarget === retry };
        error = notice = ''; noticeNeedsCheck = false; paint();
        try {
            const result = await changeBuddy({ api: chrome, target, ownerCid: owner, origin: location.origin,
                currentOwner: () => ownerClimberId(document), action: view.buddy ? 'remove' : 'add', checkOnly });
            profileLists.set(target.cid, result.lists);
            // The native profile DOM may still reflect the old relationship.
            if (climberCardTarget(location.href, 'Viewed climber', document.baseURI)?.cid === target.cid) {
                applyBuddyProfileState(document, result.buddy);
            }
            notice = result.warning || `${target.name} ${result.buddy ? 'is now a climbing buddy' : 'is no longer a climbing buddy'}.`;
            noticeNeedsCheck = !!result.warning;
            announcement.textContent = notice;
            await observer?.refresh();
        } catch (failure) {
            announcement.textContent = (failure as Error).message;
            if (current?.target.cid === target.cid) error = (failure as Error).message;
            await observer?.refresh();
        } finally {
            operation = null;
            if (current?.target.cid === target.cid) paint();
        }
    };
    listen(buddy, 'click', event => { void mutateBuddy(event); });
    listen(sourceSettings, 'click', async event => {
        if (event.isTrusted !== true || !active) return;
        const generation = `climber-card-${Date.now()}`;
        const activation = await trustedAction.issue(chrome, event, 'beta-settings', generation);
        if (!activation) { error = 'Settings could not be opened. Try again.'; paint(); return; }
        const response = await chrome.runtime.sendMessage({ type: 'OPEN_BETA_SETTINGS', generation,
            activationToken: activation.token, disposition: 'foreground-tab' }).catch(() => null);
        if (!response?.ok) { error = 'Settings could not be opened. Try again.'; paint(); }
    });
    listen(retry, 'click', async event => {
        if (event.isTrusted !== true || operation || retry.disabled || !current || !active) return;
        if (viewState().buddyIntent) { void mutateBuddy(event, true); return; }
        const target = current?.target.cid;
        endManualCopy();
        operation = { kind: 'check', cid: target }; error = ''; notice = ''; noticeNeedsCheck = false; paint();
        try { await Promise.all([observer?.refresh(), refreshSettings()]); }
        finally { operation = null; announcedFailure = ''; if (current?.target.cid === target) paint(); }
    });
    const showCopied = (name: string) => {
        setCopyState('copied'); paint();
        announceCopy(`Copied ${name}.`);
        copyTimer = setTimeout(resetCopy, COPIED_DELAY);
    };
    // A pointer click must not pin the card open by focusing it; the next
    // climber's card can then open on hover. Keyboard focus is unaffected.
    listen(copyButton, 'mousedown', event => event.preventDefault());
    listen(copyButton, 'click', async event => {
        if (event.isTrusted !== true || !current || !active) return;
        const name = climberFullName(current.target.name);
        resetCopy(); paint();
        const attempt = copyAttempt;
        try {
            await navigator.clipboard.writeText(name);
            if (attempt === copyAttempt) showCopied(name);
        } catch {
            if (attempt !== copyAttempt) return;
            setCopyState('manual'); paint();
            copyButton.focus({ preventScroll: true });
            getSelection()?.selectAllChildren(title);
            announceCopy('Copy unavailable. The name is selected; press Ctrl/Cmd+C.');
        }
    });
    // The fallback selects the displayed "Last, First" text, but must still
    // copy what the button promised. Other selections copy as they appear.
    const nameSelected = () => getSelection()?.toString().trim() === title.textContent;
    listen<ClipboardEvent>(document, 'copy', event => {
        if (event.isTrusted !== true || copyState !== 'manual' || !current || !event.clipboardData || !nameSelected()) return;
        const name = climberFullName(current.target.name);
        event.preventDefault();
        event.clipboardData.setData('text/plain', name);
        showCopied(name);
        // Left selected, a second native copy would yield the displayed order.
        getSelection()?.removeAllRanges();
    });
    listen(document, 'selectionchange', () => {
        if (copyState === 'manual' && !nameSelected()) { resetCopy(); paint(); }
    });
    listen(closeButton, 'click', () => close({ restore: true, suppress: true }));
    listen(failureDetails, 'toggle', schedulePosition);
    listen<PointerEvent>(document, 'pointerover', event => {
        if (!active || event.pointerType === 'touch') return;
        const record = recordAt(event.target);
        if (record && !record.host.contains(event.relatedTarget as Node | null)) { hovered = record; requestOpen(record); }
        if (card.contains(event.target as Node | null)) clearTimeout(closeTimer);
    });
    listen<PointerEvent>(document, 'pointerout', event => {
        const record = recordAt(event.target);
        if (record && !record.host.contains(event.relatedTarget as Node | null)) {
            hovered = null;
            if (suppressed === record && !record.host.contains(document.activeElement)) suppressed = null;
            requestClose();
        }
        if (card.contains(event.target as Node | null) && !card.contains(event.relatedTarget as Node | null)) {
            // A fast pointer can jump from the name straight onto the card, so
            // the name's own departure was never seen. Whatever the pointer
            // reached now decides, including a return to the name.
            hovered = recordAt(event.relatedTarget) ?? null;
            requestClose();
        }
    });
    listen(document, 'focusin', event => {
        if (!active) return;
        focusedRecord = card.contains(event.target as Node | null) ? current : recordAt(event.target) ?? null;
        if (focusedRecord) rememberFocusContext(focusedRecord);
        if (card.contains(event.target as Node | null)) return;
        const record = recordAt(event.target);
        if (record) requestOpen(record, FOCUS_DELAY);
    });
    listen(document, 'focusout', () => {
        queueMicrotask(() => {
            if (suppressed && !suppressed.host.contains(document.activeElement) && hovered !== suppressed) suppressed = null;
            if (current && !current.host.contains(document.activeElement)) requestClose();
        });
    });
    listen<KeyboardEvent>(document, 'keydown', event => {
        if (event.key === 'Escape' && current) { event.preventDefault(); close({ restore: true, suppress: true }); }
    });
    listen(document, 'pointerdown', event => {
        if (current && !current.host.contains(event.target as Node | null)) close({ suppress: true });
    });
    listen(window, 'scroll', event => { if (!card.contains(event.target as Node | null)) schedulePosition(); }, { capture: true });
    listen<WheelEvent>(card, 'wheel', event => {
        const scroller = (event.target as Element).closest?.('.bpb-climber-card-main, .bpb-climber-card-name, .bpb-climber-card-feedback-details p');
        if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return;
        // Firefox can chain wheel events from controls inside a popover despite
        // CSS containment. Consume only boundary gestures, not normal scrolling.
        if (event.deltaY > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
            || event.deltaY < 0 && scroller.scrollTop <= 0) event.preventDefault();
    }, { passive: false });
    listen(window, 'resize', schedulePosition);
    if (window.visualViewport) {
        listen(window.visualViewport, 'resize', schedulePosition);
        listen(window.visualViewport, 'scroll', schedulePosition);
    }
    const mutations = new MutationObserver(changes => {
        if (!active) return;
        const relevant = changes.filter(change => !(change.target as Element).closest?.('[data-bpb-climber-ui]'));
        if (!relevant.length) return;
        const ownerCid = ownerClimberId(document);
        for (const change of relevant) {
            if (change.type === 'attributes') decorate(change.target as Element, ownerCid);
            for (const node of change.addedNodes) {
                if (node.nodeType === 1 && !(node as Element).closest?.('[data-bpb-climber-ui]')) decorate(node as Element, ownerCid);
            }
        }
        if (mutationFrame == null) mutationFrame = requestAnimationFrame(() => {
            mutationFrame = null;
            const currentOwnerCid = ownerClimberId(document);
            for (const record of records.values()) {
                if (!record.anchor.isConnected || !record.host.contains(record.anchor) || !targetFor(record.anchor, currentOwnerCid)) {
                    removeRecord(record);
                    if (record.anchor.isConnected) decorate(record.anchor, currentOwnerCid);
                }
                else {
                    const target = targetFor(record.anchor, currentOwnerCid)!;
                    if (target.cid !== record.target.cid && current === record) close({ restore: true, suppress: true });
                    record.target = target;
                    record.trigger.setAttribute('aria-label', `Climber actions for ${target.name}`);
                    if (!isVisible(record.anchor) && (focusedRecord === record || current === record)) {
                        const fallback = retireFocus(record);
                        if (current === record) close();
                        moveFocus(fallback);
                    }
                }
            }
            if (current) paint();
        });
    });
    const watch = () => mutations.observe(document.body, { subtree: true, childList: true,
        attributes: true, attributeFilter: ['href', 'hidden', 'style', 'class', 'value', 'data-bpb-buddy-pending', 'aria-busy'] });
    const suspend = () => {
        active = false; close(); clearTimers(); stopReads(); mutations.disconnect();
        cancelAnimationFrame(positionFrame ?? 0); cancelAnimationFrame(mutationFrame ?? 0); positionFrame = mutationFrame = null;
    };
    createPageLifecycle({ onSuspend: suspend, onResume: () => {
        active = true; membership = settings = null; suppressed = null; subscribe(); decorate(document.body); watch();
    }, onDispose: () => {
        suspend(); listeners.forEach(remove => remove());
        for (const record of records.values()) removeRecord(record);
        card.remove(); announcement.remove();
    } });
    decorate(document.body); subscribe(); watch();
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
else mount();
