// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — Favorite climbers settings manager.

import {
    favoriteClimbers as F,
    type BuddyCache,
    type BuddyEntry,
    type FavoriteClimberEntry,
    type FavoriteClimbersList,
    type FavoriteGroup,
} from '../src/favorites/favorite-climbers.ts';
import { beginBuddyCacheRead, publishBuddyCache } from '../src/favorites/buddy-cache.ts';
import { peakbaggerError as PeakbaggerError } from '../src/peakbagger/peakbagger-error.ts';
import { isPeakbaggerPageOrigin, PEAKBAGGER_HOSTS, PEAKBAGGER_ORIGIN } from '../src/peakbagger/peakbagger-origin.ts';
import { fetchPeakbaggerDocument } from '../src/peakbagger/peakbagger-request.ts';
import { numericParam, ownerClimberId } from '../src/profile/profile-backup-core.ts';
import { runtimeMessage as RuntimeMessage, type RuntimeMessageResponse } from '../src/ui/runtime-message.ts';
import type { SettingsData } from '../src/settings/settings.ts';
import { optionsUtils as OptionsUtils } from './options-utils.ts';

const UNDO_MS = 6000;
// Covers the helper tab's whole round trip: a blank tab, an extension-helper
// navigation, Peakbagger's own Buddy List over the network, then the content
// script that writes the cache. Measured at ~5.2s (5138–5379ms over 10 runs,
// including under heavy machine load), so this is roughly 1.5x headroom. See
// docs/verify-extension-load-flake.md before changing it — a previous attempt
// replaced it with a progress-extended budget on the assumption it was firing,
// which measurement showed it was not.
const SITE_TAB_REFRESH_MS = 8000;
const SOURCE_FILTERS = ['all', 'buddy', 'manual', 'former'] as const;

type FavoritesSource = 'buddies' | 'custom';
type FavoritesSourceFilter = (typeof SOURCE_FILTERS)[number];
type ReviewPhase = 'idle' | 'checking' | 'confirm' | 'removing';
interface ReviewNotice { message: string; error?: unknown }

export interface FavoritesFlashOptions {
    error?: boolean;
}

export interface InitFavoritesOptions {
    extensionApi?: typeof chrome;
    flash?: (message?: string, options?: FavoritesFlashOptions) => number | void;
    dismissStatus?: (expectedToken?: number) => boolean | void;
    save?: (patch: Partial<SettingsData>) => Promise<unknown>;
}

export interface FavoritesController {
    populate(settings?: Partial<SettingsData> | null): void;
}

interface BuddyFailureState {
    ownerCid: number | null;
    fetchedAt: number;
    failedAt: number;
}

interface PendingDelete {
    entry: FavoriteClimberEntry;
    timer: ReturnType<typeof globalThis.setTimeout> | undefined;
}

interface PendingBulkReplacement {
    /** What Undo restores, given the list as it is when Undo is pressed. */
    restore: (current: FavoriteClimbersList) => FavoriteClimbersList;
    message: string;
    kind: 'mirror' | 'review' | 'sync';
    timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    appliedSignature: string | undefined;
}

interface PendingReplacementState {
    replacement: FavoriteClimbersList;
    favoritesSignature: string;
    added: number;
    removed: number;
}

interface FavoritesMutateResponse extends RuntimeMessageResponse {
    ok?: boolean;
    favorites?: FavoriteClimbersList;
    signature?: string;
    details?: {
        added?: number;
        removed?: number;
        skipped?: number;
        ignored?: number;
        addedCids?: number[];
    };
    error?: {
        code?: string;
        message?: string;
    };
}

interface BuddyPageReadResponse {
    url?: string;
    cache?: {
        entries?: unknown;
        [key: string]: unknown;
    } | null;
}

interface CompletionSummaryCounts {
    added: number;
    removed: number;
    total: number;
}

export const initFavorites = ({
    extensionApi,
    flash = () => 0,
    dismissStatus,
    save = async () => {},
}: InitFavoritesOptions = {}): FavoritesController => {
    const store = extensionApi?.storage?.local;
    const sourceEls = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="favorites-source"]'));
    const buddyPanelEl = document.getElementById('favorites-buddy-panel') as HTMLElement;
    const customPanelEl = document.getElementById('favorites-custom-panel') as HTMLElement;
    const buddyStatusEl = document.getElementById('favorites-buddy-status') as HTMLElement;
    const refreshBuddiesEl = document.getElementById('favorites-refresh-buddies') as HTMLButtonElement;
    const addFormEl = document.getElementById('favorites-add-form') as HTMLFormElement;
    const addInputEl = document.getElementById('favorites-add-input') as HTMLInputElement;
    const addButtonEl = document.getElementById('favorites-add-button') as HTMLButtonElement;
    const limitEl = document.getElementById('favorites-limit') as HTMLElement;
    const sortEl = document.getElementById('favorites-sort') as HTMLSelectElement;
    const searchEl = document.getElementById('favorites-search') as HTMLInputElement;
    const sourceFilterEls = SOURCE_FILTERS.map(value =>
        document.querySelector(`[data-favorites-source-filter="${value}"]`) as HTMLButtonElement);
    const countEl = document.getElementById('favorites-count') as HTMLElement;
    const syncEl = document.getElementById('favorites-sync-buddies') as HTMLButtonElement;
    const syncReviewEl = document.getElementById('favorites-sync-review') as HTMLButtonElement;
    const syncUndoEl = document.getElementById('favorites-sync-undo') as HTMLButtonElement;
    const mirrorEl = document.getElementById('favorites-mirror-buddies') as HTMLButtonElement;
    const buddyFilterLabelEl = document.getElementById('favorites-buddy-filter-label') as HTMLElement;
    const reviewEl = document.getElementById('favorites-review') as HTMLElement;
    const reviewMessageEl = document.getElementById('favorites-review-message') as HTMLElement;
    const reviewRemoveEl = document.getElementById('favorites-review-remove') as HTMLButtonElement;
    const reviewCancelEl = document.getElementById('favorites-review-cancel') as HTMLButtonElement;
    const reviewConfirmEl = document.getElementById('favorites-review-confirm') as HTMLButtonElement;
    const reviewUndoEl = document.getElementById('favorites-review-undo') as HTMLButtonElement;
    const removeWithBuddyEl = document.getElementById('favorites-remove-with-buddy') as HTMLInputElement;
    const importStatusEl = document.getElementById('favorites-import-status') as HTMLElement;
    const mirrorConfirmationEl = document.getElementById('favorites-mirror-confirmation') as HTMLElement;
    const mirrorConfirmationTitleEl = document.getElementById('favorites-mirror-confirmation-title') as HTMLElement;
    const mirrorConfirmationImpactEl = document.getElementById('favorites-mirror-confirmation-impact') as HTMLElement;
    const mirrorConfirmationSummaryEl = document.getElementById('favorites-mirror-confirmation-summary') as HTMLElement;
    const mirrorCancelEl = document.getElementById('favorites-mirror-cancel') as HTMLButtonElement;
    const mirrorConfirmEl = document.getElementById('favorites-mirror-confirm') as HTMLButtonElement;
    const emptyEl = document.getElementById('favorites-empty') as HTMLElement;
    const listEl = document.getElementById('favorites-list') as HTMLElement;
    const undoAllEl = document.getElementById('favorites-undo-all') as HTMLElement;
    const undoMessageEl = document.getElementById('favorites-undo-message') as HTMLElement;
    const undoAllButtonEl = document.getElementById('favorites-undo-all-button') as HTMLButtonElement;

    if (!extensionApi || !store || OptionsUtils.logMissingElements('favorite climbers', {
        'input[name="favorites-source"]': sourceEls,
        'favorites-buddy-panel': buddyPanelEl,
        'favorites-custom-panel': customPanelEl,
        'favorites-buddy-status': buddyStatusEl,
        'favorites-refresh-buddies': refreshBuddiesEl,
        'favorites-add-form': addFormEl,
        'favorites-add-input': addInputEl,
        'favorites-add-button': addButtonEl,
        'favorites-limit': limitEl,
        'favorites-sort': sortEl,
        'favorites-search': searchEl,
        '[data-favorites-source-filter]': sourceFilterEls,
        'favorites-count': countEl,
        'favorites-sync-buddies': syncEl,
        'favorites-sync-review': syncReviewEl,
        'favorites-sync-undo': syncUndoEl,
        'favorites-mirror-buddies': mirrorEl,
        'favorites-buddy-filter-label': buddyFilterLabelEl,
        'favorites-review': reviewEl,
        'favorites-review-message': reviewMessageEl,
        'favorites-review-remove': reviewRemoveEl,
        'favorites-review-cancel': reviewCancelEl,
        'favorites-review-confirm': reviewConfirmEl,
        'favorites-review-undo': reviewUndoEl,
        'favorites-remove-with-buddy': removeWithBuddyEl,
        'favorites-import-status': importStatusEl,
        'favorites-mirror-confirmation': mirrorConfirmationEl,
        'favorites-mirror-confirmation-title': mirrorConfirmationTitleEl,
        'favorites-mirror-confirmation-impact': mirrorConfirmationImpactEl,
        'favorites-mirror-confirmation-summary': mirrorConfirmationSummaryEl,
        'favorites-mirror-cancel': mirrorCancelEl,
        'favorites-mirror-confirm': mirrorConfirmEl,
        'favorites-empty': emptyEl,
        'favorites-list': listEl,
        'favorites-undo-all': undoAllEl,
        'favorites-undo-message': undoMessageEl,
        'favorites-undo-all-button': undoAllButtonEl,
    })) return { populate() {} };

    limitEl.textContent = F.LIMIT.toLocaleString('en-US');

    let source: FavoritesSource = 'buddies';
    let sourceFilter: FavoritesSourceFilter = 'all';
    let favorites: FavoriteClimbersList = F.cleanFavorites(null);
    let buddyCache: BuddyCache | null = null;
    let buddyState: 'idle' | 'loading' = 'idle';
    let buddyError: unknown = null;
    let buddyFailure: BuddyFailureState | null = null;
    let buddyErrorFlashToken: number | null = null;
    let importBuddyError: unknown = null;
    let importMessage = '';
    let syncResult: { added: number; skipped: number; ignored: number; signature: string } | null = null;
    let busy = false;
    let buddyOrigin = PEAKBAGGER_ORIGIN;
    let refreshPromise: Promise<BuddyCache | null> | null = null;
    let refreshRevision = 0;
    let refreshTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let pendingBulk: PendingBulkReplacement | null = null;
    let pendingReplacement: PendingReplacementState | null = null;
    let replacementBusy = false;
    let reviewPhase: ReviewPhase = 'idle';
    let reviewNotice: ReviewNotice | null = null;
    let reviewedKey = '';
    let undoBusy = false;
    const pendingDeletes = new Map<number, PendingDelete>();

    const send = RuntimeMessage.bind(extensionApi);

    const relativeAge = (fetchedAt: number): string => {
        const elapsed = Math.max(0, Date.now() - fetchedAt);
        const minutes = Math.floor(elapsed / 60000);
        if (minutes < 1) return 'updated just now';
        if (minutes < 60) return `updated ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `updated ${hours} hour${hours === 1 ? '' : 's'} ago`;
        const days = Math.floor(hours / 24);
        return `updated ${days} day${days === 1 ? '' : 's'} ago`;
    };

    const setBusy = (value: boolean): void => {
        busy = value;
        refreshBuddiesEl.disabled = busy;
        mirrorEl.disabled = busy;
        syncEl.setAttribute('aria-disabled', String(busy));
        reviewRemoveEl.setAttribute('aria-disabled', String(busy));
    };

    const appendPeakbaggerLink = (target: HTMLElement, {
        label = 'Open Buddy List',
        href = F.signedInBuddyListUrl(PEAKBAGGER_ORIGIN),
    }: { label?: string; href?: string | null } = {}): void => {
        const link = document.createElement('a');
        link.href = href ?? '';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = label;
        target.append(' ', link);
    };

    const appendBuddyRecovery = (error: unknown, target: HTMLElement = buddyStatusEl): void => {
        const recovery = PeakbaggerError.recovery(error, {
            url: F.signedInBuddyListUrl(buddyOrigin) ?? undefined,
            label: 'Open Buddy List',
        });
        if (recovery) appendPeakbaggerLink(target, recovery);
    };

    const renderImportStatus = (message = '', error: unknown = null): void => {
        importBuddyError = error;
        importMessage = message;
        if (message) syncResult = null;
        renderSync();
    };

    // The buddy row always says something: progress or a problem, then what the
    // last sync found, otherwise how current the saved Buddy List is.
    const renderSync = (): void => {
        const focused = document.activeElement as HTMLElement | null;
        const undo = !importMessage && pendingBulk?.kind === 'sync';
        // A result describes the list the sync left. Later edits retire it.
        const result = !importMessage && syncResult && (undo || syncResult.signature === favoritesSignature()) ? syncResult : null;
        const former = result ? formerFavorites().length : 0;
        const saved = buddyCache && buddyCache.fetchedAt > 0
            ? `${buddyCount()} · ${relativeAge(buddyCache.fetchedAt)}` : 'Not loaded yet';
        let message = importMessage || saved;
        if (result) {
            const { added, skipped, ignored } = result;
            message = [
                added ? `${added} ${added === 1 ? 'buddy' : 'buddies'} added.` : '',
                ignored ? `${ignored} ignored ${ignored === 1 ? 'buddy' : 'buddies'} not added.` : '',
                skipped ? `${skipped} not added: favorites can hold up to ${F.LIMIT.toLocaleString('en-US')} climbers.` : '',
                former ? `${former} ${former === 1 ? "favorite isn't a buddy" : "favorites aren't buddies"} now.` : '',
            ].filter(Boolean).join(' ') || `Up to date with your ${buddyCount()}.`;
            syncUndoEl.setAttribute('aria-label', `Undo adding ${added} ${added === 1 ? 'buddy' : 'buddies'}`);
        }
        // A live region repeats whatever is rewritten, so leave unchanged text alone.
        if (importStatusEl.dataset.message !== message) {
            importStatusEl.dataset.message = message;
            importStatusEl.textContent = message;
            if (importBuddyError) appendBuddyRecovery(importBuddyError, importStatusEl);
        }
        syncReviewEl.hidden = !former;
        syncReviewEl.setAttribute('aria-label', `Review ${former} ${former === 1 ? "favorite who isn't a buddy" : "favorites who aren't buddies"} now`);
        syncUndoEl.hidden = !undo;
        if (focused && [syncReviewEl, syncUndoEl].includes(focused as HTMLButtonElement) && focused.hidden) {
            syncEl.focus({ preventScroll: true });
        }
    };

    const flashBuddyError = (): void => {
        const token = flash(PeakbaggerError.message(buddyError), { error: true });
        buddyErrorFlashToken = typeof token === 'number' ? token : null;
    };

    const acceptBuddyCache = (raw: unknown): void => {
        const next = F.cleanBuddyCache(raw);
        const rawEntries = raw && typeof raw === 'object' ? (raw as { entries?: unknown }).entries : null;
        if (next && buddyFailure && Array.isArray(rawEntries) && next.entries.length === rawEntries.length
            && (buddyFailure.ownerCid == null || next.ownerCid === buddyFailure.ownerCid)
            && next.fetchedAt > buddyFailure.fetchedAt && next.fetchedAt >= buddyFailure.failedAt) {
            const recoveredError = buddyError;
            buddyError = null;
            buddyFailure = null;
            if (buddyErrorFlashToken != null) dismissStatus?.(buddyErrorFlashToken);
            buddyErrorFlashToken = null;
            if (importBuddyError === recoveredError) renderImportStatus();
            if (reviewNotice?.error === recoveredError) reviewNotice = null;
        }
        buddyCache = next;
    };

    const favoritesSignature = (): string => F.backupSignature(favorites);

    const mirrorSummary = ({ added, removed, total }: CompletionSummaryCounts): string => {
        const climbers = total === 1 ? 'climber' : 'climbers';
        return `Mirror complete: ${added} added, ${removed} removed. Custom list now has ${total} ${climbers}.`;
    };

    const setReplacementBusy = (value: boolean): void => {
        replacementBusy = value;
        for (const radio of sourceEls) radio.disabled = value;
        mirrorCancelEl.disabled = value;
        mirrorConfirmEl.disabled = value;
        if (value) {
            mirrorConfirmationEl.setAttribute('aria-busy', 'true');
            mirrorConfirmationEl.focus({ preventScroll: true });
        } else {
            mirrorConfirmationEl.removeAttribute('aria-busy');
        }
    };

    const dismissReplacementConfirmation = ({ restoreFocus = false }: { restoreFocus?: boolean } = {}): boolean => {
        if (replacementBusy) return false;
        pendingReplacement = null;
        mirrorConfirmationEl.hidden = true;
        if (restoreFocus && !mirrorEl.disabled) {
            const disclosure = mirrorEl.closest('details:not([open])');
            (disclosure?.querySelector<HTMLElement>('summary') || mirrorEl).focus();
        }
        return true;
    };

    // Restore lives on the Backup & sync surface now; this confirmation is only
    // the mirror action's, so it no longer branches on kind or reparents.
    const showReplacementConfirmation = (
        { replacement }: { kind?: string; replacement: FavoriteClimbersList },
        { focus = true }: { focus?: boolean } = {},
    ): void => {
        const { added, removed } = F.membershipChanges(favorites.entries, replacement.entries);
        const total = replacement.entries.length;
        const addedNoun = added === 1 ? 'buddy' : 'buddies';
        mirrorConfirmationTitleEl.textContent = 'Replace custom favorites?';
        mirrorConfirmationImpactEl.textContent = `${added} ${addedNoun} will be added. ${removed} custom ${removed === 1 ? 'favorite' : 'favorites'} will be removed.`;
        mirrorConfirmationSummaryEl.textContent = ` The custom list will then exactly match your ${total} current ${total === 1 ? 'buddy' : 'buddies'}. You can undo for 6 seconds after replacement.`;
        mirrorConfirmEl.textContent = 'Replace custom list';
        pendingReplacement = {
            replacement: F.cleanFavorites(replacement),
            favoritesSignature: favoritesSignature(),
            added,
            removed,
        };
        mirrorConfirmationEl.hidden = false;
        if (focus) mirrorCancelEl.focus();
    };

    const buddyCount = (): string => {
        const count = buddyCache ? F.otherBuddies(buddyCache).length : 0;
        return `${count} ${count === 1 ? 'buddy' : 'buddies'}`;
    };

    const renderBuddyStatus = (): void => {
        buddyStatusEl.textContent = '';
        if (buddyState === 'loading') {
            buddyStatusEl.textContent = 'Refreshing…';
            return;
        }
        if (buddyCache) {
            buddyStatusEl.textContent = `${buddyCount()} · ${relativeAge(buddyCache.fetchedAt)}`;
            if (buddyError) {
                buddyStatusEl.append(` · ${PeakbaggerError.message(buddyError)}`);
                appendBuddyRecovery(buddyError);
            }
            return;
        }
        if (buddyError) {
            buddyStatusEl.textContent = PeakbaggerError.message(buddyError);
            appendBuddyRecovery(buddyError);
        } else {
            buddyStatusEl.textContent = 'Never loaded';
        }
    };

    const groupLabel = (group: FavoriteGroup, cid: number): string => group === 'buddy' ? 'Buddy'
        : group === 'manual' ? 'Manual'
            : cid === buddyCache?.ownerCid ? 'You' : 'Former buddy';
    const formerFavorites = (): FavoriteClimberEntry[] => {
        const groupOf = F.favoriteGrouper(buddyCache);
        return favorites.entries.filter(entry => groupOf(entry) === 'former');
    };
    // The whole comparison depends on whose list this is, so say so.
    const buddyListOwner = (): string => {
        const name = buddyCache?.entries.find(entry => entry.cid === buddyCache?.ownerCid)?.name;
        return name || `climber #${buddyCache?.ownerCid}`;
    };
    const reviewKey = (): string =>
        JSON.stringify([buddyCache?.ownerCid, formerFavorites().map(entry => entry.cid)]);
    const addedLabel = (addedAt: number): string => new Date(addedAt).toLocaleDateString([], {
        year: 'numeric', month: 'short', day: 'numeric',
    });

    const renderFavoriteRow = (entry: FavoriteClimberEntry, group: FavoriteGroup): HTMLLIElement => {
        const item = document.createElement('li');
        item.className = 'favorite-item';
        item.dataset.cid = String(entry.cid);
        const body = document.createElement('div');
        body.className = 'favorite-body';
        const name = document.createElement('a');
        name.className = 'favorite-name';
        name.href = F.climberPageUrl(entry.cid) ?? '';
        name.target = '_blank';
        name.rel = 'noopener noreferrer';
        name.textContent = entry.name;
        const meta = document.createElement('p');
        meta.className = 'favorite-meta';
        const tag = document.createElement('span');
        tag.className = 'favorite-source-tag';
        tag.textContent = groupLabel(group, entry.cid);
        meta.append(`#${entry.cid}`, ' · ', `Added ${addedLabel(entry.addedAt)}`, tag);
        body.append(name, meta);
        const remove = OptionsUtils.actionButton(
            'quiet favorite-remove',
            'Remove',
            `Remove ${entry.name} from favorites`,
        );
        remove.dataset.action = 'delete';
        remove.addEventListener('click', () => { void beginDelete(entry); });
        if (sourceFilter !== 'former') {
            item.append(body, remove);
            return item;
        }
        const keep = OptionsUtils.actionButton('quiet', 'Keep', `Keep ${entry.name} as a manual favorite`);
        keep.dataset.action = 'keep';
        keep.addEventListener('click', () => { void keepFavorite(entry); });
        const actions = document.createElement('div');
        actions.className = 'favorite-actions';
        actions.append(keep, remove);
        item.append(body, actions);
        return item;
    };

    const renderDeletedRow = (entry: FavoriteClimberEntry): HTMLLIElement => {
        const item = document.createElement('li');
        item.className = 'favorite-item favorite-item-deleted';
        item.dataset.cid = String(entry.cid);
        const message = document.createElement('span');
        message.textContent = 'Favorite removed';
        const undo = OptionsUtils.actionButton(
            'link favorite-undo',
            'Undo',
            `Restore ${entry.name} to favorites`,
        );
        undo.dataset.action = 'undo';
        undo.addEventListener('click', () => { void undoDelete(entry.cid); });
        item.append(message, undo);
        return item;
    };

    // One row carries the explanation, progress, confirmation and Undo for the
    // former-buddy review. Focus follows whichever action replaces the last one.
    const renderReview = (): void => {
        const focused = document.activeElement as HTMLElement | null;
        const active = sourceFilter === 'former';
        const count = formerFavorites().length;
        if (reviewPhase === 'confirm') {
            if (!active || !count || source !== 'custom') reviewPhase = 'idle';
            else if (reviewedKey !== reviewKey()) {
                // Never let an open confirmation grow to cover other people.
                reviewPhase = 'idle';
                reviewNotice = { message: 'Your lists changed. Check who is listed, then choose Remove all… again.' };
            }
        }
        const undo = reviewPhase === 'idle' && pendingBulk?.kind === 'review' ? pendingBulk : null;
        const confirming = reviewPhase === 'confirm' || reviewPhase === 'removing';
        const noun = count === 1 ? 'favorite' : 'favorites';
        const notice = active && reviewPhase === 'idle' && !undo ? reviewNotice : null;
        const message = reviewPhase === 'checking' ? 'Checking your Buddy List…'
            : reviewPhase === 'removing' ? 'Removing…'
                : reviewPhase === 'confirm' ? `Remove ${count} ${noun} who ${count === 1 ? "isn't a buddy" : "aren't buddies"} of ${buddyListOwner()}? You can undo for 6 seconds.`
                    : undo ? undo.message
                        : notice ? notice.message
                            : `Added from buddies, but not buddies of ${buddyListOwner()} now (${relativeAge(buddyCache?.fetchedAt ?? 0)}). Keep makes one a manual favorite.`;
        // A live region repeats whatever is rewritten, so leave unchanged text alone.
        if (reviewMessageEl.dataset.message !== message) {
            reviewMessageEl.dataset.message = message;
            reviewMessageEl.textContent = message;
            if (notice?.error) appendBuddyRecovery(notice.error, reviewMessageEl);
        }
        reviewEl.hidden = !undo && (!active || (reviewPhase === 'idle' && !count && !notice));
        reviewRemoveEl.hidden = confirming || !!undo || (!count && reviewPhase === 'idle');
        reviewCancelEl.hidden = !confirming;
        reviewConfirmEl.hidden = !confirming;
        reviewUndoEl.hidden = !undo;
        reviewRemoveEl.setAttribute('aria-disabled', String(busy || reviewPhase === 'checking'));
        for (const button of [reviewCancelEl, reviewConfirmEl]) {
            button.setAttribute('aria-disabled', String(reviewPhase === 'removing'));
        }
        if (reviewPhase !== 'removing') {
            reviewConfirmEl.textContent = `Remove ${count}`;
            reviewConfirmEl.setAttribute('aria-label', `Remove ${count} ${noun}`);
        }
        if (focused && reviewEl.contains(focused) && focused.closest('[hidden]')) {
            const next = [reviewUndoEl, reviewCancelEl, reviewRemoveEl].find(button => !button.closest('[hidden]'))
                || sourceFilterEls[SOURCE_FILTERS.indexOf(sourceFilter)];
            next.focus({ preventScroll: true });
        }
    };

    const renderList = (): void => {
        const restoreFocus = OptionsUtils.listFocusRestorer(listEl, 'cid', () =>
            customPanelEl.hidden ? sourceEls.find(radio => radio.checked) : searchEl);
        const compare = sortEl.value === 'name' ? F.byName : F.byAddedAtDesc;
        const query = searchEl.value.trim();
        const groupOf = F.favoriteGrouper(buddyCache);
        const compared = !!buddyCache && buddyCache.fetchedAt > 0;
        const matchesSource = (entry: FavoriteClimberEntry): boolean => sourceFilter === 'all' || groupOf(entry) === sourceFilter;
        const sourceCounts = favorites.entries.reduce<Record<FavoritesSourceFilter, number>>((counts, entry) => {
            counts[groupOf(entry)]++;
            return counts;
        }, { all: favorites.entries.length, buddy: 0, manual: 0, former: 0 });
        buddyFilterLabelEl.textContent = compared ? 'Buddies' : 'From buddies';
        for (const button of sourceFilterEls) {
            const value = button.dataset.favoritesSourceFilter as FavoritesSourceFilter;
            const count = sourceCounts[value];
            const countNode = button.querySelector('[data-favorites-source-count]');
            if (countNode) countNode.textContent = count.toLocaleString('en-US');
            button.setAttribute('aria-pressed', String(value === sourceFilter));
            const formattedCount = count.toLocaleString('en-US');
            const noun = count === 1 ? 'favorite' : 'favorites';
            const label = value === 'buddy'
                ? compared
                    ? `Show ${formattedCount} ${noun} in your Buddy List`
                    : `Show ${formattedCount} ${noun} added from buddies`
                : value === 'manual'
                    ? `Show ${formattedCount} manually added ${noun}`
                    : value === 'former'
                        ? `Show ${formattedCount} ${noun} added from buddies but not in your Buddy List now`
                        : `Show all ${formattedCount} ${noun}`;
            button.setAttribute('aria-label', label);
            // Stay put while selected, even after the last one is dealt with.
            if (value === 'former') button.hidden = !count && sourceFilter !== 'former';
        }
        const activeRows = favorites.entries
            .filter(entry => !pendingDeletes.has(entry.cid))
            .filter(matchesSource)
            .map(entry => ({ entry, score: F.fuzzyScore(entry, query) }))
            .filter((row): row is { entry: FavoriteClimberEntry; score: number } => row.score != null);
        activeRows.sort((left, right) => query
            ? left.score - right.score || compare(left.entry, right.entry)
            : compare(left.entry, right.entry));
        const rows = activeRows.map(({ entry }) => ({ entry, item: renderFavoriteRow(entry, groupOf(entry)) }));
        for (const pending of pendingDeletes.values()) {
            if (!matchesSource(pending.entry)) continue;
            if (F.fuzzyScore(pending.entry, query) == null) continue;
            rows.push({ entry: pending.entry, item: renderDeletedRow(pending.entry) });
        }
        if (!query) rows.sort((left, right) => compare(left.entry, right.entry));
        listEl.textContent = '';
        listEl.append(...rows.map(row => row.item));
        listEl.hidden = rows.length === 0;
        const total = favorites.entries.length;
        const noun = total === 1 ? 'favorite' : 'favorites';
        const formattedTotal = total.toLocaleString('en-US');
        const formattedMatches = activeRows.length.toLocaleString('en-US');
        countEl.textContent = query || sourceFilter !== 'all'
            ? `${formattedMatches} of ${formattedTotal} ${noun}`
            : `${formattedTotal} ${noun}`;
        const described = {
            all: 'favorites',
            buddy: compared ? 'current buddies' : 'favorites added from buddies',
            manual: 'manually added favorites',
            former: 'former buddies',
        }[sourceFilter];
        emptyEl.textContent = query ? `No ${described} match “${query}”.`
            : sourceFilter === 'all' ? 'No favorite climbers yet.'
                : sourceFilter === 'former' ? 'No favorites to review.'
                    : `No ${described} yet.`;
        emptyEl.hidden = rows.length > 0;
        undoAllEl.hidden = pendingBulk?.kind !== 'mirror';
        restoreFocus();
        renderSync();
        renderReview();
    };

    const renderPanels = (): void => {
        for (const radio of sourceEls) radio.checked = radio.value === source;
        buddyPanelEl.hidden = source !== 'buddies';
        customPanelEl.hidden = source !== 'custom';
        renderBuddyStatus();
        renderList();
    };

    const mutateFavorites = async (mutation: Record<string, unknown>): Promise<FavoritesMutateResponse> => {
        const response = await send<FavoritesMutateResponse>({ type: F.MUTATION_MESSAGE_TYPE, mutation });
        if (response?.favorites) {
            favorites = F.cleanFavorites(response.favorites);
            renderList();
        }
        if (!response?.ok) {
            throw Object.assign(
                new Error(response?.error?.message || 'Favorite climbers are unavailable. Try again.'),
                { code: response?.error?.code || 'unavailable' },
            );
        }
        return response;
    };

    const refresh = async (): Promise<void> => {
        const revision = ++refreshRevision;
        try {
            const values = await store.get([F.FAVORITES_KEY, F.BUDDY_CACHE_KEY]);
            if (revision !== refreshRevision) return;
            favorites = F.cleanFavorites(values[F.FAVORITES_KEY]);
            acceptBuddyCache(values[F.BUDDY_CACHE_KEY]);
            renderPanels();
            if (pendingReplacement && !replacementBusy) {
                showReplacementConfirmation(pendingReplacement, { focus: false });
            }
        } catch {
            if (revision !== refreshRevision) return;
            flash('Favorite climbers are unavailable', { error: true });
        }
    };

    const loadSignedInBuddies = async (): Promise<{ ownerCid: number; entries: BuddyEntry[]; fetchedAt?: number }> => {
        const url = F.signedInBuddyListUrl(PEAKBAGGER_ORIGIN) ?? '';
        const result = await fetchPeakbaggerDocument(url, { kind: 'buddies' });
        if (result.kind !== 'ok') {
            if (result.error?.code === 'signed-out' || result.error?.code === 'cloudflare') {
                const fallback = await loadBuddiesInSiteTab();
                if (fallback.cache) return fallback.cache;
                // Only an unavailable fallback leaves the original diagnosis
                // standing. One that ran and ran out of time must say so: the
                // signed-out error would tell a signed-in user to sign in,
                // which is both wrong and unactionable.
                // A challenged navigation still needs a user-completed check;
                // a timeout cannot establish that the challenge disappeared.
                if (fallback.timedOut && result.error.code !== 'cloudflare') {
                    throw PeakbaggerError.failure('timeout', { resource: 'buddies' });
                }
            }
            throw result.error;
        }
        const ownerCid = ownerClimberId(result.document);
        if (ownerCid == null) throw PeakbaggerError.failure('signed-out', { resource: 'buddies' });
        return { ownerCid, entries: F.parseBuddyDocument(result.document) };
    };

    // Resolves { cache, timedOut }. The two null cases are deliberately
    // distinct: an unavailable fallback never ran and says nothing about why
    // the direct read failed, while one that ran out of time is itself the
    // failure the user needs told about.
    const UNAVAILABLE = { cache: null, timedOut: false };

    const loadBuddiesInSiteTab = async (): Promise<{ cache: BuddyCache | null; timedOut: boolean }> => {
        const tabs = extensionApi.tabs;
        const changes = extensionApi.storage.onChanged;
        let helperUrl = extensionApi.runtime.getURL?.('options/buddy-refresh.html');
        if (!helperUrl || !tabs?.create || !tabs?.remove
            || !tabs?.sendMessage
            || !changes?.addListener || !changes?.removeListener) return UNAVAILABLE;

        const promiseTabs = typeof globalThis.browser !== 'undefined'
            && extensionApi === globalThis.browser;
        // Prefer an open Buddy List, then the most recently used site tab.
        // This keeps first-party cookies/clearance on the user's working host.
        if (tabs.query) {
            try {
                const siteQuery: chrome.tabs.QueryInfo = { url: [...PEAKBAGGER_HOSTS].map(host => `https://${host}/*`) };
                const siteTabs = await (promiseTabs
                    ? tabs.query(siteQuery)
                    : new Promise<chrome.tabs.Tab[]>((resolve, reject) => tabs.query(siteQuery, result => {
                        if (extensionApi.runtime.lastError) reject(new Error('Site tabs are unavailable.'));
                        else resolve(result);
                    })));
                const buddyTab = (candidate: chrome.tabs.Tab & { url: string }): boolean => {
                    const url = new URL(candidate.url);
                    return /^\/report\/report\.aspx$/i.test(url.pathname) && url.searchParams.get('r') === 'b';
                };
                const candidates = siteTabs.filter((candidate): candidate is chrome.tabs.Tab & { url: string } => {
                    if (!candidate.url) return false;
                    try { return isPeakbaggerPageOrigin(new URL(candidate.url).origin); }
                    catch { return false; }
                }).sort((a, b) => Number(buddyTab(b)) - Number(buddyTab(a))
                    || Number(!!b.active) - Number(!!a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
                buddyOrigin = candidates.length ? new URL(candidates[0].url).origin : PEAKBAGGER_ORIGIN;
            } catch { buddyOrigin = PEAKBAGGER_ORIGIN; }
        }
        if (buddyOrigin !== PEAKBAGGER_ORIGIN) helperUrl += `#origin=${encodeURIComponent(buddyOrigin)}`;
        const buddyUrl = F.signedInBuddyListUrl(buddyOrigin);
        const createTab = (details: chrome.tabs.CreateProperties): Promise<chrome.tabs.Tab | undefined> => promiseTabs
            ? tabs.create(details)
            : new Promise((resolve, reject) => {
                tabs.create(details, created => {
                    const error = extensionApi.runtime.lastError;
                    if (error) reject(new Error(error.message || 'Could not open the Buddy List.'));
                    else resolve(created);
                });
            });
        const removeTab = (tabId: number): void => {
            if (promiseTabs) {
                void tabs.remove(tabId).catch(() => {});
                return;
            }
            tabs.remove(tabId, () => { void extensionApi.runtime.lastError; });
        };

        const startedAt = Date.now();
        let listener: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | null = null;
        let timer: ReturnType<typeof globalThis.setTimeout> | null = null;
        let tab: chrome.tabs.Tab | null = null;
        let updatedListener: ((tabId: number, change: chrome.tabs.OnUpdatedInfo) => void) | null = null;
        let finished = false;
        let reading = false;
        let readAgain = false;
        let resolveCache!: (value: BuddyCache | null) => void;
        const cachePromise = new Promise<BuddyCache | null>(resolve => {
            resolveCache = resolve;
        });
        const finish = (value: BuddyCache | null): void => {
            if (finished) return;
            finished = true;
            if (timer != null) globalThis.clearTimeout(timer);
            if (listener) changes.removeListener(listener);
            listener = null;
            timer = null;
            resolveCache(value);
        };
        const readHelper = async (): Promise<void> => {
            const tabId = tab?.id;
            if (finished || typeof tabId !== 'number' || !Number.isInteger(tabId)) return;
            if (reading) { readAgain = true; return; }
            reading = true;
            try {
                const message = { type: F.BUDDY_PAGE_READ_TYPE };
                const response = await (promiseTabs
                    ? tabs.sendMessage<typeof message, BuddyPageReadResponse | null | undefined>(tabId, message)
                    : new Promise<BuddyPageReadResponse | null | undefined>((resolveRead, rejectRead) =>
                        tabs.sendMessage<typeof message, BuddyPageReadResponse | null | undefined>(tabId, message, reply => {
                            if (extensionApi.runtime.lastError) rejectRead(new Error('Buddy List is not ready.'));
                            else resolveRead(reply);
                        })));
                const cache = F.cleanBuddyCache(response?.cache);
                if (response?.url === buddyUrl && cache && cache.fetchedAt >= startedAt
                    && Array.isArray(response?.cache?.entries)
                    && cache.entries.length === response.cache.entries.length) finish(cache);
            } catch { /* the helper can still be navigating or challenged */ }
            finally {
                reading = false;
                if (readAgain) { readAgain = false; void readHelper(); }
            }
        };
        listener = (updates, area) => {
            if (area !== 'local' || !updates[F.BUDDY_CACHE_KEY]) return;
            void readHelper();
        };
        changes.addListener(listener);
        if (tabs.onUpdated && typeof tabs.onUpdated.addListener === 'function'
            && typeof tabs.onUpdated.removeListener === 'function') {
            updatedListener = (tabId, change) => {
                if (tabId === tab?.id && change.status === 'complete') void readHelper();
            };
            tabs.onUpdated.addListener(updatedListener);
        }
        timer = globalThis.setTimeout(() => finish(null), SITE_TAB_REFRESH_MS);

        try {
            // Start at the packaged helper itself. A provisional about:blank
            // followed by an immediate update can strand Chrome 128 at loading.
            // The helper is local; its own redirect reaches the first-party site.
            tab = (await createTab({ url: helperUrl, active: false })) ?? null;
            if (typeof tab?.id !== 'number' || !Number.isInteger(tab.id)) return UNAVAILABLE;
            // Completion/cache events may precede create's callback. Reconcile
            // this exact helper immediately as well as on later notifications.
            void readHelper();
            const cache = await cachePromise;
            return { cache, timedOut: cache == null };
        } catch {
            return UNAVAILABLE;
        } finally {
            finished = true;
            if (timer != null) globalThis.clearTimeout(timer);
            if (listener) changes.removeListener(listener);
            if (updatedListener) tabs.onUpdated?.removeListener(updatedListener);
            const tabId = tab?.id;
            if (typeof tabId === 'number' && Number.isInteger(tabId)) {
                try { removeTab(tabId); }
                catch { /* the user or browser already closed it */ }
            }
        }
    };

    const refreshBuddies = (): Promise<BuddyCache | null> => {
        if (refreshPromise) return refreshPromise;
        buddyState = 'loading';
        buddyError = null;
        buddyFailure = null;
        setBusy(true);
        renderBuddyStatus();
        refreshPromise = (async (): Promise<BuddyCache | null> => {
            const snapshot = await beginBuddyCacheRead(extensionApi);
            const refreshed = await loadSignedInBuddies();
            const next: BuddyCache = { ownerCid: refreshed.ownerCid, entries: refreshed.entries, fetchedAt: refreshed.fetchedAt ?? Date.now() };
            try { await publishBuddyCache(extensionApi, snapshot, next); }
            catch (error) {
                const code = (error as { code?: unknown } | null | undefined)?.code;
                if (code !== 'storage') throw error;
                if (!buddyCache) buddyCache = next;
                buddyError = PeakbaggerError.failure('storage', { resource: 'buddies' });
                return next;
            }
            acceptBuddyCache((await store.get(F.BUDDY_CACHE_KEY))[F.BUDDY_CACHE_KEY]);
            // This list loaded, so an earlier failure no longer applies.
            if (importBuddyError) renderImportStatus();
            if (reviewNotice?.error) reviewNotice = null;
            return next;
        })().catch((error: unknown) => {
            const err = error as { code?: unknown } | null | undefined;
            buddyError = err && err.code
                ? error
                : PeakbaggerError.failure('network', { resource: 'buddies' });
            buddyFailure = {
                ownerCid: buddyCache?.ownerCid ?? null,
                fetchedAt: buddyCache?.fetchedAt ?? -1,
                failedAt: Date.now(),
            };
            return null;
        }).finally(() => {
            buddyState = 'idle';
            refreshPromise = null;
            setBusy(false);
            renderBuddyStatus();
            renderList();
        });
        return refreshPromise;
    };

    const beginDelete = async (entry: FavoriteClimberEntry): Promise<void> => {
        if (pendingDeletes.has(entry.cid)) return;
        const pending: PendingDelete = { entry, timer: undefined };
        pending.timer = globalThis.setTimeout(() => {
            pendingDeletes.delete(entry.cid);
            renderList();
        }, UNDO_MS);
        pendingDeletes.set(entry.cid, pending);
        try {
            await mutateFavorites({ kind: 'remove', cid: entry.cid });
        } catch {
            globalThis.clearTimeout(pending.timer);
            pendingDeletes.delete(entry.cid);
            renderList();
            flash("Couldn't remove the favorite", { error: true });
        }
    };

    const keepFavorite = async (entry: FavoriteClimberEntry): Promise<void> => {
        if (reviewPhase === 'removing') return;
        try {
            await mutateFavorites({ kind: 'keep', cid: entry.cid });
            if (favorites.entries.some(candidate => candidate.cid === entry.cid)) flash(`${entry.name} kept as a manual favorite`);
            else flash(`${entry.name} is no longer in your favorites`, { error: true });
        } catch {
            flash("Couldn't keep the favorite", { error: true });
        }
    };

    const undoDelete = async (cid: number): Promise<void> => {
        const pending = pendingDeletes.get(cid);
        if (!pending) return;
        try {
            await mutateFavorites({ kind: 'add', entry: pending.entry });
            globalThis.clearTimeout(pending.timer);
            pendingDeletes.delete(cid);
            renderList();
            flash('Favorite restored');
        } catch (error) {
            const err = error as { code?: unknown; message?: unknown } | null | undefined;
            flash(err?.code === 'list-conflict' && typeof err.message === 'string' ? err.message : "Couldn't restore the favorite", { error: true });
        }
    };

    // One bulk change can be undone at a time; the latest replaces the last.
    const armUndo = (pending: PendingBulkReplacement): void => {
        if (pendingBulk) globalThis.clearTimeout(pendingBulk.timer);
        pending.timer = globalThis.setTimeout(() => {
            if (pendingBulk === pending) pendingBulk = null;
            renderList();
        }, UNDO_MS);
        pendingBulk = pending;
        undoMessageEl.textContent = pending.message;
        renderList();
    };

    const beginReplacement = async (
        next: FavoriteClimbersList,
        message: string,
        expectedSignature = favoritesSignature(),
        kind: PendingBulkReplacement['kind'] = 'mirror',
    ): Promise<boolean> => {
        const snapshot = favorites;
        const pending: PendingBulkReplacement = {
            restore: () => snapshot,
            message,
            kind,
            timer: undefined,
            appliedSignature: undefined,
        };
        try {
            const response = await mutateFavorites({
                kind: 'replace',
                favorites: next,
                expectedSignature,
            });
            pending.appliedSignature = response.signature;
        } catch (error) {
            const err = error as { code?: unknown; message?: unknown } | null | undefined;
            flash((err?.code === 'stale' || err?.code === 'list-conflict') && typeof err.message === 'string'
                ? err.message
                : "Couldn't update favorites", { error: true });
            return false;
        }
        armUndo(pending);
        return true;
    };

    const undoReplacement = async (): Promise<void> => {
        if (!pendingBulk || undoBusy) return;
        const pending = pendingBulk;
        undoBusy = true;
        try {
            await mutateFavorites({
                kind: 'replace',
                favorites: pending.restore(favorites),
                expectedSignature: pending.appliedSignature ?? favoritesSignature(),
            });
            globalThis.clearTimeout(pending.timer);
            pendingBulk = null;
            if (pending.kind === 'sync') syncResult = null;
            renderList();
            flash('Custom favorites restored');
        } catch (error) {
            const err = error as { code?: unknown; message?: unknown } | null | undefined;
            flash((err?.code === 'stale' || err?.code === 'list-conflict') && typeof err.message === 'string'
                ? err.message
                : "Couldn't restore favorites", { error: true });
        } finally {
            undoBusy = false;
        }
    };

    const addClimber = async (): Promise<void> => {
        const cid = F.parseClimberInput(addInputEl.value);
        if (cid == null) {
            flash('Enter a climber id or Peakbagger climber-page link', { error: true });
            return;
        }
        addButtonEl.disabled = true;
        let name = '';
        try {
            const result = await fetchPeakbaggerDocument(F.climberPageUrl(cid) ?? '', { kind: 'climber' });
            if (result.kind !== 'ok') throw result.error;
            const doc = result.document;
            const identityLink = doc.querySelector<HTMLAnchorElement>('a[href*="ClimbListC.aspx?cid="], a[href*="climblistc.aspx?cid="]');
            const pageCid = identityLink ? numericParam(identityLink.href, 'cid', doc.baseURI) : null;
            name = F.climberNameFromDocument(doc);
            if (pageCid !== cid || !name) throw PeakbaggerError.failure('not-found', { resource: 'climber' });
        } catch (error) {
            flash(PeakbaggerError.message(error, { resource: `climber page for ID ${cid}` }), { error: true });
            addButtonEl.disabled = false;
            return;
        }
        try {
            const response = await mutateFavorites({
                kind: 'add',
                entry: { cid, name, addedAt: Date.now(), source: 'manual' },
            });
            addInputEl.value = '';
            flash(response.details?.added ? `${name} added to favorites` : `${name} is already in your favorites`);
        } catch (error) {
            const errMessage = error instanceof Error ? error.message : '';
            flash(errMessage || "The climber page loaded, but the favorite couldn't be saved on this device.", { error: true });
        } finally {
            addButtonEl.disabled = false;
        }
    };

    // Resolves why a fresh Buddy List can't be used to judge who has left, or
    // null when it can. Peakbagger lists its owner, so an empty report means
    // the page wasn't understood. Another account's list says nothing about
    // these favorites until the user has seen whose it is.
    const checkBuddyList = async (): Promise<ReviewNotice | null> => {
        const previousOwner = buddyCache?.ownerCid;
        const cache = await refreshBuddies();
        const error = !cache || buddyError ? buddyError
            : cache.entries.length ? null : PeakbaggerError.failure('parse', { resource: 'buddies' });
        if (error || !cache) return { message: PeakbaggerError.message(error), error };
        return previousOwner != null && previousOwner !== cache.ownerCid
            ? { message: `Peakbagger is now signed in as ${buddyListOwner()}. If that's the right account, try again.` }
            : null;
    };

    const removeFormerBuddies = async (): Promise<void> => {
        // The saved list can be a week old. Compare against a fresh one before
        // offering to remove anybody.
        reviewPhase = 'checking';
        reviewNotice = null;
        searchEl.value = '';
        dismissReplacementConfirmation();
        renderList();
        const notice = await checkBuddyList();
        reviewPhase = 'idle';
        if (sourceFilter === 'former') {
            reviewNotice = notice;
            if (!notice) {
                reviewedKey = reviewKey();
                reviewPhase = 'confirm';
            }
        }
        renderList();
    };

    const confirmFormerRemoval = async (): Promise<void> => {
        const former = new Set(formerFavorites().map(entry => entry.cid));
        const next: FavoriteClimbersList = {
            schemaVersion: F.SCHEMA_VERSION,
            entries: favorites.entries.filter(entry => !former.has(entry.cid)),
        };
        reviewPhase = 'removing';
        setBusy(true);
        renderReview();
        const changed = await beginReplacement(
            next,
            `${former.size} ${former.size === 1 ? 'favorite' : 'favorites'} removed`,
            favoritesSignature(),
            'review',
        );
        reviewPhase = changed ? 'idle' : 'confirm';
        setBusy(false);
        renderList();
    };

    const cancelReview = (): void => {
        reviewPhase = 'idle';
        renderReview();
    };

    // aria-disabled keeps focus but not clicks out. The second half of a
    // double-click must not reach the action that replaced the first.
    const reviewAction = (button: HTMLButtonElement, phase: ReviewPhase, action: () => void): void => {
        button.addEventListener('click', event => {
            if (button.getAttribute('aria-disabled') !== 'true' && reviewPhase === phase
                && !replacementBusy && event.detail <= 1) action();
        });
    };
    reviewAction(reviewRemoveEl, 'idle', () => { void removeFormerBuddies(); });
    reviewAction(reviewCancelEl, 'confirm', cancelReview);
    reviewAction(reviewConfirmEl, 'confirm', () => { void confirmFormerRemoval(); });
    reviewAction(reviewUndoEl, 'idle', () => { void undoReplacement(); });
    const syncBuddies = async (): Promise<void> => {
        dismissReplacementConfirmation();
        if (reviewPhase === 'confirm') cancelReview();
        reviewNotice = null;
        renderImportStatus('Checking your Buddy List…');
        const notice = await checkBuddyList();
        if (notice || !buddyCache) {
            renderImportStatus(notice?.message, notice?.error);
            return;
        }
        // Don't change a list that was left while Peakbagger was loading.
        if (source !== 'custom') {
            renderImportStatus();
            return;
        }
        setBusy(true);
        try {
            const { details, signature } = await mutateFavorites({ kind: 'merge-buddies', entries: F.otherBuddies(buddyCache) });
            const added = new Set(details?.addedCids);
            for (const cid of added) {
                globalThis.clearTimeout(pendingDeletes.get(cid)?.timer);
                pendingDeletes.delete(cid);
            }
            syncResult = {
                added: added.size, skipped: details?.skipped || 0, ignored: details?.ignored || 0,
                signature: signature ?? favoritesSignature(),
            };
            if (added.size) {
                // Undo takes out only what this sync added, so any other edit
                // made since then stays.
                armUndo({
                    restore: current => ({ ...current, entries: current.entries.filter(entry => entry.source !== 'buddy' || !added.has(entry.cid)) }),
                    message: '',
                    kind: 'sync',
                    timer: undefined,
                    appliedSignature: undefined,
                });
            } else if (pendingBulk?.kind === 'sync') {
                globalThis.clearTimeout(pendingBulk.timer);
                pendingBulk = null;
            }
            renderImportStatus();
        } catch {
            renderImportStatus("Your Buddy List loaded, but favorites couldn't be saved. Try again.");
        } finally {
            setBusy(false);
        }
    };
    syncEl.addEventListener('click', () => {
        if (busy || replacementBusy) return;
        // "Checking…" is shorter than most messages: hold the space they had.
        const feedbackEl = importStatusEl.parentElement!;
        feedbackEl.style.minHeight = `${feedbackEl.offsetHeight}px`;
        void syncBuddies().finally(() => { feedbackEl.style.minHeight = ''; });
    });
    syncUndoEl.addEventListener('click', () => { void undoReplacement(); });
    syncReviewEl.addEventListener('click', () => {
        sourceFilter = 'former';
        reviewNotice = null;
        searchEl.value = '';
        renderList();
        sourceFilterEls[SOURCE_FILTERS.indexOf('former')].focus();
    });

    refreshBuddiesEl.addEventListener('click', () => {
        void refreshBuddies().then(cache => {
            if (cache && !buddyError) flash('Buddy List refreshed');
            else if (buddyError) flashBuddyError();
        });
    });
    addFormEl.addEventListener('submit', event => { event.preventDefault(); void addClimber(); });
    sortEl.addEventListener('change', renderList);
    searchEl.addEventListener('input', renderList);
    for (const button of sourceFilterEls) {
        button.addEventListener('click', () => {
            sourceFilter = button.dataset.favoritesSourceFilter as FavoritesSourceFilter;
            reviewNotice = null;
            renderList();
        });
    }
    removeWithBuddyEl.addEventListener('change', () => {
        void save({ removeFavoriteWhenBuddyRemoved: removeWithBuddyEl.checked });
    });
    mirrorEl.addEventListener('click', () => {
        dismissReplacementConfirmation();
        if (reviewPhase === 'confirm') cancelReview();
        renderImportStatus('Loading your Buddy List…');
        void refreshBuddies().then(cache => {
            if (!cache) {
                const message = PeakbaggerError.message(buddyError);
                renderImportStatus(message, buddyError);
                flashBuddyError();
                return;
            }
            renderImportStatus();
            showReplacementConfirmation({
                kind: 'mirror',
                replacement: F.mirrorBuddies(F.otherBuddies(cache)),
            });
        });
    });
    mirrorCancelEl.addEventListener('click', () => {
        if (replacementBusy) return;
        dismissReplacementConfirmation({ restoreFocus: true });
    });
    mirrorConfirmEl.addEventListener('click', () => {
        if (!pendingReplacement || replacementBusy) return;
        if (pendingReplacement.favoritesSignature !== favoritesSignature()) {
            showReplacementConfirmation(pendingReplacement);
            return;
        }
        const pending = pendingReplacement;
        const { replacement, added, removed } = pending;
        setBusy(true);
        setReplacementBusy(true);
        renderImportStatus('Replacing custom favorites…');
        void beginReplacement(replacement, 'Custom list replaced with your Buddy List', pending.favoritesSignature)
            .then(changed => {
                setReplacementBusy(false);
                if (changed) {
                    dismissReplacementConfirmation();
                    renderImportStatus(mirrorSummary({
                        added, removed, total: replacement.entries.length,
                    }));
                    flash(`Mirror complete: ${added} added, ${removed} removed`);
                } else {
                    renderImportStatus("The Buddy List loaded, but the custom favorites couldn't be saved.");
                    mirrorConfirmEl.focus();
                }
            }).finally(() => {
                setReplacementBusy(false);
                setBusy(false);
            });
    });
    reviewEl.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || reviewPhase !== 'confirm') return;
        event.preventDefault();
        event.stopPropagation();
        cancelReview();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || mirrorConfirmationEl.hidden || replacementBusy) return;
        event.preventDefault();
        dismissReplacementConfirmation({ restoreFocus: true });
    });
    undoAllButtonEl.addEventListener('click', () => { void undoReplacement(); });

    for (const radio of sourceEls) {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            source = radio.value === 'custom' ? 'custom' : 'buddies';
            if (source !== 'custom') dismissReplacementConfirmation();
            renderPanels();
            void save({ favoritesSource: source });
        });
    }

    if (extensionApi.storage.onChanged) {
        extensionApi.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && (changes[F.FAVORITES_KEY] || changes[F.BUDDY_CACHE_KEY])) {
                globalThis.clearTimeout(refreshTimer);
                refreshTimer = globalThis.setTimeout(() => { void refresh(); }, 20);
            }
        });
    }

    void refresh();

    return {
        populate(settings) {
            source = settings && settings.favoritesSource === 'custom' ? 'custom' : 'buddies';
            removeWithBuddyEl.checked = settings?.removeFavoriteWhenBuddyRemoved === true;
            if (source !== 'custom') dismissReplacementConfirmation();
            renderPanels();
        },
    };
};
