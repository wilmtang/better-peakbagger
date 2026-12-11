// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import * as I from '../favorites/ignored-climbers.ts';
import { requestDeadline as Deadline, type RequestDeadline } from '../net/request-deadline.ts';
import { githubErrors as Errors, type PublicGithubError } from '../github/github-errors.ts';

export type IgnoredSyncPhase =
    | 'local'
    | 'review'
    | 'offline'
    | 'backed-up'
    | 'restored'
    | 'pending'
    | 'synced'
    | 'working';

export type IgnoredReviewKind = 'backup' | 'restore' | 'setup' | 'conflict' | 'recovery';

export interface ClimberListEntry {
    cid: number;
}

// The engine's view of a stored list. Lists without a revision counter report
// 0 and rely on the content signature for staleness.
export interface ClimberSyncList<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    revision: number;
    entries: E[];
}

export interface ClimberListSyncAdapter<E extends ClimberListEntry> {
    listKey: string;
    stateKey: string;
    path: string;
    maxBytes: number;
    limit: number;
    alarms: { periodic: string; changes: string };
    // list: sentence start, listLower: mid-sentence and commit messages,
    // noun: compound modifier ("ignored-climber backup").
    copy: { list: string; listLower: string; noun: string };
    // Whether the stored list carries a revision counter the engine advances.
    revisioned: boolean;
    deferRestoreBaseline?: boolean;
    validateEntries(values: unknown): E[] | null;
    // Order-insensitive content identity.
    signature(entries: readonly E[]): string;
    // Guard used by the local replacement API when Undo is requested.
    undoSignature?(entries: readonly E[]): string;
    parseBackup(text: unknown): E[] | null;
    serializeBackup(entries: readonly E[]): string;
    mergeLists(
        base: readonly E[],
        local: readonly E[],
        remote: readonly E[],
        choices?: Readonly<Record<number, I.MergeChoice>>,
    ): I.MergeListsResult<E>;
    membershipChanges(before: readonly { cid: number }[], after: readonly { cid: number }[]): I.IgnoredMembershipChanges;
    // The value written to listKey.
    storedList(list: ClimberSyncList<E>): unknown;
}

export interface IgnoredSyncScopeInput {
    authorizationEpoch?: number;
    repo?: {
        owner?: string | null;
        name?: string | null;
        branch?: string | null;
    } | null;
}

export interface IgnoredSyncPending<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    id: string;
    kind: IgnoredReviewKind | 'sync';
    enable: boolean;
    scope: string;
    local: E[];
    revision: number;
    remote: E[] | null;
    base?: E[] | null;
    result: E[];
    controlRevision: number;
    observedHead?: string | null;
    targetBranch?: string | null;
}

export interface IgnoredSyncReview<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    id: string;
    kind: IgnoredReviewKind;
    scope: string;
    local: E[];
    revision: number;
    remote: E[] | null;
    base: E[] | null;
    expiresAt: number;
}

export interface IgnoredSyncState<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    schemaVersion: 1;
    enabled: boolean;
    controlRevision: number;
    scope: string | null;
    base: E[] | null;
    pending: IgnoredSyncPending<E> | null;
    review: IgnoredSyncReview<E> | null;
    phase: IgnoredSyncPhase;
    error: string;
    lastBackup: number | null;
    lastSuccess: number | null;
    lastChecked: number;
    retryAt: number;
    head: string | null;
    targetBranch?: string | null;
    // A local-only favorites restore can be undone. Adopt it only when the
    // Settings page acknowledges that the user kept this exact replacement.
    restoreReceipt?: { id: string; scope: string; signature: string; controlRevision: number } | null;
    // The last sync stopped because a climber would be in both lists.
    listConflict?: boolean;
}

export interface IgnoredSyncImpacts {
    local: I.IgnoredMembershipChanges;
    remote: I.IgnoredMembershipChanges;
}

export interface IgnoredSyncPreview<E extends ClimberListEntry = I.IgnoredClimberEntry> extends IgnoredSyncReview<E> {
    deviceCount: number;
    githubCount: number;
    conflicts: I.MergeConflict<E>[];
    mergeCount: number;
    impacts: {
        device: IgnoredSyncImpacts;
        github: IgnoredSyncImpacts;
        merge: IgnoredSyncImpacts;
    };
}

export interface IgnoredSyncUndo<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    entries: E[];
    expectedRevision: number;
    expectedSignature: string;
}

export interface IgnoredSyncUpdateResult {
    recovered?: boolean;
    sha?: string | null;
    branch?: string | null;
    [key: string]: unknown;
}

export interface IgnoredSyncClient {
    readRootFile(path: string, options?: { maxBytes?: number | null }): Promise<string | null>;
    updateRootFile(
        path: string,
        update: (
            current: string | null,
            context?: { head?: string; fileSha?: string | null; branch?: string },
        ) => string | Promise<string>,
        commitMessage: string,
        options?: { maxBytes?: number | null; beforeCommit?: (() => unknown | Promise<unknown>) | null },
    ): Promise<IgnoredSyncUpdateResult>;
}

export interface IgnoredSyncAccess extends IgnoredSyncScopeInput {
    client: IgnoredSyncClient;
    error?: undefined;
}

export interface IgnoredSyncAccessFailure {
    authorizationEpoch?: number;
    error: {
        code: string;
        message?: string;
        status?: number;
        retryAfterSeconds?: number;
    };
}

export type IgnoredSyncAccessResult = IgnoredSyncAccess | IgnoredSyncAccessFailure;

export interface IgnoredSyncStorage {
    get(keys: string | string[]): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
}

export interface IgnoredSyncStore<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    run<T>(operation: () => Promise<T> | T): Promise<T>;
    read(): Promise<ClimberSyncList<E>>;
    assertAllowed(entries: readonly E[]): Promise<void>;
}

export interface IgnoredSyncWriteQueue {
    run<T>(write: () => Promise<T> | T): Promise<T>;
}

export interface IgnoredSyncAlarms {
    get?(name: string): unknown;
    create(name: string, alarmInfo: { delayInMinutes?: number; periodInMinutes?: number }): unknown;
    clear?(name: string): unknown;
}

export interface CreateClimberListSyncOptions<E extends ClimberListEntry = I.IgnoredClimberEntry> {
    storage: IgnoredSyncStorage;
    store: IgnoredSyncStore<E>;
    writeQueue: IgnoredSyncWriteQueue;
    getAccess: (options: { signal?: AbortSignal }) => Promise<IgnoredSyncAccessResult>;
    alarms?: IgnoredSyncAlarms | null;
    now?: () => number;
    id?: () => string;
    // The list this engine syncs. Defaults to ignored climbers.
    adapter?: ClimberListSyncAdapter<E>;
    // Called once when sync has no common list yet and GitHub has a file:
    // true adopts that file as the common list (a baseline this device
    // already agreed to), so removals since then propagate instead of
    // returning through a first-time union.
    adoptBaseline?: ((scope: string, remote: readonly E[]) => Promise<boolean>) | null;
}

export interface IgnoredSyncActionMessage {
    action?: unknown;
    reviewId?: unknown;
    mode?: unknown;
    choices?: unknown;
    [key: string]: unknown;
}

export type IgnoredSyncFailure<E extends ClimberListEntry = I.IgnoredClimberEntry> = {
    ok: false;
    error: Omit<PublicGithubError, 'code'> & { code: string; message: string };
    preview?: IgnoredSyncPreview<E>;
};

export type IgnoredSyncResponse<E extends ClimberListEntry = I.IgnoredClimberEntry> =
    | IgnoredSyncFailure<E>
    | { ok: true; skipped: true }
    | { ok: true; preview: IgnoredSyncPreview<E>; needsReview: boolean }
    | { ok: true; state: IgnoredSyncState<E>; list?: ClimberSyncList<E>; result?: IgnoredSyncUpdateResult; undo?: IgnoredSyncUndo<E> | null; restoreId?: string }
    | { ok: true; count: number; state: IgnoredSyncState<E>; preview: IgnoredSyncPreview<E> | null };

interface SyncErrorLike {
    code?: unknown;
    message?: unknown;
    retryAfterSeconds?: unknown;
    preview?: unknown;
}

const SYNC_PHASES = new Set<string>([
    'local', 'review', 'offline', 'backed-up', 'restored', 'pending', 'synced', 'working',
]);
const REVIEW_KINDS = new Set<string>(['backup', 'restore', 'setup', 'conflict', 'recovery']);

export const ignoredSyncScope = (access: IgnoredSyncScopeInput | null | undefined): string => JSON.stringify([
    access?.authorizationEpoch ?? null,
    access?.repo?.owner ?? null,
    access?.repo?.name ?? null,
    access?.repo?.branch ?? null,
]);
function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}
export const IGNORED_SYNC_ALARM = 'bpb-ignored-sync';
export const IGNORED_CHANGE_ALARM = 'bpb-ignored-sync-changes';

// Ignored climbers: the list the engine was written for. Its keys, file,
// alarms, revision counter and copy are unchanged by the generalization.
export const ignoredListAdapter: ClimberListSyncAdapter<I.IgnoredClimberEntry> = Object.freeze({
    listKey: I.IGNORED_KEY,
    stateKey: I.SYNC_KEY,
    path: I.BACKUP_PATH,
    maxBytes: I.MAX_BYTES,
    limit: I.LIMIT,
    alarms: Object.freeze({ periodic: IGNORED_SYNC_ALARM, changes: IGNORED_CHANGE_ALARM }),
    copy: Object.freeze({ list: 'Ignored climbers', listLower: 'ignored climbers', noun: 'ignored-climber' }),
    revisioned: true,
    validateEntries: I.validateEntries,
    signature: I.signature,
    parseBackup: I.parseBackup,
    serializeBackup: (entries: readonly I.IgnoredClimberEntry[]) => I.serializeBackup(entries),
    mergeLists: I.mergeLists,
    membershipChanges: I.membershipChanges,
    storedList: (list: ClimberSyncList<I.IgnoredClimberEntry>): I.IgnoredClimbersList =>
        ({ schemaVersion: 1, revision: list.revision, entries: list.entries }),
});

const initialState = <E extends ClimberListEntry>(): IgnoredSyncState<E> => ({
    schemaVersion: 1, enabled: false, controlRevision: 0,
    scope: null, base: null, pending: null, review: null, phase: 'local', error: '',
    lastBackup: null, lastSuccess: null, lastChecked: 0, retryAt: 0, head: null,
});
export const climberSyncControlState = <E extends ClimberListEntry>(
    state: IgnoredSyncState<E>,
    enabled: boolean,
): IgnoredSyncState<E> => enabled
        ? { ...state, enabled, restoreReceipt: null, phase: state.review || state.pending ? 'review' : 'pending', error: '', listConflict: false }
        : { ...state, enabled, restoreReceipt: null, controlRevision: state.controlRevision + 1, review: null,
            phase: state.pending ? 'review' : 'local', error: state.pending ? 'An interrupted upload needs review.' : '', listConflict: false };

const automaticSyncBlocked = <E extends ClimberListEntry>(state: IgnoredSyncState<E>): boolean => !state.enabled
    || Boolean(state.review) || (state.phase === 'review' && !state.pending && !state.listConflict);
export const readClimberListSyncState = <E extends ClimberListEntry>(
    value: unknown,
    validateEntries: (values: unknown) => E[] | null,
): IgnoredSyncState<E> | null => {
    const entriesValid = (entries: unknown): entries is E[] => validateEntries(entries) !== null;
    if (value === undefined) return initialState<E>();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const state = value as Record<string, unknown>;
    if (state.schemaVersion !== 1 || typeof state.enabled !== 'boolean'
        || typeof state.controlRevision !== 'number'
        || !Number.isSafeInteger(state.controlRevision) || state.controlRevision < 0
        || (state.scope !== null && typeof state.scope !== 'string')
        || (state.base !== null && !entriesValid(state.base))
        || (state.enabled && state.base !== null && typeof state.scope !== 'string')
        || typeof state.phase !== 'string' || !SYNC_PHASES.has(state.phase)
        || typeof state.error !== 'string'
        || (state.listConflict !== undefined && typeof state.listConflict !== 'boolean')) return null;
    if (state.restoreReceipt != null) {
        const receipt = state.restoreReceipt as Record<string, unknown>;
        if (typeof receipt !== 'object' || typeof receipt.id !== 'string' || typeof receipt.scope !== 'string'
            || typeof receipt.signature !== 'string' || !Number.isSafeInteger(receipt.controlRevision)) return null;
    }
    for (const key of ['pending', 'review'] as const) {
        const raw = state[key];
        if (raw !== null && (!raw || typeof raw !== 'object' || Array.isArray(raw))) return null;
        const record = raw as Record<string, unknown> | null;
        if (record !== null && (typeof record.id !== 'string' || typeof record.scope !== 'string'
            || !entriesValid(record.local) || (record.remote !== null && !entriesValid(record.remote))
            || typeof record.revision !== 'number'
            || !Number.isSafeInteger(record.revision) || record.revision < 0)) return null;
        if (key === 'pending' && record && (!entriesValid(record.result)
            || typeof record.controlRevision !== 'number'
            || !Number.isSafeInteger(record.controlRevision))) return null;
        if (record?.base != null && !entriesValid(record.base)) return null;
        if (key === 'review' && record && (typeof record.expiresAt !== 'number' || !Number.isFinite(record.expiresAt)
            || typeof record.kind !== 'string' || !REVIEW_KINDS.has(record.kind))) return null;
    }
    return structuredClone(value) as IgnoredSyncState<E>;
};
export const readIgnoredSyncState = (value: unknown): IgnoredSyncState | null =>
    readClimberListSyncState(value, I.validateEntries);

// Storage commits share the local mutation lane. GitHub commits share the
// repository write queue. Neither queue holds the local list across network I/O.
const buildClimberListSync = <E extends ClimberListEntry>({
    storage,
    store,
    writeQueue,
    getAccess,
    alarms = null,
    now = Date.now,
    id = () => crypto.randomUUID(),
    adapter,
    adoptBaseline = null,
}: CreateClimberListSyncOptions<E> & { adapter: ClimberListSyncAdapter<E> }) => {
    const A = adapter;
    const { copy } = A;
    const undoSignature = A.undoSignature ?? A.signature;
    const backupNoun = `${copy.noun} backup`;
    const BackupNoun = `${backupNoun.charAt(0).toUpperCase()}${backupNoun.slice(1)}`;
    const limitText = A.limit.toLocaleString('en-US');
    const SYNC_ALARM = A.alarms.periodic, CHANGE_ALARM = A.alarms.changes;
    type Entry = E;
    type List = ClimberSyncList<E>;
    type State = IgnoredSyncState<E>;
    type Pending = IgnoredSyncPending<E>;
    type Review = IgnoredSyncReview<E>;
    type Preview = IgnoredSyncPreview<E>;
    type Response = IgnoredSyncResponse<E>;
    type Failure = IgnoredSyncFailure<E>;
    const remoteSignature = (entries: readonly E[] | null): string | null =>
        entries === null ? null : A.signature(entries);
    const entriesValid = (entries: unknown): entries is E[] => A.validateEntries(entries) !== null;
    const readState_ = (value: unknown): State | null => readClimberListSyncState(value, A.validateEntries);
    // A list with a revision counter advances it; one without stays at 0.
    const nextList = (current: List, entries: E[]): List => {
        if (!A.revisioned) return { revision: 0, entries };
        if (current.revision === Number.MAX_SAFE_INTEGER) fail('storage', 'The list revision cannot be advanced.');
        return { ...current, revision: current.revision + 1, entries };
    };
    let tail: Promise<unknown> = Promise.resolve();
    let generation = 0;
    let activeDeadline: RequestDeadline | null = null;
    let syncPromise: Promise<Response> | null = null;
    const serial = <T>(operation: () => Promise<T> | T): Promise<T> => {
        const result = tail.then(operation, operation);
        tail = result.catch(() => {});
        return result;
    };
    const readState = async (): Promise<State> => {
        const raw = (await storage.get(A.stateKey))[A.stateKey];
        const state = readState_(raw);
        if (!state) fail('storage', `${BackupNoun} state is unavailable. Try again.`);
        return state;
    };
    const snapshot = () => store.run(async () => ({ list: await store.read(), state: await readState() }));
    const saveState = (transform: (state: State) => State | Promise<State>): Promise<State> =>
        store.run(async () => {
            const state = await readState();
            const next = await transform(state);
            if (next === state) return state;
            if (!readState_(next)) fail('storage', `${BackupNoun} state could not be saved.`);
            await storage.set({ [A.stateKey]: next });
            return next;
        });
    const readRemote = (text: string | null): E[] | null => {
        if (text === null) return null;
        const entries = A.parseBackup(text);
        if (!entries) fail('invalid', `The ${backupNoun} is invalid, too large, or uses a newer format.`);
        return entries;
    };
    const accessFor = async (signal: AbortSignal | undefined, scope: string | null = null): Promise<IgnoredSyncAccess> => {
        const access = await getAccess({ signal });
        if (access.error) fail(access.error.code, access.error.message || 'Connect a GitHub backup repository in Settings.');
        if (scope !== null && ignoredSyncScope(access) !== scope) {
            fail('superseded', 'The GitHub connection changed. Review the lists again.');
        }
        return access;
    };
    const network = async <T>(
        operation: (context: { signal: AbortSignal | undefined; guard: (scope?: string | null) => Promise<IgnoredSyncAccess> }) => Promise<T>,
    ): Promise<T> => {
        const token = generation;
        const deadline = Deadline.createRequestDeadline(120000);
        activeDeadline = deadline;
        const assertActive = (): void => {
            if (token !== generation || deadline.signal?.aborted) {
                fail('cancelled', 'This action was cancelled. Changes remain saved on this device.');
            }
        };
        const guard = async (scope: string | null = null): Promise<IgnoredSyncAccess> => {
            assertActive();
            const access = await accessFor(deadline.signal, scope);
            assertActive();
            return access;
        };
        try { return await deadline.run(operation({ signal: deadline.signal, guard })); }
        finally { deadline.clear(); if (activeDeadline === deadline) activeDeadline = null; }
    };
    const publicFailure = (error: unknown): Failure => {
        const err = error && typeof error === 'object' ? (error as SyncErrorLike) : null;
        const code = typeof err?.code === 'string' && err.code ? err.code : 'unavailable';
        const message = typeof err?.message === 'string' && err.message
            ? err.message
            : `${copy.list} could not be backed up. Try again.`;
        return {
            ok: false,
            error: { ...Errors.publicError(error), code, message },
            ...(err?.preview ? { preview: err.preview as Preview } : {}),
        };
    };
    // softListConflict: the caller will retry after syncing the other list, so
    // a climber in both lists must not stop sync yet.
    const safely = async <T>(
        operation: () => Promise<T>,
        { softListConflict = false, confirmation }: { softListConflict?: boolean; confirmation?: IgnoredSyncActionMessage } = {},
    ): Promise<T | Failure> => {
        try { return await operation(); }
        catch (error) {
            const err = error && typeof error === 'object' ? (error as SyncErrorLike) : null;
            const errCode = typeof err?.code === 'string' ? err.code : '';
            const errMessage = typeof err?.message === 'string' ? err.message : '';
            const retryAfterSeconds = typeof err?.retryAfterSeconds === 'number' ? err.retryAfterSeconds : 0;
            // Retain the journal on any uncertain network/storage outcome.
            try {
                const listConflict = errCode === 'list-conflict';
                await saveState(state => {
                    // A confirmation from another tab can outlive the review.
                    // Only invalidate the preview that was actually checked.
                    const stale = confirmation && errCode === 'stale';
                    if (stale && (!state.review || state.review.id !== confirmation.reviewId)) return state;
                    const retryMembership = listConflict && state.enabled && !state.pending
                        && (!state.review || state.review.kind === 'setup');
                    const review = stale || retryMembership ? null : state.review;
                    return {
                        ...state,
                        phase: retryMembership && softListConflict ? 'pending'
                            : review || state.pending || ['invalid', 'stale', 'limit', 'superseded', 'missing', 'conflict', 'list-conflict', 'setup', 'review'].includes(errCode) ? 'review' : 'offline',
                        error: errMessage,
                        lastChecked: now(),
                        retryAt: retryAfterSeconds ? now() + retryAfterSeconds * 1000 : state.retryAt || 0,
                        review,
                        listConflict: retryMembership,
                    };
                });
            } catch { /* never report success when storage is unavailable */ }
            return publicFailure(error);
        }
    };
    const preview = (review: Review): Preview => {
        const remote = review.remote || [];
        const base = review.base || [];
        const merged = A.mergeLists(base, review.local, remote);
        const choices = Object.fromEntries(merged.conflicts.map(conflict => [conflict.cid, 'device' as const]));
        const candidate = A.mergeLists(base, review.local, remote, choices).entries;
        const impact = (entries: readonly Entry[]): IgnoredSyncImpacts => ({
            local: A.membershipChanges(review.local, entries),
            remote: A.membershipChanges(remote, entries),
        });
        return {
            ...review,
            deviceCount: review.local.length,
            githubCount: remote.length,
            conflicts: merged.conflicts,
            mergeCount: candidate.length,
            impacts: { device: impact(review.local), github: impact(remote), merge: impact(candidate) },
        };
    };
    const storeReview = async (
        kind: IgnoredReviewKind,
        scope: string,
        list: List,
        remote: Entry[] | null,
        base: Entry[] | null = null,
    ): Promise<Preview> => {
        const review: Review = {
            id: id(), kind, scope, local: list.entries, revision: list.revision,
            remote, base, expiresAt: now() + 10 * 60 * 1000,
        };
        await saveState(current => ({ ...current, review, restoreReceipt: null, phase: 'review', error: '', lastChecked: now(), listConflict: false }));
        return preview(review);
    };
    const prepare = (kind: IgnoredReviewKind) => network(async ({ signal, guard }) => {
        const { list, state } = await snapshot();
        const access = await accessFor(signal);
        const scope = ignoredSyncScope(access);
        const remote = readRemote(await access.client.readRootFile(A.path, { maxBytes: A.maxBytes }));
        await guard(scope);
        if (kind === 'restore' && remote === null) fail('missing', `No ${backupNoun} yet.`);
        const base = kind === 'setup' && state.base === null && remote && await adoptBaseline?.(scope, remote)
            ? remote : null;
        if (adoptBaseline && kind === 'setup' && remote) await guard(scope);
        const review = await storeReview(kind, scope, list, remote, base);
        return {
            ok: true as const,
            preview: review,
            needsReview: kind !== 'backup'
                || (remote !== null && (state.scope !== scope || remoteSignature(state.base) !== remoteSignature(remote))),
        };
    });
    const matchesReview = (review: Review, list: List) =>
        list.revision === review.revision && A.signature(list.entries) === A.signature(review.local);
    const assertReviewed = (review: Review, list: List): void => {
        if (!matchesReview(review, list)) {
            fail('stale', `${copy.list} changed. Review the updated lists before continuing.`);
        }
    };
    const reconcile = async (
        pending: Pending,
        result: IgnoredSyncUpdateResult | null | undefined,
        guard: (scope?: string | null) => Promise<IgnoredSyncAccess>,
    ) => {
        await guard(pending.scope);
        return store.run(async () => {
            const current = await store.read();
            const state = await readState();
            if (state.pending?.id !== pending.id || state.controlRevision !== pending.controlRevision) {
                fail('superseded', 'The action changed before confirmation. Review changes.');
            }
            const rebased = A.mergeLists(pending.local, current.entries, pending.result);
            // A local edit made during upload stays authoritative and pending.
            if (rebased.conflicts.length) {
                const choices = Object.fromEntries(rebased.conflicts.map(conflict => [conflict.cid, 'device' as const]));
                Object.assign(rebased, A.mergeLists(pending.local, current.entries, pending.result, choices));
            }
            if (rebased.overLimit) fail('limit', `The merged list exceeds ${limitText} climbers. Review the lists.`);
            await store.assertAllowed(rebased.entries);
            const changed = A.signature(current.entries) !== A.signature(rebased.entries);
            const list: List = changed ? nextList(current, rebased.entries) : current;
            const enabled = state.enabled || pending.enable === true;
            const hasChanges = A.signature(list.entries) !== A.signature(pending.result);
            const next: State = {
                ...state,
                enabled,
                scope: pending.scope,
                base: pending.result,
                pending: null,
                review: null,
                phase: enabled ? hasChanges ? 'pending' : 'synced' : 'backed-up',
                error: '',
                lastBackup: now(),
                lastSuccess: enabled ? now() : state.lastSuccess,
                lastChecked: now(),
                retryAt: 0,
                head: result?.recovered ? null : result?.sha || state.head,
                targetBranch: result?.branch || pending.targetBranch || state.targetBranch || null,
                listConflict: false,
            };
            await guard(pending.scope);
            await storage.set({ [A.listKey]: A.storedList(list), [A.stateKey]: next });
            if (enabled) armPeriodic();
            if (enabled && hasChanges) armChanges();
            return {
                ok: true as const,
                state: next,
                list,
                result: result ?? undefined,
                undo: changed
                    ? { entries: current.entries, expectedRevision: list.revision, expectedSignature: undoSignature(list.entries) }
                    : null,
            };
        });
    };
    const confirm = (
        reviewId: unknown,
        rawMode: unknown = 'merge',
        rawChoices: unknown = {},
    ) => network(async ({ signal, guard }) => {
        const { list, state } = await snapshot();
        const review = state.review;
        if (!review || review.id !== reviewId || review.expiresAt <= now()) {
            fail('stale', 'This preview expired. Review the lists again.');
        }
        assertReviewed(review, list);
        await guard(review.scope);
        if (review.kind === 'restore') {
            const access = await accessFor(signal, review.scope);
            const remote = readRemote(await access.client.readRootFile(A.path, { maxBytes: A.maxBytes }));
            await guard(review.scope);
            if (remote === null || remoteSignature(remote) !== remoteSignature(review.remote)) {
                fail('stale', 'The GitHub list changed. Review a fresh preview.');
            }
            return store.run(async () => {
                const current = await store.read();
                const latest = await readState();
                assertReviewed(review, current);
                if (latest.review?.id !== review.id) fail('stale', 'Review the lists again.');
                const changed = A.signature(current.entries) !== A.signature(remote);
                const replacement: List = changed ? nextList(current, remote) : current;
                await store.assertAllowed(replacement.entries);
                const defer = A.deferRestoreBaseline && changed && !latest.enabled;
                const restoreReceipt = defer ? { id: review.id, scope: review.scope,
                    signature: undoSignature(replacement.entries), controlRevision: latest.controlRevision } : null;
                const next: State = {
                    ...latest,
                    review: null,
                    restoreReceipt,
                    phase: latest.enabled ? 'pending' : 'restored',
                    error: '',
                    listConflict: false,
                    ...(!latest.enabled && !defer ? { scope: review.scope, base: remote } : {}),
                };
                await guard(review.scope);
                await storage.set({ [A.listKey]: A.storedList(replacement), [A.stateKey]: next });
                if (latest.enabled) armChanges();
                return {
                    ok: true as const,
                    state: next,
                    list: replacement,
                    ...(restoreReceipt ? { restoreId: restoreReceipt.id } : {}),
                    undo: changed
                        ? { entries: current.entries, expectedRevision: replacement.revision, expectedSignature: undoSignature(replacement.entries) }
                        : null,
                };
            });
        }
        const mode = rawMode === undefined ? 'merge' : rawMode;
        if (typeof mode !== 'string' || !['device', 'github', 'merge'].includes(mode)) {
            fail('invalid', 'Choose how to reconcile the lists.');
        }
        if (mode === 'github' && review.remote === null) {
            fail('missing', 'There is no GitHub list to use. Keep this device’s list or cancel.');
        }
        const choices = rawChoices && typeof rawChoices === 'object'
            ? (rawChoices as Readonly<Record<number, I.MergeChoice>>)
            : {};
        const merged = mode === 'device' ? { entries: review.local, conflicts: [] as I.MergeConflict<E>[] }
            : mode === 'github' ? { entries: review.remote || [], conflicts: [] as I.MergeConflict<E>[] }
                : A.mergeLists(review.base || [], review.local, review.remote || [], choices);
        if (merged.conflicts.length) fail('conflict', 'Choose a version for each affected climber.');
        if (!entriesValid(merged.entries)) fail('limit', `The merged list exceeds ${limitText} climbers.`);
        const pendingBox: { value: Pending | null } = { value: null };
        const result = await writeQueue.run(async () => {
            const access = await guard(review.scope);
            return access.client.updateRootFile(A.path, async (text, metadata = {}) => {
                const remote = readRemote(text);
                await guard(review.scope);
                if (remoteSignature(remote) !== remoteSignature(review.remote)) {
                    fail('stale', 'The GitHub list changed. Review a fresh preview.');
                }
                await store.run(async () => {
                    const current = await store.read();
                    const latest = await readState();
                    assertReviewed(review, current);
                    if (latest.review?.id !== review.id) fail('stale', 'Review the lists again.');
                    await store.assertAllowed(merged.entries);
                    const nextPending: Pending = {
                        id: id(),
                        kind: review.kind,
                        enable: review.kind === 'setup' || latest.enabled,
                        scope: review.scope,
                        local: current.entries,
                        revision: current.revision,
                        remote,
                        result: merged.entries,
                        controlRevision: latest.controlRevision,
                        targetBranch: metadata.branch || null,
                    };
                    pendingBox.value = nextPending;
                    await storage.set({ [A.stateKey]: { ...latest, pending: nextPending, review: null, phase: 'working', error: '', listConflict: false } });
                });
                return remoteSignature(remote) === A.signature(merged.entries)
                    ? (text ?? A.serializeBackup(merged.entries))
                    : A.serializeBackup(merged.entries);
            }, `Reconcile ${copy.listLower}`, {
                maxBytes: A.maxBytes,
                beforeCommit: async () => {
                    await guard(review.scope);
                    const current = await snapshot();
                    assertReviewed(review, current.list);
                    if (!pendingBox.value) fail('stale', 'Review changes again.');
                    await store.assertAllowed(pendingBox.value.result);
                },
            });
        });
        if (!pendingBox.value) fail('stale', 'Review changes again.');
        return reconcile(pendingBox.value, result, guard);
    });
    const armPeriodic = () => {
        if (!alarms) return;
        const token = generation;
        void Promise.resolve(alarms.get?.(SYNC_ALARM)).then(async rawExisting => {
            const existing = rawExisting as { periodInMinutes?: number } | undefined;
            const state = await readState();
            if (token !== generation || !state.enabled) return;
            if (existing?.periodInMinutes !== 15) {
                return alarms.create(SYNC_ALARM, { delayInMinutes: 15, periodInMinutes: 15 });
            }
        }).catch(() => {});
    };
    const armChanges = (delayInMinutes = 0.5) => {
        if (alarms) {
            void Promise.resolve(alarms.create(CHANGE_ALARM, { delayInMinutes })).catch(() => {});
        }
    };
    const cancel = () => { generation++; activeDeadline?.abort(); };
    const recover = async (
        state: State,
        signal: AbortSignal | undefined,
        guard: (scope?: string | null) => Promise<IgnoredSyncAccess>,
    ) => {
        const pending = state.pending;
        if (!pending) return null;
        const access = await accessFor(signal, pending.scope);
        const remote = readRemote(await access.client.readRootFile(A.path, { maxBytes: A.maxBytes }));
        await guard(pending.scope);
        const accepted = remoteSignature(remote) === A.signature(pending.result);
        if (accepted && state.controlRevision === pending.controlRevision) {
            return reconcile(pending, { recovered: true }, guard);
        }
        if (!accepted && remoteSignature(remote) === remoteSignature(pending.remote)) {
            await saveState(current => {
                if (current.pending?.id !== pending.id) fail('superseded', 'Review changes again.');
                return { ...current, pending: null, phase: current.enabled ? 'pending' : 'review', error: '' };
            });
            return null;
        }
        const list = (await snapshot()).list;
        const review = await storeReview('recovery', pending.scope, list, remote);
        const reason = accepted ? 'A cancelled upload may have completed.' : 'The interrupted upload could not be confirmed.';
        throw Object.assign(new Error(`${reason} Review the current lists.`), {
            code: 'review',
            preview: review,
        });
    };
    type SyncOptions = { automatic?: boolean; softListConflict?: boolean; retryConflict?: boolean; requireEnabled?: boolean };
    const syncOperation = ({ automatic = false, retryConflict = false, requireEnabled = false }: SyncOptions = {}): Promise<Response> =>
        network(async ({ signal, guard }) => {
            const token = generation;
            let observed = await snapshot();
            // A check can wait behind a manual preview or opt-out. Revalidate on
            // entering the operation lane before automatic work can replace review.
            if (((requireEnabled || retryConflict) && !observed.state.enabled) || (retryConflict && !observed.state.listConflict)) return { ok: true as const, skipped: true as const };
            if (automatic && automaticSyncBlocked(observed.state)) return { ok: true as const, skipped: true as const };
            if (observed.state.retryAt > now()) {
                fail('rate-limit', 'GitHub asked us to wait before retrying. Changes remain saved on this device.');
            }
            if (observed.state.pending) {
                const recovered = await recover(observed.state, signal, guard);
                if (recovered) return recovered;
                observed = await snapshot();
            }
            if (!observed.state.enabled) {
                if (automatic || requireEnabled || retryConflict) return { ok: true, skipped: true };
                return prepare('setup');
            }
            if (observed.state.base === null) {
                // Establish a fresh baseline by keeping both lists. Ambiguous
                // metadata and oversized unions still require an explicit review.
                const prepared = await prepare('setup');
                const merged = A.mergeLists(prepared.preview.base || [], prepared.preview.local, prepared.preview.remote || []);
                if (merged.conflicts.length || merged.overLimit) return prepared;
                // Confirmation starts a new network stage. It must not adopt a
                // newer generation after this automatic setup was cancelled.
                if (token !== generation || signal?.aborted) fail('cancelled', 'This action was cancelled.');
                return confirm(prepared.preview.id, 'merge');
            }
            const scope = observed.state.scope;
            const pendingBox: { value: Pending | null } = { value: null };
            const result = await writeQueue.run(async () => {
                const access = await guard(scope);
                return access.client.updateRootFile(A.path, async (text, metadata = {}) => {
                    const remote = readRemote(text);
                    await guard(scope);
                    const { list, state } = await snapshot();
                    if (!state.enabled || state.scope !== scope) fail('superseded', 'Set up sync for the current GitHub connection.');
                    if (state.targetBranch && metadata.branch && state.targetBranch !== metadata.branch) {
                        fail('setup', 'The repository default branch changed. Set up sync again.');
                    }
                    if (remote === null) {
                        const review = await storeReview('recovery', scope!, list, null);
                        throw Object.assign(new Error(`The ${copy.noun} file disappeared. Review changes before recreating it.`), {
                            code: 'review',
                            preview: review,
                        });
                    }
                    const merged = A.mergeLists(state.base || [], list.entries, remote);
                    if (merged.conflicts.length || merged.overLimit) {
                        const review = await storeReview('conflict', scope!, list, remote, state.base);
                        throw Object.assign(new Error(merged.overLimit ? `The merged list exceeds ${limitText} climbers.`
                            : 'Both lists changed the same climber. Choose which version to keep.'), {
                            code: 'review',
                            preview: review,
                        });
                    }
                    await store.run(async () => {
                        const current = await store.read();
                        const latest = await readState();
                        if (!latest.enabled || latest.scope !== scope || current.revision !== list.revision
                            || A.signature(current.entries) !== A.signature(list.entries)) {
                            fail('stale', 'The list changed before upload. Sync again.');
                        }
                        try {
                            await store.assertAllowed(merged.entries);
                        } catch (error) {
                            if (error && typeof error === 'object' && 'code' in error && error.code === 'list-conflict'
                                && latest.base && !latest.pending) {
                                // Both files can receive moves in opposite directions. Apply just
                                // the agreed-to remote removals so the other list can accept its
                                // additions. Advance exactly those IDs in the common baseline.
                                const retained = new Set(merged.entries.map(entry => entry.cid));
                                const removed = new Set(current.entries.filter(entry => !retained.has(entry.cid)).map(entry => entry.cid));
                                if (removed.size) {
                                    await guard(scope);
                                    const remaining = current.entries.filter(entry => !removed.has(entry.cid));
                                    await storage.set({
                                        [A.listKey]: A.storedList(nextList(current, remaining)),
                                        [A.stateKey]: { ...latest, base: latest.base.filter(entry => !removed.has(entry.cid)) },
                                    });
                                }
                            }
                            throw error;
                        }
                        const nextPending: Pending = {
                            id: id(),
                            kind: 'sync',
                            enable: true,
                            scope: scope!,
                            local: list.entries,
                            revision: list.revision,
                            remote,
                            result: merged.entries,
                            controlRevision: latest.controlRevision,
                            observedHead: metadata.head || null,
                            targetBranch: metadata.branch || null,
                        };
                        pendingBox.value = nextPending;
                        await guard(scope);
                        await storage.set({ [A.stateKey]: { ...latest, pending: nextPending, review: null, phase: 'working', error: '' } });
                    });
                    return remoteSignature(remote) === A.signature(merged.entries)
                        ? (text ?? A.serializeBackup(merged.entries))
                        : A.serializeBackup(merged.entries);
                }, `Sync ${copy.listLower}`, {
                    maxBytes: A.maxBytes,
                    beforeCommit: async () => {
                        await guard(scope);
                        const current = await snapshot();
                        const activePending = pendingBox.value;
                        if (!activePending) fail('stale', 'The list changed before upload. Sync again.');
                        await store.assertAllowed(activePending.result);
                        if (!current.state.enabled || current.state.controlRevision !== activePending.controlRevision
                            || current.list.revision !== activePending.revision
                            || A.signature(current.list.entries) !== A.signature(activePending.local)) {
                            fail('stale', 'The list changed before upload. Sync again.');
                        }
                    },
                });
            });
            if (!pendingBox.value) fail('stale', 'The list changed before upload. Sync again.');
            return reconcile(pendingBox.value, result, guard);
        });
    type ConflictOptions = Pick<SyncOptions, 'softListConflict' | 'requireEnabled'>;
    const sync = (options: ConflictOptions & { automatic?: boolean } = {}): Promise<Response> => {
        if (syncPromise) return syncPromise;
        const operation = serial(() => safely(() => syncOperation(options), options));
        syncPromise = operation;
        void operation.finally(() => { if (syncPromise === operation) syncPromise = null; });
        return operation;
    };
    const automatic = async (options: ConflictOptions = {}): Promise<Response> => {
        const { state } = await snapshot();
        if (automaticSyncBlocked(state)) return { ok: true, skipped: true };
        const access = await getAccess({});
        if (access.error && ['not-connected', 'no-repo'].includes(access.error.code)) return { ok: true, skipped: true };
        if (state.retryAt > now()) {
            armChanges(Math.max(0.5, (state.retryAt - now()) / 60000));
            return { ok: true, skipped: true };
        }
        const response = await sync({ ...options, automatic: true });
        if (!response.ok && response.error.code !== 'list-conflict' && (await readState()).phase !== 'review') {
            armChanges(Math.max(1, (response.error?.retryAfterSeconds || 60) / 60));
        }
        return response;
    };
    // Settings refreshes on storage changes. Even failed reads must stay read-only.
    const status = (): Promise<Response> => snapshot().then(({ list, state }) => {
        if (state.review) {
            state.phase = 'review';
            const expired = state.review.expiresAt <= now();
            if (expired || !matchesReview(state.review, list)) {
                state.error = expired ? 'This preview expired. Review the lists again.'
                    : `${copy.list} changed. Review the updated lists before continuing.`;
                state.review = null;
            }
        }
        if (state.enabled && state.phase === 'synced' && A.signature(list.entries) !== remoteSignature(state.base)) {
            state.phase = 'pending';
        } else if (!state.enabled && (state.phase === 'backed-up' || state.phase === 'restored')) {
            const stillCurrent = state.restoreReceipt
                ? undoSignature(list.entries) === state.restoreReceipt.signature
                : A.signature(list.entries) === remoteSignature(state.base);
            if (!stillCurrent) state.phase = 'local';
        }
        return { ok: true as const, count: list.entries.length, state, preview: state.review ? preview(state.review) : null };
    }).catch(publicFailure);
    const refreshControlAlarms = async (enabled: boolean): Promise<void> => {
        if (enabled) {
            armPeriodic();
            armChanges();
        } else if (alarms?.clear) {
            await alarms.clear(SYNC_ALARM);
            await alarms.clear(CHANGE_ALARM);
        }
    };
    const disable = async (): Promise<Response> => {
        cancel();
        await refreshControlAlarms(false);
        return safely(async () => ({
            ok: true as const,
            state: await saveState(state => climberSyncControlState(state, false)),
        }));
    };
    const enable = (): Promise<Response> => {
        const token = generation;
        return serial(() => safely(async () => {
            const state = await saveState(current => {
                if (token !== generation) fail('cancelled', 'This action was cancelled.');
                return climberSyncControlState(current, true);
            });
            await refreshControlAlarms(true);
            return { ok: true as const, state };
        }));
    };
    const connectionChanged = (options: ConflictOptions = {}): Promise<Response | void> => {
        cancel();
        if (alarms?.clear) {
            void alarms.clear(SYNC_ALARM);
            void alarms.clear(CHANGE_ALARM);
        }
        return saveState(state => ({
            ...state,
            controlRevision: state.controlRevision + 1,
            scope: null,
            base: null,
            targetBranch: null,
            restoreReceipt: null,
            review: null,
            phase: state.pending ? 'review' : state.enabled ? 'pending' : 'local',
            error: state.pending ? 'An interrupted upload needs review.' : '',
            listConflict: false,
        })).then(() => start(options)).catch(() => {});
    };
    const localChanged = async ({ otherList = false }: { otherList?: boolean } = {}): Promise<void> => {
        const token = generation;
        const changed = await store.run(async () => {
            const list = await store.read();
            const state = await readState();
            if (!state.enabled || (otherList && !state.listConflict)) return false;
            if (!state.listConflict && A.signature(list.entries) === remoteSignature(state.base)) return false;
            await storage.set({ [A.stateKey]: { ...state,
                phase: state.review ? 'review' : 'pending', error: state.listConflict ? '' : state.error } });
            return true;
        });
        if (changed && token === generation) armChanges();
    };
    const start = async ({ startup = false, ...options }: { startup?: boolean } & ConflictOptions = {}): Promise<Response> => {
        const { state } = await snapshot();
        if (state.enabled) {
            armPeriodic();
            if (startup || state.pending || state.base === null) return automatic(options);
            return { ok: true, skipped: true };
        }
        // Setup was confirmed, but the worker stopped before reconciliation.
        if (state.pending?.enable && state.pending.controlRevision === state.controlRevision) return sync(options);
        return { ok: true, skipped: true };
    };
    const check = async (options: ConflictOptions): Promise<Response> => {
        const { state } = await snapshot();
        if (now() - (state.lastChecked || 0) < 60000) return { ok: true, skipped: true };
        return automatic(options);
    };
    const action = (message: IgnoredSyncActionMessage, options: ConflictOptions = {}): Promise<Response> => {
        if (message.action === 'accept-restore' && A.deferRestoreBaseline) {
            return serial(() => network(async ({ guard }) => store.run(async () => {
                const state = await readState();
                const receipt = state.restoreReceipt;
                if (!receipt || receipt.id !== message.reviewId || state.enabled || state.pending || state.review
                    || receipt.controlRevision !== state.controlRevision) fail('stale', 'The restore changed before confirmation.');
                const list = await store.read();
                if (undoSignature(list.entries) !== receipt.signature) fail('stale', 'The restored favorites have since changed.');
                await guard(receipt.scope);
                const next = { ...state, scope: receipt.scope, base: list.entries, restoreReceipt: null };
                await storage.set({ [A.stateKey]: next });
                return { ok: true as const, state: next };
            })).catch(publicFailure));
        }
        if (message.action === 'enable') return enable();
        if (message.action === 'disable') return disable();
        if (message.action === 'sync') return sync(options);
        if (message.action === 'check') return safely(() => check(options));
        return serial(() => safely(async () => {
            if (message.action === 'setup') return prepare('setup');
            if (message.action === 'backup' || message.action === 'restore') {
                if (message.action === 'backup' && (await snapshot()).state.enabled) return syncOperation();
                const prepared = await prepare(message.action);
                if (!prepared.needsReview) return confirm(prepared.preview.id, 'device');
                return prepared;
            }
            if (message.action === 'dismiss') {
                return {
                    ok: true as const,
                    state: await saveState(state => {
                        if (!state.review || (message.reviewId !== undefined && message.reviewId !== state.review.id)) return state;
                        return {
                            ...state,
                            review: null,
                            phase: state.pending ? 'review' : state.enabled ? 'pending' : 'local',
                            error: '',
                        };
                    }),
                };
            }
            if (message.action === 'confirm') return confirm(message.reviewId, message.mode, message.choices);
            fail('invalid', `Invalid ${backupNoun} action.`);
        }, { confirmation: message.action === 'confirm' ? message : undefined }));
    };
    return {
        status,
        action,
        automatic: (options: ConflictOptions = {}) => safely(() => automatic(options)),
        retryListConflict: () => serial(() => safely(() => syncOperation({ retryConflict: true }))),
        refreshControlAlarms,
        cancel,
        connectionChanged,
        localChanged,
        start,
        onAlarm: (name: string, options: ConflictOptions = {}): Promise<Response> | undefined =>
            [SYNC_ALARM, CHANGE_ALARM].includes(name) ? safely(() => automatic(options)) : undefined,
    };
};

// Existing callers default to ignored climbers. Every other entry type must
// supply its validation and serialization together with its store.
type ConfiguredSync<E extends ClimberListEntry> = CreateClimberListSyncOptions<E> & { adapter: ClimberListSyncAdapter<E> };
type DefaultSync = CreateClimberListSyncOptions & { adapter?: undefined };

export function createClimberListSync(options: DefaultSync): ReturnType<typeof buildClimberListSync<I.IgnoredClimberEntry>>;
export function createClimberListSync<E extends ClimberListEntry>(options: ConfiguredSync<E>): ReturnType<typeof buildClimberListSync<E>>;
export function createClimberListSync<E extends ClimberListEntry>(options: DefaultSync | ConfiguredSync<E>) {
    return options.adapter ? buildClimberListSync(options) : buildClimberListSync({ ...options, adapter: ignoredListAdapter });
}
