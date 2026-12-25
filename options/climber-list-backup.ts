// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { createStableText } from '../src/ui/stable-text.ts';
import { runtimeMessage } from '../src/ui/runtime-message.ts';
import { mutateIgnored } from '../src/favorites/ignored-client.ts';
import { favoriteClimbers as F, FAVORITES_SYNC_KEY } from '../src/favorites/favorite-climbers.ts';
import * as I from '../src/favorites/ignored-climbers.ts';
import type { IgnoredSyncPreview, IgnoredSyncState, IgnoredSyncUndo } from '../src/background/climber-list-sync.ts';
import { hasGithubPermission, observeGithubAccess } from './github.ts';
import { optionsUtils } from './options-utils.ts';

type ListName = 'favorites' | 'ignored';
type Entry = I.IgnoredClimberEntry;
type Preview = IgnoredSyncPreview<Entry>;
type Controls = Record<ListName, boolean> & { unavailable?: ListName | 'both' };
interface Response {
    ok?: boolean;
    error?: { code?: string; message?: string };
    state?: IgnoredSyncState<Entry>;
    preview?: Preview | null;
    undo?: IgnoredSyncUndo<Entry> | null;
    count?: number;
    restoreId?: string;
}
const lists = ['favorites', 'ignored'] as const;
const cardParts = ['github', 'github-status', 'backup', 'restore', 'restore-undo', 'review', 'review-title', 'review-impact',
    'review-mode', 'review-conflicts', 'review-confirm', 'review-cancel'] as const;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const unavailable = 'Could not reach the backup worker. Try again.';
const sharedHelp = 'Keeps both lists in sync with GitHub. Conflicting changes require review.';

const createListCard = (list: ListName, extensionApi: typeof chrome) => {
    const send = runtimeMessage.bind(extensionApi);
    const get = <T extends HTMLElement = HTMLElement>(suffix: typeof cardParts[number]): T =>
        document.getElementById(`${list}-${suffix}`) as T;
    const noun = list === 'favorites' ? 'favorites' : 'ignored climbers';
    const root = get('github'), status = get('github-status'), backup = get<HTMLButtonElement>('backup');
    const restore = get<HTMLButtonElement>('restore'), panel = get('review'), title = get('review-title');
    const impact = get('review-impact'), mode = get<HTMLSelectElement>('review-mode'), conflicts = get('review-conflicts');
    const confirm = get<HTMLButtonElement>('review-confirm'), cancel = get<HTMLButtonElement>('review-cancel');
    const undo = get<HTMLButtonElement>('restore-undo');
    let ready = false, connected = false, enabled = false, busy = false, revision = 0;
    let pending: Preview | null = null, undoRecord: IgnoredSyncUndo<Entry> | null = null;
    let trigger: HTMLElement = backup;
    const request = async (action: string, params: Record<string, unknown> = {}): Promise<Response> => {
        const response = await send<Response>({ type: 'GITHUB_CLIMBER_LISTS', list, action, ...params });
        if (!response?.ok && !response?.preview) {
            throw Object.assign(new Error(response?.error?.message || unavailable), { code: response?.error?.code });
        }
        return response;
    };
    let acceptTimer: number | undefined;
    const stopAcceptance = (): void => {
        window.clearTimeout(acceptTimer);
        acceptTimer = undefined;
    };
    const setUndo = (record: IgnoredSyncUndo<Entry> | null, restoreId?: string): void => {
        stopAcceptance();
        if (!record && document.activeElement === undo) trigger.focus({ preventScroll: true });
        undoRecord = record;
        undo.hidden = !record;
        if (record && restoreId && list === 'favorites') {
            // Only adopt a manual restore as a backup baseline once its Undo window closes.
            acceptTimer = window.setTimeout(() => {
                setUndo(null);
                void request('accept-restore', { reviewId: restoreId }).then(refresh).catch(() => {});
            }, 6000);
        }
    };
    const controls = (): void => {
        backup.disabled = restore.disabled = !ready || !connected;
        confirm.disabled = !connected;
        for (const button of [backup, restore, confirm, cancel, undo]) optionsUtils.setButtonBusy(button, busy);
        mode.disabled = busy;
        for (const select of conflicts.querySelectorAll('select')) select.disabled = busy;
    };
    const paintImpact = (): void => {
        if (!pending) return;
        const merge = mode.value === 'merge';
        conflicts.hidden = !merge;
        const summary = pending.impacts[merge ? 'merge' : mode.value === 'github' ? 'github' : 'device'];
        const local = { ...summary.local }, remote = { ...summary.remote };
        if (merge) {
            // The worker counts an unresolved conflict as the device version.
            // A GitHub choice changes membership only for a removal vs an edit.
            for (const [index, select] of [...conflicts.querySelectorAll('select')].entries()) {
                if (!select.value) {
                    impact.textContent = 'Choose a version for each affected climber.';
                    return;
                }
                if (select.value !== 'github') continue;
                const conflict = pending.conflicts[index];
                if (!conflict.device && conflict.github) { local.added++; remote.removed--; }
                if (conflict.device && !conflict.github) { local.removed++; remote.added--; }
            }
        }
        impact.textContent = `${local.added} added and ${local.removed} removed on this device. `
            + `${remote.added} added and ${remote.removed} removed on GitHub.`;
    };
    const paintPreview = (preview: Preview): void => {
        if (preview.id === pending?.id) return;
        setUndo(null);
        pending = preview; panel.hidden = false;
        const restoring = preview.kind === 'restore';
        const missing = preview.remote === null;
        title.textContent = missing ? `Recreate the ${noun} backup on GitHub?` : restoring ? `Restore ${noun}?` : `Review ${noun}`;
        mode.value = missing ? 'device' : restoring ? 'github' : preview.kind === 'backup' ? 'device' : 'merge';
        mode.closest('label')!.hidden = restoring || missing;
        mode.querySelector<HTMLOptionElement>('option[value="github"]')!.disabled = missing;
        panel.classList.toggle('is-review', !restoring);
        confirm.textContent = missing ? 'Recreate backup' : restoring ? `Restore ${noun}` : 'Apply reviewed changes';
        confirm.classList.toggle('danger', restoring);
        confirm.classList.toggle('primary', !restoring);
        conflicts.replaceChildren();
        for (const conflict of preview.conflicts) {
            const label = document.createElement('label'); label.className = 'climber-review-conflict';
            label.append(`${conflict.device?.name || conflict.github?.name || 'Climber'} · #${conflict.cid}`);
            for (const [side, entry] of [['Device', conflict.device], ['GitHub', conflict.github]] as const) {
                const detail = document.createElement('span'); detail.className = 'desc climber-review-conflict-version';
                const date = entry ? new Date(entry.addedAt) : null;
                detail.textContent = entry
                    ? `${side}: ${entry.name} · Added ${date && Number.isFinite(date.getTime()) ? date.toLocaleDateString() : 'date unavailable'}`
                    : `${side}: Removed`;
                label.append(detail);
            }
            const select = document.createElement('select'); select.dataset.cid = String(conflict.cid);
            select.setAttribute('aria-label', `Version to keep for climber ${conflict.cid}`);
            for (const [value, choice] of [['', 'Choose version…'], ['device', conflict.device ? 'Keep device version' : 'Keep device removal'],
                ['github', conflict.github ? 'Keep GitHub version' : 'Keep GitHub removal']]) {
                const option = document.createElement('option'); option.value = value; option.textContent = choice; select.append(option);
            }
            select.addEventListener('change', () => { select.removeAttribute('aria-invalid'); paintImpact(); }); label.append(select); conflicts.append(label);
        }
        paintImpact();
    };
    const hideReview = (): void => {
        if (!panel.hidden && panel.contains(document.activeElement)) trigger.focus({ preventScroll: true });
        pending = null; panel.hidden = true;
    };
    const refresh = async (): Promise<void> => {
        const token = ++revision;
        try {
            const response = await request('status');
            if (token !== revision || busy) return;
            const state = response.state;
            if (!state) throw new Error(unavailable);
            ready = true; controls();
            enabled = state.enabled;
            backup.querySelector('span')!.textContent = enabled ? 'Sync now' : 'Back up now';
            if (response.preview && state.phase === 'review') paintPreview(response.preview);
            else hideReview();
            const detail = state.error ? ` · ${state.error}` : '';
            switch (state.phase) {
            case 'working': status.textContent = 'Syncing…'; break;
            case 'review': status.textContent = `Review changes${detail}`; break;
            case 'offline': status.textContent = `Offline — changes saved on this device${detail}`; break;
            case 'pending': status.textContent = 'Pending changes'; break;
            default:
                if (state.error) status.textContent = state.error;
                else if (state.phase === 'synced' && state.lastSuccess) status.textContent = `Synced ${new Date(state.lastSuccess).toLocaleString()}`;
                else if (state.phase === 'backed-up' && state.lastBackup) status.textContent = `Backed up ${new Date(state.lastBackup).toLocaleString()}`;
                else if (state.phase === 'restored') status.textContent = acceptTimer === undefined ? 'Restored from GitHub' : 'Restored from GitHub · Undo available for 6 seconds';
                else status.textContent = `Saved on this device · ${response.count} climbers${connected ? '' : ' · Connect GitHub above to back up'}`;
            }
        } catch (error) { if (token === revision && !busy) status.textContent = messageOf(error); }
    };
    const run = async (operation: () => Promise<Response>): Promise<void> => {
        if (busy) return;
        const focused = document.activeElement;
        busy = true; revision++; root.setAttribute('aria-busy', 'true'); controls();
        status.textContent = enabled ? 'Syncing…' : 'Working with GitHub…';
        let refreshStatus = false;
        try {
            const response = await operation();
            if (response.preview) {
                const opening = panel.hidden;
                paintPreview(response.preview);
                if (opening && focused === document.activeElement) cancel.focus({ preventScroll: true });
            } else {
                hideReview();
                setUndo(response.undo ?? null, response.restoreId);
            }
            refreshStatus = true;
        } catch (error) {
            status.textContent = messageOf(error);
            if (pending && error instanceof Error && 'code' in error && error.code === 'stale') {
                hideReview();
                refreshStatus = true;
            }
        }
        finally {
            busy = false; root.removeAttribute('aria-busy'); controls();
            if (refreshStatus) await refresh();
        }
    };
    backup.addEventListener('click', () => { if (!busy && connected) { trigger = backup; void run(() => request(enabled ? 'sync' : 'backup')); } });
    restore.addEventListener('click', () => { if (!busy && connected) { trigger = restore; void run(() => request('restore')); } });
    mode.addEventListener('change', paintImpact);
    confirm.addEventListener('click', () => {
        if (!pending || busy || !connected) return;
        const choices = Object.fromEntries([...conflicts.querySelectorAll('select')].map(select => [select.dataset.cid!, select.value]));
        if (mode.value === 'merge' && Object.values(choices).includes('')) {
            conflicts.querySelectorAll('select').forEach(select => select.setAttribute('aria-invalid', String(!select.value)));
            conflicts.querySelector<HTMLSelectElement>('[aria-invalid="true"]')?.focus({ preventScroll: true });
            return;
        }
        const reviewId = pending.id;
        void run(() => request('confirm', { reviewId, mode: mode.value, choices }));
    });
    const dismiss = (): void => {
        const reviewId = pending?.id;
        if (!busy && reviewId) void run(() => request('dismiss', { reviewId }));
    };
    cancel.addEventListener('click', dismiss);
    panel.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !busy) { event.preventDefault(); dismiss(); }
    });
    undo.addEventListener('click', () => {
        if (!undoRecord || busy) return;
        const record = undoRecord;
        stopAcceptance();
        void run(async () => {
            if (list === 'ignored') await mutateIgnored(extensionApi, { kind: 'replace', ...record });
            else {
                const response = await send({ type: F.MUTATION_MESSAGE_TYPE, mutation: { kind: 'replace',
                    favorites: { schemaVersion: 1, entries: record.entries }, expectedSignature: record.expectedSignature } });
                if (!response?.ok) throw new Error(response?.error?.message || unavailable);
            }
            return { ok: true };
        });
    });
    return { refresh, check: () => request('check').then(refresh).catch(() => {}),
        access: (granted: boolean) => { connected = granted; controls(); } };
};

export const initClimberListBackup = (extensionApi: typeof chrome): void => {
    const root = document.getElementById('climber-lists-sync')!;
    if (optionsUtils.logMissingElements('climber lists backup', Object.fromEntries([
        'climber-lists-sync', 'climber-lists-sync-enable', 'climber-lists-sync-status',
        ...lists.flatMap(list => cardParts.map(part => `${list}-${part}`)),
    ].map(id => [id, document.getElementById(id)])))) return;
    const toggle = document.getElementById('climber-lists-sync-enable') as HTMLInputElement;
    const status = createStableText(document.getElementById('climber-lists-sync-status')!);
    const mixedHelp = (favorite: boolean, connected: boolean) => `Only ${favorite ? 'favorites' : 'ignored climbers'} sync on this device. `
        + (connected ? 'Select to sync both lists.' : 'Select to turn off sync.');
    status.reserve([sharedHelp, mixedHelp(false, true), mixedHelp(false, false), unavailable]);
    const cards = { favorites: createListCard('favorites', extensionApi), ignored: createListCard('ignored', extensionApi) };
    const send = runtimeMessage.bind(extensionApi);
    let connectionVersion = 0, revision = 0, connected = false, busy = false, known = false;
    let state: Controls = { favorites: false, ignored: false };
    const request = async (action: string): Promise<Controls> => {
        const response = await send<Response & Partial<Controls>>({ type: 'GITHUB_CLIMBER_LISTS', action });
        if (!response?.ok || typeof response.favorites !== 'boolean' || typeof response.ignored !== 'boolean') {
            throw new Error(response?.error?.message || unavailable);
        }
        return { favorites: response.favorites, ignored: response.ignored, unavailable: response.unavailable };
    };
    const paint = (): void => {
        toggle.checked = state.favorites && state.ignored;
        toggle.indeterminate = state.favorites !== state.ignored;
        const canEnable = connected && !state.unavailable;
        toggle.disabled = !known || (!canEnable && !state.favorites && !state.ignored);
        toggle.setAttribute('aria-disabled', String(toggle.disabled || busy));
        if (state.unavailable) {
            const name = state.unavailable === 'favorites' ? 'Favorites' : state.unavailable === 'ignored' ? 'Ignored climbers' : 'Climber list';
            const action = state.favorites || state.ignored ? ` Select to stop syncing ${state.favorites ? 'favorites' : 'ignored climbers'}.` : '';
            status.set(`${name} sync settings could not be read.${action}`);
        } else status.set(toggle.indeterminate ? mixedHelp(state.favorites, connected) : sharedHelp);
    };
    const refresh = async (): Promise<void> => {
        const token = ++revision;
        try {
            const result = await request('status');
            if (token === revision && !busy) { known = true; state = result; paint(); }
        } catch (error) {
            if (token === revision && !busy) { known = false; paint(); status.set(messageOf(error)); }
        }
    };
    const refreshAccess = async (): Promise<void> => {
        const token = ++connectionVersion;
        const [auth, granted] = await Promise.all([send<{ connected?: boolean }>({ type: 'GITHUB_AUTH_STATUS' }), hasGithubPermission(extensionApi)]);
        if (token !== connectionVersion) return;
        connected = !!auth?.connected && granted;
        await Promise.all(lists.map(list => { cards[list].access(connected); return cards[list].refresh(); }));
        await refresh();
    };
    toggle.addEventListener('click', event => { if (busy) event.preventDefault(); });
    toggle.addEventListener('change', async () => {
        if (busy || !known) { paint(); return; }
        const next = connected && !state.unavailable && toggle.checked;
        toggle.checked = next;
        busy = true; revision++; toggle.setAttribute('aria-disabled', 'true'); root.setAttribute('aria-busy', 'true');
        try {
            state = await request(next ? 'enable' : 'disable');
            paint();
        } catch (error) {
            // A failed reply can follow a partial write. Read the actual flags before offering another action.
            try { state = await request('status'); known = true; } catch { known = false; }
            paint(); status.set(messageOf(error));
        } finally {
            busy = false; root.removeAttribute('aria-busy');
            toggle.setAttribute('aria-disabled', String(toggle.disabled));
            for (const list of lists) void cards[list].refresh();
        }
    });
    extensionApi.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[F.FAVORITES_KEY] || changes[FAVORITES_SYNC_KEY]) void cards.favorites.refresh();
        if (changes[I.IGNORED_KEY] || changes[I.SYNC_KEY]) void cards.ignored.refresh();
        if (changes[FAVORITES_SYNC_KEY] || changes[I.SYNC_KEY]) void refresh();
    });
    observeGithubAccess(extensionApi, () => { void refreshAccess(); });
    void refreshAccess();
    for (const list of lists) void cards[list].check();
};
