// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { createGarminBadge } from './garmin-badge.ts';
import { createGarminStore, garminPublicSummary } from './garmin-store.ts';
import { createGarminClient, GarminError, GARMIN_PERMISSION, positiveId } from './garmin-api.ts';
import { decodeGarminRecording } from './fit-activity.ts';
import { createPackagedPageMatcher } from '../background/sender-policy.ts';
import { settingsSchema as Schema } from '../settings/settings-schema.ts';
import { publicErrors as PublicErrors } from '../background/public-errors.ts';
import { captureErrorPolicy } from '../capture/capture-error-policy.ts';

type GarminExt = typeof chrome;
type GarminPreferences = typeof Schema.DEFAULTS;
interface GarminSettings { requireCurrent(): Promise<GarminPreferences> }
interface RouteAnalysis {
    matches: { id: number; name: string; classification: string; confidence?: number; evidence?: unknown }[];
    route?: { lat: number; lon: number; ele?: number; time: unknown }[][]; waypoints?: unknown[];
    tripName?: string; nightsOut?: number | null; dayStats?: unknown[]; trackSummary?: Record<string, unknown>;
}
interface GarminItem {
    id: string; owner?: string | null; cid?: string | null; phase: string; createdAt?: number; saved: string[];
    summary: { id?: string; name?: string; date?: string; type?: string; owner?: string | null; localStart?: string; utcStart?: string };
    analysis?: RouteAnalysis | null; error?: string | null; handoff?: { jobId?: string; tabId?: number; phase?: string } | null;
    revision?: number; retryAt?: number; undoUntil?: number; previousPhase?: string;
    // A peak check that would fail the same way every time (an oversized route).
    // Only Refresh from Garmin tries it again.
    permanent?: boolean;
    // Summit lookups for this activity that ran out of time in a row.
    timeouts?: number;
}
interface GarminReceipt {
    owner?: string | null; cid?: string | null; date?: string; dismissed?: boolean; complete?: boolean;
    fromToolbar?: boolean; jobId?: string; peaks?: Record<string, string>;
    // When the receipt was last written. Older receipts have none.
    at?: number;
    // Earlier toolbar jobs whose surviving draft tabs may still be saved.
    previousJobIds?: string[];
}
interface GarminConnection { key: string | null; subject?: string; owner?: string | null; cid?: string | null; connectedDate?: string; enabled?: boolean }
interface GarminScan { from: string; to: string; scope: string; signature: string; offset: number; full: boolean; head: string | null }
// `storage` marks the byte limit: unlike the 200-item limit, no further preparation
// can succeed until an item is removed.
interface GarminFailure { code: string; message?: string; storage?: boolean }
interface GarminState {
    epoch: number; credentialEpoch?: number; revision?: number; connection: GarminConnection | null;
    items: Record<string, GarminItem>; receipts: Record<string, GarminReceipt>; scan: GarminScan | null;
    lastCheck: number; lastFull: number; retryAt: number; error: GarminFailure | null;
    featureEnabled?: boolean; scope?: string; privacy?: string; preparePending?: boolean;
    peakbaggerBlocked?: { code: string; retryAt: number } | null;
}
type GarminSummary = ReturnType<typeof garminPublicSummary>;
// The stored state as this owner reads it, for callers that open the store directly.
export type GarminImportState = GarminState;
interface GarminStore {
    read(): Promise<GarminState>; summary(): Promise<GarminSummary>;
    mutate<Result>(mutate: (state: GarminState) => Result): Promise<Result>; close(): Promise<void>;
}
interface GarminAccount { subject: string; owner?: string | null }
interface GarminService {
    owner(): Promise<string | GarminAccount>;
    list(range: { from: string; to: string; start: number }): Promise<(GarminItem['summary'] & { id: string; date: string; type: string })[]>;
    recording(id: string, owner?: string | null): Promise<ArrayBuffer>;
}
interface BindingContext { cid: string; [key: string]: unknown }
interface CheckOptions { prepareOnly?: boolean; resume?: boolean; tabId?: number | null; manual?: boolean }
interface GarminMessage { type: string; id: string; key: string; full?: boolean; deleteData?: boolean; tabId?: number; selectedIds?: unknown[]; includeTimestampsOnce?: boolean }
interface CaptureJob { id: string; activityId: string; cid: string; selectedIds: (string | number)[]; recapture?: boolean }
interface GarminImportDependencies {
    ext: GarminExt; settings: GarminSettings; store?: GarminStore;
    clientFactory?: (options: { key: string | null; signal?: AbortSignal }) => GarminService;
    decode?: (bytes: ArrayBuffer, options: { signal: AbortSignal; retainWaypoints: boolean }) => Promise<unknown>;
    prepare: (item: GarminItem, route: unknown, context: BindingContext, signal: AbortSignal) => Promise<Partial<GarminItem>>;
    binding: (cid: string | null | undefined, options: { tabId: number | null; signal: AbortSignal }) => Promise<BindingContext>;
    openDrafts: (message: GarminMessage, sender: chrome.runtime.MessageSender) => unknown;
    clock?: () => number; date?: () => string;
}
const failureCode = (error: unknown) => (error as { code?: string } | null)?.code;
// Why peak checks are paused, as the inbox explains it. Anything else is the
// generic "open Peakbagger" block.
const PEAKBAGGER_BLOCKS = ['cloudflare', 'rate-limit', 'peakbagger-host', 'peakbagger-signed-out', 'peakbagger-climber'];
// A summit lookup that ran out of time may succeed on a less busy try: retry
// after 10 minutes, then an hour, then stop until Refresh, so a route that
// always times out does not keep loading Peakbagger.
const TIMEOUT_RETRY_MS = [10 * 60000, 3600000];

export const GARMIN_ALARM = 'bpb-garmin-check';
// The stored "walking" preference remains compatible with existing installations.
const MOUNTAIN_ACTIVITY_TYPES = ['hiking', 'walking', 'trail_running', 'mountaineering', 'rock_climbing', 'backcountry_skiing_snowboarding'];
const DAY = 86400000;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function importRange(settings: GarminPreferences, connectionDate: string | undefined, lastCheck: number, full: boolean, date = today()) {
    const start = (settings.garminHistoryStart || connectionDate) as string;
    const scope = start === 'all' ? '1970-01-01' : start;
    const lookback = new Date(Date.parse(`${date}T00:00:00Z`) - (settings.garminRecentDays - 1) * DAY).toISOString().slice(0, 10);
    const catchup = lastCheck ? new Date(lastCheck - DAY).toISOString().slice(0, 10) : lookback;
    return { from: full ? scope : [scope, [lookback, catchup].sort()[0]].sort().at(-1) as string, to: date };
}
export function createGarminImports({ ext, settings, store: durableStore = createGarminStore<GarminState>(),
    clientFactory = createGarminClient as unknown as NonNullable<GarminImportDependencies['clientFactory']>,
    decode = decodeGarminRecording as unknown as NonNullable<GarminImportDependencies['decode']>,
    prepare, binding, openDrafts, clock = Date.now, date = today }: GarminImportDependencies) {
    const badge = createGarminBadge({ ext, settings, summary: () => durableStore.summary() });
    // Every inbox write, including the worker's draft handoffs, can change the queue.
    const store: GarminStore = { ...durableStore, async mutate(mutate) {
        try { return await durableStore.mutate(mutate); } finally { void badge.sync(); }
    } };
    const trusted = createPackagedPageMatcher(ext, ['options/options.html', 'options/inbox.html']);
    const popup = createPackagedPageMatcher(ext, ['popup/popup.html']);
    let visiting: Promise<void> | null = null; let running: Promise<void> | null = null; let queuedFull: Promise<void> | null = null;
    let queuedResume: Promise<void> | null = null; let queuedResumeOptions: CheckOptions = {}; let controller: AbortController | null = null; let opening: Promise<{ ok: boolean; tabId?: number }> | null = null;
    let client: GarminService | null = null; let clientEpoch = -1;
    let publicCache: { revision: number; items: unknown[]; history: { id: string; complete: boolean; dismissed: boolean; date: string; undoUntil: number }[] } | null = null;
    let connectionAttempt: AbortController | null = null;
    const mutateEpoch = <Result>(epoch: number, mutate: (state: GarminState) => Result) => store.mutate(state => {
        if (state.epoch !== epoch) throw new GarminError('cancelled'); return mutate(state);
    });
    // An item a check may prepare: queued, or a failed check whose retry is due.
    // Check now (manual) retries a failed check at once; a permanent failure
    // waits for Refresh from Garmin.
    const preparable = (item: GarminItem, manual = false) => !item.handoff && ['waiting', 'error'].includes(item.phase)
        && !item.permanent && (!(item.retryAt! > clock()) || (manual && item.phase === 'error'));
    const api = (state: GarminState) => {
        if (clientEpoch !== state.epoch) { client = clientFactory({ key: state.connection!.key, signal: controller?.signal }); clientEpoch = state.epoch; }
        return client!;
    };
    const permission = () => ext.permissions.contains({ origins: [GARMIN_PERMISSION] });
    const identity = async (service: GarminService): Promise<GarminAccount> => { const result = await service.owner();
        return typeof result === 'string' ? { subject: result, owner: result } : result; };
    const verifiedAccount = (previous: GarminConnection | null | undefined, account: GarminAccount) => {
        if (previous && ((previous.subject || previous.owner) !== account.subject
            || previous.owner && account.owner && previous.owner !== account.owner)) throw new GarminError('identity');
        return { ...account, owner: account.owner || previous?.owner || null };
    };
    const reconcile = async () => {
        void badge.sync();
        await ext.alarms.clear(GARMIN_ALARM);
        const [state, prefs] = await Promise.all([store.read(), settings.requireCurrent()]);
        if (!prefs.enableGarminInbox || !state.connection?.key || state.error?.code === 'key-rejected' || !await permission()) return;
        if (state.error?.code === 'capacity' && !state.preparePending) {
            // Dismiss keeps its snapshot until Undo expires. The inbox may
            // close before then, so wake the paused scan to reclaim the slot.
            const { undoDue } = garminPublicSummary(state);
            if (undoDue !== Infinity && (state.scan || prefs.garminCheckHours)) {
                await ext.alarms.create(GARMIN_ALARM, { when: Math.max(clock(), undoDue || 0, state.retryAt || 0) });
            }
            return;
        }
        const continuing = state.scan || (state.preparePending && !state.peakbaggerBlocked);
        // A Peakbagger cooldown ends on its own: resume then, through an open
        // Peakbagger tab, rather than waiting for the next visit.
        // Only while the cooldown is still running: once it has passed, the alarm
        // at its end has had its turn and the normal schedule or a visit resumes.
        const cooldown = (state.peakbaggerBlocked?.retryAt || 0) > clock() && Object.values(state.items).some(item => preparable(item))
            ? Math.max(clock() + 60000, state.peakbaggerBlocked!.retryAt, state.retryAt || 0) : Infinity;
        if (!continuing && !prefs.garminCheckHours && cooldown === Infinity) return;
        const scheduled = continuing ? Math.max(clock() + 60000, state.retryAt || 0)
            : prefs.garminCheckHours ? Math.max(clock() + 60000, state.lastCheck + prefs.garminCheckHours * 3600000, state.retryAt || 0) : Infinity;
        await ext.alarms.create(GARMIN_ALARM, { when: Math.min(scheduled, cooldown) });
    };
    const settingsChanged = async () => {
        const prefs = await settings.requireCurrent();
        const scope = JSON.stringify([prefs.garminHistoryStart, prefs.garminRecentDays, prefs.garminActivityTypes]);
        const state = await store.read();
        if (state.featureEnabled !== prefs.enableGarminInbox || state.scope !== scope || state.privacy !== JSON.stringify([prefs.removeGpxTimestamps, prefs.retainWaypoints])) {
            connectionAttempt?.abort(); controller?.abort(); clientEpoch = -1;
            await store.mutate(current => {
                current.epoch++;
                current.featureEnabled = prefs.enableGarminInbox;
                if (current.scope !== scope) { current.lastFull = 0; current.scan = null; }
                // Dropping waypoints can make a route with too many of them checkable.
                if (current.privacy !== JSON.stringify([prefs.removeGpxTimestamps, prefs.retainWaypoints])) {
                    for (const item of Object.values(current.items)) if (item.permanent) { delete item.permanent; item.retryAt = 0; }
                }
                current.scope = scope; current.privacy = JSON.stringify([prefs.removeGpxTimestamps, prefs.retainWaypoints]);
                for (const item of Object.values(current.items)) {
                    if (!item.analysis) continue;
                    if (!prefs.retainWaypoints) item.analysis.waypoints = [];
                    if (prefs.removeGpxTimestamps) for (const segment of item.analysis.route || []) for (const point of segment) point.time = null;
                }
            });
        }
        await reconcile();
    };
    const connect = async (key: string) => {
        connectionAttempt?.abort();
        const attempt = new AbortController(); connectionAttempt = attempt;
        const assertCurrent = () => { if (attempt.signal.aborted) throw new GarminError('cancelled'); };
        if (!(await settings.requireCurrent()).enableGarminInbox) throw new GarminError('disabled');
        if (!await permission()) throw new GarminError('permission');
        assertCurrent();
        const previous = await store.read();
        assertCurrent();
        const candidate = clientFactory({ key, signal: attempt.signal }); const account = verifiedAccount(previous.connection, await identity(candidate));
        assertCurrent();
        controller?.abort(); clientEpoch = -1; client = null;
        await mutateEpoch(previous.epoch, state => {
            assertCurrent();
            state.epoch++;
            state.credentialEpoch = (state.credentialEpoch || 0) + 1;
            state.connection = { ...state.connection, key, ...account, connectedDate: state.connection?.connectedDate || date(), enabled: true };
            state.error = null; state.retryAt = 0; state.scan = null;
        });
        await reconcile();
    };
    const disconnect = async (removeData = false) => {
        connectionAttempt?.abort();
        controller?.abort(); clientEpoch = -1; client = null;
        await store.mutate(state => {
            state.epoch++; if (state.connection) { state.connection.key = null; state.connection.enabled = false; }
            state.credentialEpoch = (state.credentialEpoch || 0) + 1;
            state.scan = null; state.error = null;
            if (removeData) { state.connection = null; state.items = {}; state.receipts = {}; state.lastCheck = 0; state.lastFull = 0; }
        });
        // The successful storage transaction establishes disconnection. Optional
        // access cleanup must not turn that into an ambiguous credential error.
        const cleanup = await Promise.allSettled([
            ext.alarms.clear(GARMIN_ALARM), ext.permissions.remove({ origins: [GARMIN_PERMISSION] }),
        ]);
        return { configured: false, accessRemoved: cleanup[1].status === 'fulfilled' && cleanup[1].value !== false };
    };
    // Removing an item may make room: clear the capacity error and resume any
    // activity that a full inbox left waiting.
    const releaseCapacity = (state: GarminState) => {
        if (state.error?.code !== 'capacity' || Object.keys(state.items).length >= 200) return;
        state.error = null;
        if (Object.values(state.items).some(item => item.phase === 'waiting')) state.preparePending = true;
    };
    // A dismissed item without a finite Undo deadline (left by an earlier repeated
    // Dismiss) counts as expired, so it cannot stay hidden in the inbox forever.
    const savedPeaks = (receipt: GarminReceipt) => Object.keys(receipt.peaks || {}).length;
    const undoExpired = (item: GarminItem) => item.phase === 'dismissed' && !((item.undoUntil as number) > clock());
    const pruneDismissed = (state: GarminState) => {
        let removed = false;
        for (const [id, item] of Object.entries(state.items)) {
            if (!undoExpired(item)) continue;
            // An item stranded by the old repeated-Dismiss bug was last acted on
            // by Undo, which deleted its dismissal receipt. Restore it rather than
            // dropping it, which would re-import and re-analyze it later.
            if (!Number.isFinite(item.undoUntil) && !state.receipts[id]?.dismissed) {
                item.revision = (item.revision || 0) + 1;
                item.phase = item.analysis ? 'ready' : 'waiting';
                if (item.phase === 'waiting') state.preparePending = true;
                delete item.undoUntil; delete item.previousPhase;
                continue;
            }
            delete state.items[id]; removed = true;
        }
        if (removed) releaseCapacity(state);
    };
    // Publish the newest 200 receipts by write time, not by object key order:
    // integer-like activity IDs would otherwise always sort small IDs first.
    // Unstamped receipts keep their order and count as oldest. A receipt whose
    // dismissal can still be undone is always included.
    const recentReceipts = (state: GarminState) => {
        const entries = Object.entries(state.receipts).map((entry, order) => ({ entry, order }))
            .sort((a, b) => (a.entry[1].at || 0) - (b.entry[1].at || 0) || a.order - b.order);
        const recent = entries.slice(-200);
        const undoable = entries.slice(0, -200).filter(({ entry: [id] }) => (state.items[id]?.undoUntil || 0) > clock());
        return [...undoable, ...recent].map(({ entry }) => entry);
    };
    const snapshot = async (includeItems = true) => {
        const [initialMeta, prefs] = await Promise.all([store.summary(), settings.requireCurrent()]);
        if (!prefs.enableGarminInbox) return { featureEnabled: false, enabled: false, configured: false, pending: 0, queued: 0, items: [], history: [] };
        let meta = initialMeta;
        if (!(meta.undoDue > clock())) {
            await store.mutate(pruneDismissed);
            await reconcile();
            meta = await store.summary();
        }
        if (includeItems && publicCache?.revision !== meta.revision) {
            const state = await store.read(); meta = garminPublicSummary(state);
            publicCache = { revision: meta.revision, items: Object.values(state.items).filter(item => item.phase !== 'dismissed').map(item => ({
                id: item.id, phase: item.phase, saved: item.saved || [], error: item.error, handoff: !!item.handoff,
                summary: { type: item.summary?.type || 'activity', date: item.summary?.date || '',
                    name: item.summary?.name || '', localStart: item.summary?.localStart || '' },
                analysis: item.analysis ? { matches: item.analysis.matches.map(match => ({ id: match.id, name: match.name,
                    classification: match.classification, confidence: match.confidence, evidence: match.evidence })),
                hasTimestamps: item.analysis.route?.some(segment => segment.some(point => point.time !== null)) } : null,
            })), history: recentReceipts(state).map(([id, receipt]) => ({ id, complete: !!receipt.complete,
                dismissed: !!receipt.dismissed, date: receipt.date || '', undoUntil: state.items[id]?.undoUntil || 0 })) };
        }
        return { ...meta, featureEnabled: true, connectedDate: meta.connectedDate || date(), checking: !!running,
            nextCheck: prefs.garminCheckHours ? Math.max(meta.retryAt || 0, meta.lastCheck + prefs.garminCheckHours * 3600000) : null,
            manual: prefs.garminCheckHours === 0, ...(includeItems ? { items: publicCache!.items, history: publicCache!.history.map(item => ({ ...item, undoAvailable: item.undoUntil > clock() })) } : {}) };
    };
    const runCheck = async (full: boolean, continuation = false, { prepareOnly = false, resume = false, tabId = null, manual = false }: CheckOptions = {}) => {
        controller = new AbortController(); clientEpoch = -1;
        let state = await store.read();
        if (Object.values(state.items).some(undoExpired)) {
            await store.mutate(pruneDismissed); state = await store.read();
        }
        const connection = state.connection;
        const prefs = await settings.requireCurrent();
        if (!prefs.enableGarminInbox || !connection?.key) return;
        if (!await permission()) throw new GarminError('permission');
        if (state.error?.code === 'key-rejected') throw new GarminError('key-rejected');
        if (state.retryAt > clock()) throw new GarminError('rate', state.retryAt);
        const epoch = state.epoch, service = api(state);
        const account = verifiedAccount(connection, await identity(service));
        if (!connection.owner && account.owner) {
            connection.owner = account.owner;
            await mutateEpoch(epoch, current => { current.connection!.owner = account.owner; });
        }
        // Garmin answered, so an earlier outage no longer applies. Discovery
        // clears it after listing; a visit that only prepares must too, or the
        // stale error keeps hiding the peak-check status.
        const transient = ['offline', 'response', 'rate'];
        if (prepareOnly && transient.includes(state.error?.code as string)) {
            await mutateEpoch(epoch, current => { if (transient.includes(current.error?.code as string)) current.error = null; });
        }
        const fullScan = full || !!state.scan?.full || clock() - state.lastFull >= 7 * DAY;
        const scope = JSON.stringify([prefs.garminHistoryStart, prefs.garminRecentDays, prefs.garminActivityTypes]);
        const range = state.scan?.scope === scope && (!full || state.scan.full) ? { from: state.scan.from, to: state.scan.to }
            : importRange(prefs, connection.connectedDate, state.lastCheck, fullScan, date());
        const signature = JSON.stringify({ ...range, types: prefs.garminActivityTypes });
        let scan: GarminScan = state.scan?.signature === signature ? state.scan : { ...range, scope, signature, offset: 0, full: fullScan, head: null };
        const skipDiscovery = prepareOnly || continuation && (state.error?.code === 'capacity' || (!state.scan && (!prefs.garminCheckHours || clock() - state.lastCheck < prefs.garminCheckHours * 3600000)));
        for (let page = 0; page < (skipDiscovery ? 0 : 3); page++) {
            const rows = await service.list({ ...range, start: scan.offset });
            const fingerprint = rows.map(row => row.id).join(',');
            if (scan.offset === 0) scan.head = fingerprint;
            const paused = await mutateEpoch(epoch, current => {
                let remaining = 200 - Object.keys(current.items).length;
                let overflow = false;
                for (const row of rows) {
                    if (row.owner && row.owner !== connection.owner) throw new GarminError('identity');
                    if (row.date < range.from! || row.date > range.to || (prefs.garminActivityTypes === 'walking' && !MOUNTAIN_ACTIVITY_TYPES.includes(row.type))) continue;
                    // A listed item takes Garmin's current title, which also names
                    // items imported before titles were kept.
                    const existing = current.items[row.id];
                    if (existing && row.name && existing.summary?.name !== row.name) existing.summary = { ...existing.summary, name: row.name };
                    if (existing || current.receipts[row.id]) continue;
                    // Commit what fits, but still validate ownership across the whole page.
                    if (remaining <= 0) { overflow = true; continue; }
                    remaining--;
                    current.items[row.id] = { id: row.id, owner: connection.owner, cid: connection.cid, summary: row, phase: 'waiting', createdAt: clock(), saved: [] };
                }
                // Listing frees no storage; only a removal clears the byte limit.
                if (!current.error?.storage) current.error = overflow
                    ? { code: 'capacity', message: new GarminError('capacity').message } : null;
                if (overflow) current.scan = scan;
                return overflow;
            });
            if (paused) break;
            if (rows.length < 50) {
                // Offset pages can move during upload. Verify the leading page
                // again before claiming complete coverage; IDs deduplicate overlap.
                const head = (await service.list({ ...range, start: 0 })).map(row => row.id).join(',');
                const complete = head === scan.head;
                await mutateEpoch(epoch, current => {
                    current.scan = complete ? null : { ...scan, offset: 0, head: null };
                    if (complete) { current.lastCheck = clock(); if (fullScan) current.lastFull = clock(); }
                });
                break;
            }
            scan = { ...scan, offset: scan.offset + 45 };
            await mutateEpoch(epoch, current => { current.scan = scan; });
        }
        const queuedState = await store.read();
        // A block that needs the user (sign-in, human check) waits for a visit or
        // Check now; a cooldown also lifts on its own once it has passed.
        const blocked = queuedState.peakbaggerBlocked;
        if (blocked && (blocked.retryAt > clock() || (!resume && !blocked.retryAt))) return;
        if (queuedState.error?.code === 'capacity' && queuedState.error.storage) {
            await mutateEpoch(epoch, next => { next.preparePending = false; }); return;
        }
        const items = Object.values(queuedState.items).filter(item => preparable(item, manual)).slice(0, 3);
        if (!items.length) { await mutateEpoch(epoch, next => { next.preparePending = false; }); return; }
        const pausePeaks = async (error: unknown) => {
            if (controller!.signal.aborted) throw error;
            await mutateEpoch(epoch, next => {
                next.peakbaggerBlocked = { code: PEAKBAGGER_BLOCKS.includes(failureCode(error) as string) ? failureCode(error) as string : 'peakbagger',
                    retryAt: Number.isFinite((error as GarminError).retryAt) ? (error as GarminError).retryAt : 0 };
                next.preparePending = false;
            });
        };
        for (const item of items) {
            controller.signal.throwIfAborted();
            let context: BindingContext;
            try {
                context = await binding(connection.cid, { tabId, signal: controller.signal });
                await mutateEpoch(epoch, next => {
                    // A connected key can discover activities before Peakbagger
                    // is open. Bind the queue before downloading its first route.
                    if (!next.connection!.cid) {
                        next.connection!.cid = context.cid;
                        for (const queued of Object.values(next.items)) if (!queued.cid) queued.cid = context.cid;
                    }
                    next.peakbaggerBlocked = null;
                });
                connection.cid ||= context.cid;
                item.cid ||= connection.cid;
            } catch (error) { await pausePeaks(error); return; }
            let stage = 'download';
            try {
                const bytes = await service.recording(item.id, connection.owner);
                stage = 'decode';
                const route = await decode(bytes, { signal: controller.signal, retainWaypoints: prefs.retainWaypoints });
                stage = 'prepare';
                const result = await prepare(item, route, context, controller.signal);
                let storageFull = false;
                await mutateEpoch(epoch, current => {
                    if (!current.items[item.id] || current.items[item.id].handoff
                        || current.items[item.id].phase === 'dismissed'
                        || (current.items[item.id].revision || 0) !== (item.revision || 0)) return;
                    const next = { ...current.items[item.id], ...result, phase: result.phase || 'ready', error: null, timeouts: 0 };
                    const size = new TextEncoder().encode(JSON.stringify({ ...current.items, [item.id]: next })).length;
                    if (size > 20 * 1024 * 1024) {
                        // Record the stop in this write: a thrown error would leave
                        // preparation pending and retry this activity every minute.
                        storageFull = true;
                        current.error = { code: 'capacity', message: new GarminError('capacity').message, storage: true };
                        current.preparePending = false;
                        return;
                    }
                    current.items[item.id] = next;
                });
                if (storageFull) return;
            } catch (error) {
                if (controller.signal.aborted || ['key-rejected', 'rate', 'identity', 'capacity'].includes(failureCode(error) as string)) throw error;
                if (stage === 'prepare' && (['cloudflare', 'rate-limit', 'network', 'server'].includes(failureCode(error) as string) || failureCode(error)?.startsWith('peakbagger-'))) {
                    await pausePeaks(error); return;
                }
                // Say what will help: a route Peakbagger can never check is not
                // retried, and a timeout is retried soon and by Check now.
                const code = failureCode(error);
                const policy = captureErrorPolicy(code);
                const timeout = stage === 'prepare' && code === 'capture-timeout';
                const timeouts = timeout ? (item.timeouts || 0) + 1 : 0;
                const exhausted = timeouts > TIMEOUT_RETRY_MS.length;
                const permanent = exhausted || (stage === 'prepare' && !timeout && typeof code === 'string' && code !== 'capture-failed' && policy.retry === 'never');
                await mutateEpoch(epoch, current => {
                    if (current.items[item.id] && !current.items[item.id].handoff
                        && current.items[item.id].phase !== 'dismissed'
                        && (current.items[item.id].revision || 0) === (item.revision || 0)) Object.assign(current.items[item.id], {
                        phase: stage === 'decode' ? 'unsupported' : 'error',
                        error: stage === 'decode' ? 'This recording is damaged or unsupported. Open Garmin and use its GPX export.'
                            : exhausted ? 'Summit lookup keeps taking too long. Select Refresh from Garmin to try again.'
                                : permanent ? `${policy.title}. This activity can’t be checked for peaks.`
                                    : timeout ? 'Summit lookup took too long. Select Check now to try again.'
                                        : stage === 'prepare' ? 'Could not finish finding peaks. Select Check now to try again.'
                                            : 'This recording could not be downloaded. Check Garmin and try again.',
                        retryAt: clock() + (timeout && !exhausted ? TIMEOUT_RETRY_MS[timeouts - 1] : 3600000), permanent, timeouts });
                });
            }
        }
        await mutateEpoch(epoch, current => { current.preparePending = Object.values(current.items).some(item => item.phase === 'waiting'); });
    };
    const check = (full = false, continuation = false, options: CheckOptions = {}): Promise<void> => {
        if (running) {
            if (full) return queuedFull ||= running.then(() => { queuedFull = null; return check(true, false, options); });
            // The latest caller's options win: a later visit names the tab in view,
            // and Check now must not be downgraded to a background resume.
            if (options.resume) {
                const earlier = queuedResume ? queuedResumeOptions : null;
                queuedResumeOptions = { ...options, manual: !!options.manual || !!earlier?.manual,
                    prepareOnly: !!options.prepareOnly && (!earlier || !!earlier.prepareOnly) };
                return queuedResume ||= running.then(() => { queuedResume = null; return check(false, continuation, queuedResumeOptions); });
            }
            return running;
        }
        running = runCheck(full, continuation, options).catch(async error => {
            if (controller?.signal.aborted) return;
            const failure = error instanceof GarminError ? error : new GarminError('offline');
            await store.mutate(state => { state.error = { code: failure.code, message: failure.message }; state.retryAt = failure.retryAt || 0; });
        }).finally(async () => { running = null; await reconcile(); });
        return running;
    };
    // Visits only prepare durable items; they never widen or rescan Garmin history.
    // A visit that arrives while one is running (a reload after signing in, say)
    // runs once more afterwards instead of merging into the earlier attempt.
    let revisit: { tabId: number | null } | null = null;
    const visitOnce = async (tabId: number | null) => {
        let previous = Infinity;
        for (;;) {
            if (!(await settings.requireCurrent()).enableGarminInbox) return;
            const state = await store.read();
            const count = Object.values(state.items).filter(item => preparable(item)).length;
            if (!state.connection?.key || !count || count >= previous
                || (state.peakbaggerBlocked?.retryAt ?? 0) > clock() || state.error?.code === 'key-rejected') return;
            previous = count;
            await check(false, false, { prepareOnly: true, resume: true, tabId });
            if ((await store.read()).peakbaggerBlocked) return;
        }
    };
    const peakbaggerVisited = (tabId?: number | null) => {
        if (visiting) { revisit = { tabId: tabId ?? null }; return visiting; }
        visiting = (async () => {
            await running;
            let next: { tabId: number | null } | null = { tabId: tabId ?? null };
            while (next) { revisit = null; await visitOnce(next.tabId); next = revisit; }
        })().finally(() => { visiting = null; revisit = null; });
        return visiting;
    };
    const openInbox = (): Promise<{ ok: boolean; tabId?: number }> => {
        if (opening) return opening;
        opening = (async () => {
            const url = ext.runtime.getURL('options/inbox.html');
            const tabs = await ext.tabs.query({});
            const tab = tabs.find(candidate => { try { const actual = new URL(candidate.url as string), expected = new URL(url); return actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname; } catch { return false; } });
            const opened = tab ? await ext.tabs.update(tab.id, { active: true }) : await ext.tabs.create({ url, active: true });
            if (tab && Number.isInteger(tab.windowId)) await ext.windows.update(tab.windowId, { focused: true });
            return { ok: true, tabId: opened!.id };
        })().finally(() => { opening = null; });
        return opening;
    };
    const handlers: Record<string, (message: GarminMessage, sender: chrome.runtime.MessageSender) => unknown> = {
        GARMIN_STATUS: async () => ({ ok: true, ...await snapshot() }),
        GARMIN_SUMMARY: async () => ({ ok: true, ...await snapshot(false) }),
        // Credential management remains available with imports disabled. Never
        // expose the key, account or activity metadata through this route.
        GARMIN_CONNECTION_STATUS: async () => ({ ok: true, configured: !!(await store.summary()).configured }),
        GARMIN_INBOX_OPEN: openInbox,
        GARMIN_CONNECT: async message => { await connect(message.key); return { ok: true, ...await snapshot() }; },
        GARMIN_DISCONNECT: async message => ({ ok: true, ...await disconnect(message.deleteData === true) }),
        GARMIN_ACCESS: async () => {
            const current = await store.read(); if (!current.connection?.key) throw new GarminError('key-rejected');
            if (!await permission()) throw new GarminError('permission');
            await mutateEpoch(current.epoch, state => { if (state.error?.code === 'permission') state.error = null; });
            await reconcile(); return { ok: true, ...await snapshot() };
        },
        GARMIN_CHECK: async message => { void check(message.full === true, false, { resume: true, manual: true }); return { ok: true }; },
        GARMIN_DISMISS: async message => {
            await store.mutate(state => { const item = state.items[message.id]; if (!item || item.phase === 'dismissed') return;
                if (item.handoff) throw new GarminError('handoff');
                item.revision = (item.revision || 0) + 1;
                item.previousPhase = item.phase; item.phase = 'dismissed'; item.undoUntil = clock() + 60000;
                state.receipts[message.id] = { owner: item.owner, cid: item.cid, dismissed: true, date: item.summary?.date || '', at: clock() }; });
            await reconcile(); return { ok: true };
        },
        GARMIN_UNDO: async message => {
            await store.mutate(state => { const item = state.items[message.id];
                if (!item || item.phase !== 'dismissed' || item.undoUntil! <= clock()) throw new GarminError('handoff');
                item.revision = (item.revision || 0) + 1;
                item.phase = item.previousPhase || 'waiting';
                if (item.phase === 'waiting') state.preparePending = true;
                delete item.undoUntil; delete item.previousPhase; delete state.receipts[message.id]; });
            await reconcile();
            return { ok: true };
        },
        GARMIN_DONE: async message => {
            await store.mutate(state => { const item = state.items[message.id]; if (!item) return;
                state.receipts[message.id] = { ...state.receipts[message.id], owner: item.owner, cid: item.cid, complete: true, date: item.summary?.date || '', at: clock() };
                delete state.items[message.id];
                releaseCapacity(state);
            });
            await reconcile(); return { ok: true };
        },
        GARMIN_RETRY: async message => {
            await store.mutate(state => { const item = state.items[message.id];
                if (item?.handoff) throw new GarminError('handoff');
                if (item && item.phase !== 'dismissed') { item.revision = (item.revision || 0) + 1; item.phase = 'waiting'; item.retryAt = 0; delete item.permanent; delete item.timeouts; } });
            void check(false, false, { resume: true }); return { ok: true };
        },
        GARMIN_OPEN_DRAFTS: (message, sender) => openDrafts(message, sender),
    };
    return { store, connect, disconnect, check, reconcile, snapshot, settingsChanged, peakbaggerVisited,
        async accessChanged() {
            if (await permission()) return reconcile();
            connectionAttempt?.abort(); controller?.abort(); client = null; clientEpoch = -1;
            await store.mutate(state => { state.epoch++; state.error = { code: 'permission', message: new GarminError('permission').message }; });
            await reconcile();
        },
        async readSnapshot() { const state = await store.read(); return { epoch: state.credentialEpoch || 0, connection: state.connection }; },
        async verifyImportedKey(key: string | null, previous: { connection: GarminConnection | null }) {
            if (key === null) return previous.connection ? { ...previous.connection, key: null, enabled: false } : null;
            if (!await permission()) throw new GarminError('permission');
            const account = verifiedAccount(previous.connection, await identity(clientFactory({ key })));
            return { ...previous.connection, key, ...account, connectedDate: previous.connection?.connectedDate || date(), enabled: true };
        },
        async replaceIfSnapshot(expected: { epoch: number; connection: GarminConnection | null }, replacement: GarminConnection | null) {
            let result: { replaced: boolean } = { replaced: false };
            await store.mutate(state => {
                if ((state.credentialEpoch || 0) !== expected.epoch || JSON.stringify(state.connection) !== JSON.stringify(expected.connection)) {
                    result = { replaced: false }; return;
                }
                state.epoch++; state.credentialEpoch = expected.epoch + 1; state.connection = replacement;
                state.scan = null; state.error = null; state.retryAt = 0; result = { replaced: true };
            });
            if (result.replaced) { controller?.abort(); clientEpoch = -1; client = null; await reconcile(); }
            return result;
        },
        // Why a toolbar capture of this activity should not simply start: it is
        // still waiting in the inbox, or import history says it was finished.
        // Only the second can be overridden, by a deliberate recapture.
        async captureBlocked(activityId: string, currentJobId?: string): Promise<'inbox' | 'history' | null> {
            const enforce = (await settings.requireCurrent()).enableGarminInbox;
            const state = await store.read();
            if (enforce && state.items[activityId]) return 'inbox';
            const receipt = state.receipts[activityId];
            // Receipts written by the inbox have no job, so an absent current
            // job must not count as the receipt's own.
            if (!receipt || (receipt.jobId && receipt.jobId === currentJobId)) return null;
            if (enforce) return receipt.fromToolbar && !savedPeaks(receipt) ? null : 'history';
            // With the inbox off, only a fully saved capture asks up front. A
            // partly saved one can offer its other peaks; opening drafts asks
            // when every selected peak turns out to be saved.
            return receipt.fromToolbar && receipt.complete ? 'history' : null;
        },
        // A new toolbar job takes over a toolbar receipt that recorded no saved
        // peak (an abandoned, expired or rolled-back capture). With the inbox
        // off it also takes over one that did, for the same climber, keeping
        // those saves. Earlier job ids are kept so a surviving draft tab of an
        // earlier capture can still record its Save. A recapture takes over any
        // receipt: the user said its ascents are missing, so none are withheld.
        // Returns the recorded peak ids that must not be offered again.
        async reserveCapture(job: CaptureJob): Promise<number[]> {
            const enforce = (await settings.requireCurrent()).enableGarminInbox;
            return store.mutate(state => {
                const receipt = state.receipts[job.activityId];
                const saved = () => job.recapture ? [] : Object.keys(receipt?.peaks || {}).map(Number);
                if (receipt?.jobId === job.id) return saved();
                const adoptable = job.recapture || (!!receipt?.fromToolbar && (!savedPeaks(receipt)
                    || (!enforce && String(receipt.cid) === String(job.cid))));
                if (state.items[job.activityId] || (receipt && !adoptable)) {
                    if (enforce) throw new GarminError('duplicate');
                    return [];
                }
                if (receipt) {
                    receipt.previousJobIds = [...(receipt.previousJobIds || []), receipt.jobId as string].filter(Boolean).slice(-8);
                    receipt.jobId = job.id; receipt.cid = job.cid; receipt.at = clock();
                    receipt.peaks ||= {}; // Dismissed or marked done without a verified Save.
                    return saved();
                }
                state.receipts[job.activityId] = { fromToolbar: true, jobId: job.id, cid: job.cid, peaks: {}, at: clock() };
                return [];
            });
        },
        async captureSaved(job: CaptureJob, peakId: string, aid: string) {
            await store.mutate(state => {
                const receipt = state.receipts[job.activityId];
                if (!receipt || (receipt.jobId !== job.id && !receipt.previousJobIds?.includes(job.id))
                    || String(receipt.cid) !== String(job.cid)) return;
                receipt.peaks![peakId] = aid;
                delete receipt.dismissed;
                receipt.complete = job.selectedIds.every(id => receipt.peaks![String(id)]);
            });
        },
        async handle(message: GarminMessage | null | undefined, sender: chrome.runtime.MessageSender) {
            if (!message || !Object.hasOwn(handlers, message.type)) return null;
            const navigation = ['GARMIN_SUMMARY', 'GARMIN_INBOX_OPEN'].includes(message.type);
            if (!trusted(sender) && !(navigation && popup(sender))) return { ok: false, error: { message: 'Open Garmin Settings or the activity inbox to continue.' } };
            try {
                if (!['GARMIN_STATUS', 'GARMIN_SUMMARY', 'GARMIN_CONNECTION_STATUS', 'GARMIN_CONNECT', 'GARMIN_DISCONNECT'].includes(message.type)
                    && !(await settings.requireCurrent()).enableGarminInbox) throw new GarminError('disabled');
                return await handlers[message.type](message, sender);
            }
            catch (error) { return { ok: false, error: error instanceof GarminError
                ? { code: error.code, message: error.message }
                : PublicErrors.expose(error, { code: 'garmin-failed', message: 'Garmin could not finish this action. Your existing drafts are safe.' } as unknown as Parameters<typeof PublicErrors.expose>[1]) }; }
        },
        async saved(activityId: string, peakId: string, aid: string, jobId?: string, cid?: string) {
            if (!positiveId(activityId) || !positiveId(peakId) || !positiveId(aid)) return;
            await store.mutate(state => { const item = state.items[activityId]; if (!item) return;
                if (jobId && (item.handoff?.jobId !== jobId || String(item.cid) !== cid)) return;
                item.saved = [...new Set([...item.saved, peakId])];
                const receipt = state.receipts[activityId] ||= { owner: item.owner, cid: item.cid, peaks: {}, date: item.summary?.date || '' };
                receipt.peaks![peakId] = aid; receipt.at = clock();
                if (item.analysis?.matches.every(match => item.saved.includes(String(match.id)))) {
                    delete state.items[activityId]; receipt.complete = true; releaseCapacity(state);
                }
            });
            await reconcile();
        },
    };
}
