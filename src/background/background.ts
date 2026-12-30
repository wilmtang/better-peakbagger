// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Garmin/Strava capture coordinator. Long-lived state contains only the reduced
// privacy upload and derived ascent values, and lives in storage.session.

// The worker ships as one bundle; capture-core and settings (and their own
// transitive deps: gpx-metrics, settings-schema) resolve through these imports.
import '../reports/report-protection-firefox.ts';
import { createInstagramFrames } from './instagram-frames.ts';
import { createInstagramDisplayRegistration } from '../reports/instagram-display-registration.ts';
import { captureCore as Core, type PeakCandidate, type RawWaypoint } from '../capture/capture-core.ts';
import { createCaptureDiagnostics } from '../capture/capture-diagnostics.ts';
import { capturePhases as CapturePhases } from '../capture/capture-phases.ts';
import { captureErrorMessage } from '../capture/capture-error-policy.ts';
import { sameCapturePreferences, timestampsTurnedOnSince, TIMESTAMPS_TURNED_ON_MESSAGE } from '../capture/capture-reuse.ts';
import { captureResourceLimits as CaptureLimits } from '../capture/capture-resource-limits.ts';
import { providerFromUrl, providerActivityUrl } from '../capture/provider-url.ts';
import {
    PROVIDER_CAPTURE_OPERATION_TIMEOUT_MS,
    PROVIDER_EXPORT_TIMEOUT_MS,
    PROVIDER_PAGE_OPERATION_TIMEOUT_MS,
} from '../capture/provider-timing.ts';
import { readInstallation } from './installation.ts';
import { createFavoritesStore, favoritesStore as FavoritesStore } from './favorites-store.ts';
import { createBuddyStore } from './buddy-store.ts';
import { BUDDY_MESSAGE } from '../favorites/buddy-state.ts';
import { BUDDY_CACHE_MESSAGE } from '../favorites/buddy-cache.ts';
import { createBuddyCacheStore } from './buddy-cache-store.ts';
import { createIgnoredStore } from './ignored-store.ts';
import * as Ignored from '../favorites/ignored-climbers.ts';
import { createGithubRoutes } from './github-routes.ts';
import { createCaltopoRoutes } from './caltopo-routes.ts';
import { createAlltrailsRoutes } from './alltrails-routes.ts';
import { createGaiaRoutes } from './gaia-routes.ts';
import { createOnxRoutes } from './onx-routes.ts';
import { createPhotoRoutes } from './photo-routes.ts';
import { imgbbAuth as ImgbbAuth } from '../photos/imgbb-auth.ts';
import { createOpenMeteoRoutes } from './open-meteo-routes.ts';
import { createPeakbaggerRequestScheduler } from './peakbagger-request-scheduler.ts';
import { reportDraftRoutes as ReportDraftRoutes } from './report-draft-routes.ts';
import { createSettingsFileRoutes } from './settings-file-routes.ts';
import { createOptionsTabRoutes } from './options-tab-routes.ts';
import { createPackagedPageMatcher } from './sender-policy.ts';
import { createPeakMapTabOpener } from './peak-map-tab.ts';
import { createPeakMapMarkerRoutes } from './peak-map-marker-routes.ts';
import { LIVE_PEAKS_REQUEST, LIVE_PEAKS_CANCEL } from '../maps/standalone/peak-map-markers.ts';
import { PEAK_MAP_PAGE } from '../maps/standalone/peak-map-path.ts';
import { terrainActivation as TerrainActivation } from './terrain-activation.ts';
import { createMapLayerHandoff } from './map-layer-handoff.ts';
import { createBCLandRoutes } from './bc-land-routes.ts';
import { createStravaHeatmapRoutes } from './strava-heatmap-routes.ts';
import { experimentalFeatureEnabled } from '../settings/experimental-features.ts';
import { createCustomOverlayStore } from './custom-overlay-store.ts';
import { createCustomPrivateStore } from './custom-private-store.ts';
import { createCustomLayerRelay } from './custom-layer-relay.ts';
import { trustedActions as TrustedActions } from './trusted-actions.ts';
import { createTerrainPrefetch } from './terrain-prefetch.ts';
import { publicErrors as PublicErrors } from './public-errors.ts';
import { settings as Settings } from '../settings/settings.ts';
import { settingsSchema } from '../settings/settings-schema.ts';
import { peakbaggerAccount as PeakbaggerAccount } from '../peakbagger/peakbagger-account.ts';
import { peakbaggerError as PeakbaggerError, type PeakbaggerErrorCode, type PeakbaggerFailure } from '../peakbagger/peakbagger-error.ts';
import {
    PEAKBAGGER_ORIGIN,
    PEAKBAGGER_HOSTS,
    isPeakbaggerSenderUrl,
    isPeakbaggerContentSender,
    isPeakbaggerUrl,
} from '../peakbagger/peakbagger-origin.ts';
import { fetchPeakbaggerResource } from '../peakbagger/peakbagger-request.ts';
import { classifyResponse as classifyPeakbaggerResponse, type PeakbaggerResourceKind } from '../peakbagger/peakbagger-response.ts';
import { requestDeadline as Deadline } from '../net/request-deadline.ts';
import { createGarminImports, GARMIN_ALARM } from '../garmin/garmin-imports.ts';
import { GarminError } from '../garmin/garmin-api.ts';

// ---- Session record shapes --------------------------------------------------
// Everything below is JSON this worker wrote to storage.session or received in
// a runtime message. The fields are the ones the worker reads; storage and
// messages are untrusted until each route validates them, so optional fields
// stay optional.
type Ext = typeof chrome;
type Sender = chrome.runtime.MessageSender;
type Tab = chrome.tabs.Tab;
interface JobError { code: string; message: string; retryAt?: number; recoveryTabId?: number; [field: string]: unknown }
interface DraftFields {
    date: string; time?: string; suffix?: string; upDistanceM?: number | null;
    tripInfo?: { id?: string; sequence?: number; name?: string; [field: string]: unknown };
}
interface CaptureMatch {
    id: number; name: string; classification: string; confidence: number; selected?: boolean;
    location?: unknown; draftFields: DraftFields; closestApproachM?: number;
    [field: string]: unknown;
}
interface CapturePreferences {
    retainWaypoints: boolean; removeGpxTimestamps: boolean; fillAscentDetails: boolean;
    fillTripInfo: boolean; fillWildernessNights: boolean; fillExternalUrl: boolean;
}
interface ApplyLease { documentKey?: string; expiresAt: number; token?: string; [field: string]: unknown }
interface CaptureJob {
    id: string; phase: string; provider?: string; activityId?: string | null; cid?: string | null; tabId?: number;
    sourceTabId?: number; windowId?: number; expiresAt: number; updatedAt?: number; epoch?: number;
    capturePreferences?: CapturePreferences; includeTimestampsOnce?: boolean;
    matches: CaptureMatch[]; selectedIds: number[]; boundFallback?: CaptureMatch | null;
    payloadKey?: string; uploadGpx?: string; openingId?: string; savedTripId?: string | null; savedPeakIds?: (number | string)[];
    nightsOut?: number | null; dayStats?: unknown[]; tripName?: string; trackSummary?: Record<string, unknown> | null;
    error?: JobError | null; failedStage?: string; retryAt?: number; progress?: { completed: number; total: number } | null;
    // The user chose to capture an activity its import history says is finished.
    recapture?: boolean;
    inboxActivityId?: string; applyLease?: ApplyLease | null; saveRecoveryRequired?: boolean; sourceClosed?: boolean;
    selectionGeneration?: number; pageSessionId?: string; previewStarted?: boolean; groupWarning?: unknown;
    complete?: boolean; jobId?: string; pid?: number | string; items?: unknown; boundPid?: number | null;
    message?: string; createdAt?: number; openedDraftTabIds?: number[];
    [field: string]: unknown;
}
interface DraftRecord {
    jobId: string; pid: number | string; cid: number | string; tabId: number; sourceTabId: number;
    expiresAt: number; complete?: boolean; saved?: boolean; waitForSave?: boolean; previewStarted?: boolean;
    applyLease?: ApplyLease | null; openingId?: string; previewOrder?: number; focusOnReady?: boolean;
    suffix?: string; tripInfo?: DraftFields['tripInfo'] | null; classification?: string; confidence?: number;
    dayStatsPending?: boolean; preserveExistingFields?: boolean; wildernessNightsOut?: number | null; previewError?: string | null;
    [field: string]: unknown;
}
interface PayloadRecord { jobId: string; gpx: string; gpxWithoutTimestamps?: string }
interface HelperLease { tabId: number; generation: string; expectedUrl: string; createdAt: number; expiresAt: number; adopted: boolean }
// A runtime message as received. Each route reads and validates its own fields.
interface WorkerMessage {
    type: string; tabId?: number; jobId?: string; pid?: number | string; cid?: number | string; aid?: string; id?: string;
    selectedIds?: unknown; primaryId?: unknown; force?: boolean; includeTimestampsOnce?: boolean;
    applyLeaseToken?: string; documentToken?: string; previewResult?: { state?: string; message?: string };
    pageSessionId?: string; selectionGeneration?: number; selectionNonce?: string; reason?: string;
    segments?: unknown; waypoints?: unknown; trackName?: unknown; utcOffsetMinutes?: unknown;
    tripId?: string; gpxVerified?: boolean; recapture?: boolean; retryPreview?: boolean; disposition?: string; mutation?: unknown; patch?: unknown;
    replace?: boolean; onlyIfUnset?: boolean; favoritesOnly?: boolean;
    [field: string]: unknown;
}
type JobMap = Record<string, CaptureJob>;
// Errors raised and passed between the worker's stages carry these fields.
type WorkerError = Error & { code?: string; retryAt?: number; recoveryTabId?: number; resource?: string; source?: string; cause?: unknown };
// The shared Peakbagger fetch helper's reply, as this worker reads it.
interface PeakbaggerReply { kind: string; text?: string; error?: WorkerError | PeakbaggerFailure; url?: string; requestedUrl?: string; status?: number; [field: string]: unknown }
interface BrowserOperation<Result> {
    operation: () => Result | Promise<Result>; signal?: AbortSignal | null; timeoutMs?: number;
    onCancel?: (() => unknown) | null; onLateResult?: ((value: Result) => unknown) | null;
}
// Page-realm globals the worker's injected functions call. Those functions are
// serialized and run in the page, so these casts never reach the worker.
type PageGlobals = typeof globalThis & {
    BPBPeakbaggerPage?: {
        version?: number;
        accountEvidence(): unknown;
        request(request: unknown): unknown;
        cancel?(id: string): boolean;
        [member: string]: unknown;
    };
    BPBProviderPage?: {
        cancelCapture?(generation: string): unknown;
        waitForOwnership(expected: unknown, generation: string): Promise<unknown>;
        capture(options: unknown, generation: string, timeoutMs: number, activity: unknown, diagnostics: boolean): Promise<unknown>;
    };
};
// A provider page's ownership or capture reply, before the worker checks it.
interface ProviderResult {
    ok?: boolean; code?: string; message?: string; provider?: string; activityId?: string; retryAt?: number;
    segments?: unknown[]; waypoints?: unknown[]; metadata?: Record<string, unknown>; diagnostics?: unknown;
    [field: string]: unknown;
}
interface CorridorBox { miny: number; maxy: number; minx: number; maxx: number }
type ProgressReport = (progress: { completed: number; total: number }) => unknown;
type Diagnostics = ReturnType<typeof createCaptureDiagnostics>;
type Deadline = ReturnType<typeof Deadline.createRequestDeadline>;
interface AnalyzeOptions {
    segments: unknown; waypoints?: unknown; metadata?: Record<string, unknown>; capturePreferences: CapturePreferences;
    boundPid?: number | string | null; onPhase?: (phase: string, progress?: { completed: number; total: number }) => unknown;
    onProgress?: ProgressReport; diagnostics?: Diagnostics; signal?: AbortSignal | null; peakbaggerRequest?: PeakbaggerRequest;
}
// A worker route handler; each validates its own message and sender.
type RouteHandler = (message: WorkerMessage, sender: Sender) => unknown;
type RecentHelperEvent = { at: number; value: unknown };
type PeakbaggerRequest = (url: string, options?: { kind?: string; signal?: AbortSignal; [option: string]: unknown }) => Promise<PeakbaggerReply>;
type DraftMap = Record<string, DraftRecord>;

(() => {
    'use strict';

    const ext = ((globalThis as { browser?: Ext }).browser || globalThis.chrome) as Ext | undefined;
    if (!ext) return;

    const JOBS_KEY = 'bpbCaptureJobs';
    const PAYLOAD_KEY_PREFIX = 'bpbCapturePayload:';
    const DRAFTS_KEY = 'bpbDraftTabs';
    const JOB_TTL_MS = 30 * 60 * 1000;
    const DRAFT_APPLY_LEASE_MS = 30 * 1000;
    const DRAFT_TAB_READY_TIMEOUT_MS = 10_000;
    // Save-time GitHub backup snapshots, keyed by climber+peak+date+source tab,
    // expiring on the same 30-minute horizon as a prepared draft.
    const SNAPSHOTS_KEY = 'bpbGithubSnapshots';
    const CLEANUP_ALARM = 'bpb-capture-cleanup';
    const PEAKBAGGER_HELPER_LEASES_KEY = 'bpbPeakbaggerHelperLeases';
    const PEAKBAGGER_COOLDOWN_KEY = 'bpbPeakbaggerCooldown';
    const PEAKBAGGER_FALLBACK_COOLDOWN_MS = 5 * 60_000;
    let peakbaggerCooldownUntil = 0;
    const PEAKBAGGER_HELPER_URL = `${PEAKBAGGER_ORIGIN}/Default.aspx`;
    const PEAKBAGGER_OPERATION_TIMEOUT_MS = 20_000;
    const PEAKBAGGER_CLEANUP_TIMEOUT_MS = 2_000;
    const PROVIDER_CLEANUP_TIMEOUT_MS = 2_000;
    const PEAKBAGGER_PAGE_VERSION = 4;
    const UNEXPECTED_CAPTURE_ERROR = Object.freeze({
        code: 'capture-failed',
        message: captureErrorMessage('capture-failed'),
    });
    const UNEXPECTED_PROCESS_ERROR = Object.freeze({
        code: 'process-failed',
        message: 'The GPX could not be processed. Reload the ascent form and try again.',
    });
    const processes = new Map<number, { generation: string; promise: Promise<unknown>; controller: AbortController | null }>();
    const captureAdmissions = new Map<number, Promise<unknown>>();
    const captureCancellationEpochs = new Map<number, number>();
    const localAnalysisOwners = new Map<number, { generation: string; controller: AbortController | null }>();
    const providerCancellationRequests = new Set<string>();
    const lifecycleQueues = new Map<number, Promise<unknown>>();
    const lifecycleEpochs = new Map<number, number>();
    // Events can arrive in the narrow interval after tabs.create() returns but
    // before its durable lease write finishes. Remember them synchronously so
    // that adoption cannot be lost behind storage latency.
    const recentHelperActivations = new Map<number, RecentHelperEvent>();
    const recentHelperNavigations = new Map<number, RecentHelperEvent>();
    const mutationQueues = new Map<string, Promise<unknown>>();
    const CAPTURE_MUTATION_QUEUE = 'capture-lifecycle';

    const now = () => Date.now();
    const newCaptureDiagnostics = () => createCaptureDiagnostics({
        enabled: (globalThis as { BPB_CAPTURE_DIAGNOSTICS?: unknown }).BPB_CAPTURE_DIAGNOSTICS === true,
        report: ((snapshot: unknown) => console.debug('Better Peakbagger capture diagnostics', snapshot)) as () => void,
    });
    const peakbaggerScheduler = createPeakbaggerRequestScheduler({
        concurrency: CaptureLimits.CORRIDOR_CONCURRENCY,
    });
    const isFresh = (record: { expiresAt?: unknown } | null | undefined) => !!record && Number(record.expiresAt) > now();
    const makeId = () => `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const publicFailure = (context: string, error: unknown, fallback: { code: string; message: string }): { code: string; message: string; retryAt?: number } => {
        if (!PublicErrors.isPublic(error)) {
            console.error(`Better Peakbagger: ${context} failed`, error);
        }
        return PublicErrors.expose(error, fallback as Parameters<typeof PublicErrors.expose>[1]);
    };
    const storage = () => {
        if (!ext.storage.session) throw new Error('This browser does not provide private session storage.');
        return ext.storage.session;
    };

    const readCapturePreferences = async (): Promise<CapturePreferences> => {
        let settings: Awaited<ReturnType<typeof Settings.requireCurrent>>;
        try {
            settings = await Settings.requireCurrent();
        } catch (cause) {
            console.error('Better Peakbagger: capture settings read failed', cause);
            throw PublicErrors.exception(
                'settings-unavailable',
                captureErrorMessage('settings-unavailable'),
                { cause }
            );
        }
        return {
            retainWaypoints: settings.retainWaypoints,
            removeGpxTimestamps: settings.removeGpxTimestamps,
            fillAscentDetails: settings.fillAscentDetails,
            fillTripInfo: settings.fillTripInfo,
            fillWildernessNights: settings.fillWildernessNights,
            fillExternalUrl: settings.fillExternalUrl
        };
    };

    // A timed capture cannot reach a draft once timestamp removal is on. A
    // failed settings read fails closed.
    const timestampsTurnedOn = async (job: Partial<CaptureJob>) => {
        if (job.includeTimestampsOnce === true && job.capturePreferences?.removeGpxTimestamps) return false;
        let current: boolean;
        try { current = (await Settings.requireCurrent()).removeGpxTimestamps === true; } catch { return true; }
        return timestampsTurnedOnSince(job.capturePreferences, current);
    };
    const sameProviderActivity = (left: { provider?: string; activityId?: unknown } | null | undefined, right: { provider?: string; activityId?: unknown } | null | undefined) => !!left && !!right
        && left.provider === right.provider
        && String(left.activityId) === String(right.activityId);
    // A successful single-summit Preview and a verified multi-summit Save no
    // longer depend on the worker cache. Removing their bookkeeping must not
    // overwrite the page's success state with a false recapture instruction.
    const draftNeedsDisconnectNotice = (draft: DraftRecord | null | undefined) => !draft?.complete
        || (draft!.waitForSave === true && draft!.saved !== true);
    const hasProviderActivity = (value: { provider?: unknown; activityId?: unknown } | null | undefined) => !!value
        && typeof value.provider === 'string'
        && value.activityId != null;

    const readMap = async <Value>(key: string): Promise<Record<string, Value>> => ((await storage().get(key))[key] || {}) as Record<string, Value>;
    const mutationQueueKey = (storageKey: string) => storageKey === JOBS_KEY || storageKey === DRAFTS_KEY
        ? CAPTURE_MUTATION_QUEUE
        : storageKey;
    const enqueueMutation = <Result>(queueKey: string, mutate: () => Result | Promise<Result>): Promise<Result> => {
        const previous = mutationQueues.get(queueKey) || Promise.resolve();
        const operation = previous.catch(() => {}).then(mutate);
        mutationQueues.set(queueKey, operation);
        return operation.finally(() => {
            if (mutationQueues.get(queueKey) === operation) mutationQueues.delete(queueKey);
        });
    };
    const mutateMap = <Result, Value>(key: string, mutate: (map: Record<string, Value>) => Result | Promise<Result>) => enqueueMutation(mutationQueueKey(key), async () => {
        const map = await readMap<Value>(key);
        const result = await mutate(map);
        await storage().set({ [key]: map });
        return result;
    });
    const mutateLifecycleMaps = <Result>(mutate: (jobs: JobMap, drafts: DraftMap) => Result | Promise<Result>) => enqueueMutation(CAPTURE_MUTATION_QUEUE, async () => {
        const [jobs, drafts] = await Promise.all([readMap<CaptureJob>(JOBS_KEY), readMap<DraftRecord>(DRAFTS_KEY)]);
        const result = await mutate(jobs, drafts);
        await storage().set({ [JOBS_KEY]: jobs, [DRAFTS_KEY]: drafts });
        return result;
    });

    const payloadKeyForJob = (jobId: unknown) => typeof jobId === 'string' && /^[a-z0-9:-]{8,100}$/i.test(jobId)
        ? `${PAYLOAD_KEY_PREFIX}${jobId}`
        : null;
    const referencedPayloadKey = (job: Partial<CaptureJob> | null | undefined) => {
        const expected = payloadKeyForJob(job?.id);
        return expected && job?.payloadKey === expected ? expected : null;
    };
    const capturePayloadValue = (job: Partial<CaptureJob>, record: Partial<PayloadRecord> | null | undefined) => {
        const gpx = job.capturePreferences?.removeGpxTimestamps && job.includeTimestampsOnce !== true
            ? record?.gpxWithoutTimestamps : record?.gpx;
        return record?.jobId === job.id && typeof gpx === 'string' && gpx.length > 0 ? gpx : null;
    };
    const readCapturePayload = async (job: Partial<CaptureJob>) => {
        const key = referencedPayloadKey(job);
        if (!key) return null;
        return capturePayloadValue(job, (await storage().get(key))[key] as PayloadRecord | undefined);
    };
    const removePayloadKeys = async (keys: unknown) => {
        const owned = [...new Set((Array.isArray(keys) ? keys : [keys])
            .filter((key): key is string => typeof key === 'string' && key.startsWith(PAYLOAD_KEY_PREFIX)))];
        if (!owned.length || typeof storage().remove !== 'function') return;
        try {
            await storage().remove(owned.length === 1 ? owned[0] : owned);
        } catch (error) {
            // The metadata mutation remains authoritative. Startup/alarm
            // reconciliation retries generation-scoped orphan cleanup.
            console.error('Better Peakbagger: capture payload cleanup failed', error);
        }
    };

    const installCapturePayload = (tabId: number, generation: string, gpx: unknown, patch: Partial<CaptureJob>, gpxWithoutTimestamps?: string | null) => {
        return enqueueMutation(CAPTURE_MUTATION_QUEUE, async () => {
            const jobs = await readMap<CaptureJob>(JOBS_KEY);
            const current = jobs[tabId];
            if (!current || current.id !== generation) return null;
            const payloadKey = payloadKeyForJob(generation);
            if (!payloadKey || typeof gpx !== 'string' || !gpx.length) {
                throw new Error('Capture payload is invalid.');
            }
            const previousPayloadKey = referencedPayloadKey(current);
            await storage().set({ [payloadKey]: { jobId: generation, gpx, ...(gpxWithoutTimestamps ? { gpxWithoutTimestamps } : {}) } });
            const next: CaptureJob = { ...current, ...patch, payloadKey, updatedAt: now() };
            delete next.uploadGpx;
            jobs[tabId] = next;
            try {
                await storage().set({ [JOBS_KEY]: jobs });
            } catch (error) {
                if (previousPayloadKey !== payloadKey) await removePayloadKeys(payloadKey);
                throw error;
            }
            if (previousPayloadKey && previousPayloadKey !== payloadKey) {
                await removePayloadKeys(previousPayloadKey);
            }
            return next;
        });
    };

    const updateCaptureJobWithoutPayload = (tabId: number, generation: string, patch: Partial<CaptureJob>) => {
        return enqueueMutation(CAPTURE_MUTATION_QUEUE, async () => {
            const jobs = await readMap<CaptureJob>(JOBS_KEY);
            const current = jobs[tabId];
            if (!current || current.id !== generation) return null;
            const payloadKey = referencedPayloadKey(current);
            const next: CaptureJob = { ...current, ...patch, updatedAt: now() };
            delete next.payloadKey;
            delete next.uploadGpx;
            jobs[tabId] = next;
            await storage().set({ [JOBS_KEY]: jobs });
            await removePayloadKeys(payloadKey);
            return next;
        });
    };

    const reconcileCapturePayloads = () => {
        return enqueueMutation(CAPTURE_MUTATION_QUEUE, async () => {
            const snapshot = await storage().get(null);
            const storedJobs = snapshot?.[JOBS_KEY];
            const jobs: JobMap = storedJobs && typeof storedJobs === 'object' && !Array.isArray(storedJobs)
                ? structuredClone(storedJobs) as JobMap
                : {};
            const payloadPatch: Record<string, PayloadRecord> = {};
            let jobsChanged = false;

            // Migrate a pre-split session generation without exposing or
            // dropping its reduced GPX. The payload write precedes the pointer
            // write, so a worker stop can create only a recoverable orphan.
            Object.values(jobs).forEach(job => {
                const legacyGpx = typeof job?.uploadGpx === 'string' && job.uploadGpx.length > 0
                    ? job.uploadGpx
                    : null;
                if (legacyGpx) {
                    const payloadKey = payloadKeyForJob(job.id);
                    if (payloadKey) {
                        payloadPatch[payloadKey] = { jobId: job.id, gpx: legacyGpx };
                        job.payloadKey = payloadKey;
                    }
                }
                if (job && Object.hasOwn(job, 'uploadGpx')) {
                    delete job.uploadGpx;
                    jobsChanged = true;
                }
            });
            if (Object.keys(payloadPatch).length) await storage().set(payloadPatch);

            const available: Record<string, unknown> = { ...snapshot, ...payloadPatch };
            const referenced = new Set<string>();
            Object.values(jobs).forEach(job => {
                const payloadKey = referencedPayloadKey(job);
                if (!payloadKey) {
                    if (job?.payloadKey) {
                        delete job.payloadKey;
                        jobsChanged = true;
                    }
                    return;
                }
                const record = available[payloadKey] as PayloadRecord | undefined;
                if (capturePayloadValue(job, record)) {
                    referenced.add(payloadKey);
                    return;
                }
                delete job.payloadKey;
                jobsChanged = true;
                if (job.phase === 'ready' || job.phase === 'opening' || job.phase === 'opened') {
                    job.phase = 'error';
                    job.error = {
                        code: 'capture-payload-missing',
                        message: 'The private GPX data is no longer available. Capture the activity again.',
                    };
                    job.updatedAt = now();
                }
            });
            if (jobsChanged) await storage().set({ [JOBS_KEY]: jobs });

            const orphaned = Object.keys(available)
                .filter(key => key.startsWith(PAYLOAD_KEY_PREFIX) && !referenced.has(key));
            await removePayloadKeys(orphaned);
        });
    };

    const runDetachedCleanup = (label: string, cleanup: () => unknown) => {
        void Promise.resolve().then(cleanup).catch(error => {
            console.error(`Better Peakbagger: ${label} failed`, error);
        });
    };

    // The popup's view of a job: enough to render progress and the match list,
    // and nothing a draft is filled from. boundFallback is narrowed on the same
    // terms as matches — it is an ordinary match with an extra distance, and
    // leaving its draftFields attached would have quietly reopened the hole
    // this function exists to close.
    const publicMatchSummary = (match: CaptureMatch) => ({ ...match, draftFields: undefined });
    const publicJob = (job: CaptureJob | null | undefined) => isFresh(job) ? {
        ...job!,
        hasCachedGpx: !!referencedPayloadKey(job),
        payloadKey: undefined,
        uploadGpx: undefined,
        capturePreferences: undefined,
        timestampsRemoved: job!.capturePreferences?.removeGpxTimestamps === true && job!.includeTimestampsOnce !== true,
        timestampChoiceAvailable: job!.capturePreferences?.removeGpxTimestamps === true,
        tripName: undefined,
        nightsOut: undefined,
        dayStats: undefined,
        matches: (job!.matches || []).map(publicMatchSummary),
        boundFallback: job!.boundFallback ? publicMatchSummary(job!.boundFallback) : job!.boundFallback
    } : null;

    const setBadge = async (tabId: number, text = '', color = '#b42318') => {
        await ext.action.setBadgeBackgroundColor({ tabId, color });
        await ext.action.setBadgeText({ tabId, text });
    };

    const updateCaptureJob = (tabId: number, generation: string, patch: Partial<CaptureJob>) => mutateMap(JOBS_KEY, (jobs: JobMap) => {
        if (!jobs[tabId] || jobs[tabId].id !== generation) return null;
        jobs[tabId] = { ...jobs[tabId], ...patch, updatedAt: now() };
        return jobs[tabId];
    });

    const failCaptureJob = async (tabId: number, generation: string, code: string, message: string, details: { retryAt?: unknown; recoveryTabId?: unknown } = {}) => {
        const retryAt = Number(details.retryAt);
        const recoveryTabId = Number(details.recoveryTabId);
        const failed = await mutateMap(JOBS_KEY, (jobs: JobMap) => {
            const current = jobs[tabId];
            if (!current || current.id !== generation) return null;
            const stage = CapturePhases.isActive(current.phase) ? current.phase : null;
            jobs[tabId] = {
                ...current,
                phase: 'error',
                updatedAt: now(),
                ...(stage ? { failedStage: stage } : {}),
                error: {
                    code,
                    message,
                    ...((code === 'provider-rate-limited' || code === 'rate-limit')
                        && Number.isFinite(retryAt) && retryAt >= now() && retryAt <= now() + 24 * 60 * 60 * 1000
                        ? { retryAt: Math.trunc(retryAt) }
                        : {}),
                    ...((code === 'cloudflare' || code === 'peakbagger-signed-out')
                        && Number.isInteger(recoveryTabId)
                        ? { recoveryTabId }
                        : {}),
                },
            };
            return jobs[tabId];
        });
        if (!failed) return null;
        if (code === 'not-owner') await setBadge(tabId, '!', '#b42318');
        else if (code === 'ownership-unverified' || code === 'provider-signed-out') await setBadge(tabId, '!', '#b54708');
        return failed;
    };

    const cleanPeakbaggerRetryAt = (value: unknown) => {
        const retryAt = Number(value);
        return Number.isFinite(retryAt) && retryAt > now()
            && retryAt <= now() + 24 * 60 * 60 * 1000
            ? Math.trunc(retryAt)
            : null;
    };

    const peakbaggerPublicError = (error: WorkerError | PeakbaggerFailure | null | undefined) => {
        const failure = PeakbaggerError.exception(error) as WorkerError;
        // Transport codes are shared across Peakbagger features. Capture has
        // its own recovery policy; leaking a transport code makes the popup
        // fall back to telling the user to reload the activity provider.
        const code = ({
            cloudflare: 'cloudflare',
            'rate-limit': 'rate-limit',
            'signed-out': 'peakbagger-signed-out',
            timeout: 'peakbagger-page-timeout',
            cancelled: 'capture-cancelled',
            'unexpected-content': 'peakbagger-response-invalid',
            'not-found': 'peakbagger-response-invalid',
            http: 'peakbagger-response-invalid',
            'response-too-large': error?.resource === 'peaks'
                ? 'peak-response-too-large' : 'peakbagger-response-invalid',
        } as Record<string, string>)[failure.code as string] || 'peakbagger-unavailable';
        const publicError = PublicErrors.exception(
            code,
            failure.message,
            { cause: failure },
        ) as WorkerError;
        const retryAt = cleanPeakbaggerRetryAt(error?.retryAt);
        if (failure.code === 'rate-limit' && retryAt) publicError.retryAt = retryAt;
        return publicError;
    };

    const activePeakbaggerCooldown = () => enqueueMutation(PEAKBAGGER_COOLDOWN_KEY, async () => {
        const stored = (await storage().get(PEAKBAGGER_COOLDOWN_KEY))[PEAKBAGGER_COOLDOWN_KEY] as { code?: string; retryAt?: number } | undefined;
        peakbaggerCooldownUntil = Math.max(cleanPeakbaggerRetryAt(peakbaggerCooldownUntil) || 0,
            stored?.code === 'rate-limit' ? cleanPeakbaggerRetryAt(stored.retryAt) || 0 : 0);
        if (peakbaggerCooldownUntil) return { code: 'rate-limit', retryAt: peakbaggerCooldownUntil };
        if (stored && typeof storage().remove === 'function') await storage().remove(PEAKBAGGER_COOLDOWN_KEY);
        return null;
    });

    const retainPeakbaggerCooldown = (retryAt: unknown) => {
        // Retain synchronously: another admission or concurrent refusal must
        // never resume traffic while the session write is pending or failed.
        peakbaggerCooldownUntil = Math.max(cleanPeakbaggerRetryAt(peakbaggerCooldownUntil) || 0,
            cleanPeakbaggerRetryAt(retryAt) || now() + PEAKBAGGER_FALLBACK_COOLDOWN_MS);
        return enqueueMutation(PEAKBAGGER_COOLDOWN_KEY, async () => {
            try {
                const stored = (await storage().get(PEAKBAGGER_COOLDOWN_KEY))[PEAKBAGGER_COOLDOWN_KEY] as { code?: string; retryAt?: number } | undefined;
                peakbaggerCooldownUntil = Math.max(peakbaggerCooldownUntil,
                    stored?.code === 'rate-limit' ? cleanPeakbaggerRetryAt(stored.retryAt) || 0 : 0);
                await storage().set({
                    [PEAKBAGGER_COOLDOWN_KEY]: { code: 'rate-limit', retryAt: peakbaggerCooldownUntil },
                });
            } catch (error) {
                console.error('Better Peakbagger: Peakbagger cooldown storage failed', error);
            }
            return peakbaggerCooldownUntil;
        });
    };

    const ensurePeakbaggerRequestsAllowed = async () => {
        const cooldown = await activePeakbaggerCooldown();
        if (cooldown) {
            const error = PublicErrors.exception('rate-limit', captureErrorMessage('rate-limit')) as WorkerError;
            error.retryAt = cooldown.retryAt;
            throw error;
        }
        const schedulerState = peakbaggerScheduler.state();
        if (!schedulerState.stopped) return;
        if (!peakbaggerScheduler.resume()) throw schedulerState.reason;
    };

    const schedulePeakbaggerRequest = (
        request: PeakbaggerRequest,
        url: string,
        options: { kind?: string; signal?: AbortSignal; [option: string]: unknown } = {},
        { recoveryTabId = null, adoptForRecovery = null }: { recoveryTabId?: number | null; adoptForRecovery?: (() => unknown) | null } = {},
    ) => peakbaggerScheduler.run(
        async (schedulerSignal: AbortSignal) => {
            const response = await request(url, { ...options, signal: schedulerSignal });
            const code = response?.error?.code;
            if (code !== 'cloudflare' && code !== 'rate-limit') return response;

            const failure = peakbaggerPublicError(response.error);
            if (code === 'cloudflare' && Number.isInteger(recoveryTabId)) {
                failure.recoveryTabId = recoveryTabId as number;
            }
            peakbaggerScheduler.stop(failure, { exceptSignal: schedulerSignal });
            if (code === 'cloudflare' && typeof adoptForRecovery === 'function') {
                await adoptForRecovery();
            }
            if (code === 'rate-limit') failure.retryAt = await retainPeakbaggerCooldown(failure.retryAt) as number;
            throw failure;
        },
        { signal: options.signal },
    );

    const finishCaptureWithoutGps = async (tabId: number, generation: string, message?: string) => {
        const finished = await updateCaptureJobWithoutPayload(tabId, generation, {
            phase: 'no-gps',
            matches: [],
            selectedIds: [],
            trackSummary: null,
            error: null,
            message: message || 'This activity has no recorded route to capture.',
            expiresAt: now() + JOB_TTL_MS
        });
        if (!finished) return null;
        await setBadge(tabId, '');
        return finished;
    };

    const readPeakbaggerAccount = async ({ request = fetchPeakbaggerResource as unknown as PeakbaggerRequest, signal }: { request?: PeakbaggerRequest; signal?: AbortSignal } = {}) => {
        const response = await request(`${PEAKBAGGER_ORIGIN}/Default.aspx`, { kind: 'html', signal });
        if (response.kind !== 'ok') {
            const failure = peakbaggerPublicError(response.error);
            // PeakbaggerError owns stable recovery copy, but only JobError
            // messages may cross the worker boundary. Promote the typed
            // Peakbagger failure here so a human check, outage, or rate limit
            // is not collapsed into the generic unexpected-capture fallback.
            throw failure;
        }
        return PeakbaggerAccount.fromHtml(response.text as string, `${PEAKBAGGER_ORIGIN}/Default.aspx`);
    };
    const peakbaggerLogin = async (options?: { request?: PeakbaggerRequest; signal?: AbortSignal }) => (await readPeakbaggerAccount(options)).cid;

    const cancelledCaptureError = () => PublicErrors.exception(
        'capture-cancelled',
        captureErrorMessage('capture-cancelled'),
    );

    const peakbaggerPageError = (code: string, message: string, cause: unknown) =>
        PublicErrors.exception(code, message, { cause }) as WorkerError;
    const peakbaggerTabChangedError = (cause?: unknown) => peakbaggerPageError(
        'peakbagger-tab-changed',
        'The Peakbagger tab closed or changed during capture. Keep a Peakbagger page open until summit detection finishes, then try again.',
        cause,
    );
    const invalidPeakbaggerPageResponse = (resource: string, cause?: unknown) => peakbaggerPageError(
        'peakbagger-response-invalid',
        resource === 'html'
            ? 'Peakbagger returned an account page that could not be verified. Reload Peakbagger, confirm you’re signed in, then try again.'
            : 'Peakbagger returned summit data that could not be verified. Reload Peakbagger and try the capture again.',
        cause,
    );

    const canonicalPeakbaggerTab = (tab: Tab | null | undefined) => {
        try { return new URL(tab?.url as string).origin === PEAKBAGGER_ORIGIN; }
        catch { return false; }
    };

    const canonicalPeakbaggerUrl = (value: unknown) => {
        try {
            const url = new URL(value as string);
            return url.origin === PEAKBAGGER_ORIGIN ? url.href : null;
        } catch {
            return null;
        }
    };

    const peakbaggerOperationTimeoutError = (phase: string, cause?: unknown) => peakbaggerPageError(
        'peakbagger-page-timeout',
        'Peakbagger did not respond within 20 seconds. Reload Peakbagger, wait for the page to finish, then try again.',
        Object.assign(new Error(`Peakbagger page operation timed out during ${phase}.`), { cause }),
    );

    const providerOperationTimeoutError = (phase: string, cause?: unknown) => PublicErrors.exception(
        'provider-page-timeout',
        captureErrorMessage('provider-page-timeout'),
        { cause: Object.assign(new Error(`Provider page operation timed out during ${phase}.`), { cause }) },
    );

    // Browser promises are not abortable. Every page-realm operation therefore
    // races the capture owner and one explicit deadline. The abandoned promise
    // retains a rejection handler so a renderer that responds late cannot wake
    // the worker with an unhandled rejection or resume the capture pipeline.
    const runBrowserOperation = async <Result>({
        operation,
        signal,
        timeoutMs,
        onCancel,
        onLateResult,
        timeoutError,
    }: BrowserOperation<Result> & { timeoutError: (cause: unknown) => Error }): Promise<Result> => {
        if (signal?.aborted) throw cancelledCaptureError();
        const deadline = Deadline.createRequestDeadline(timeoutMs);
        let rejectCancellation: ((reason: unknown) => void) | null = null;
        const cancellation = signal
            ? new Promise<never>((_, reject) => { rejectCancellation = reject; })
            : null;
        cancellation?.catch(() => {});
        const cancel = () => {
            deadline.abort();
            try { onCancel?.(); }
            catch (_error) { /* best-effort page cancellation */ }
            (rejectCancellation as ((reason: unknown) => void) | null)?.(cancelledCaptureError());
        };
        signal?.addEventListener('abort', cancel, { once: true });
        const pending: Promise<Result> = Promise.resolve().then(operation);
        pending.catch(() => {});
        let abandoned = false;
        if (onLateResult) {
            void pending.then(value => {
                if (abandoned) return onLateResult(value);
                return undefined;
            }).catch(() => {});
        }
        try {
            const bounded: Promise<Result> = deadline.run(pending);
            return await (cancellation ? Promise.race([bounded, cancellation]) : bounded);
        } catch (error) {
            abandoned = true;
            if (signal?.aborted) throw cancelledCaptureError();
            if (deadline.expired || Deadline.isTimeout(error)) {
                try { onCancel?.(); }
                catch (_cancelError) { /* best-effort page cancellation */ }
                throw timeoutError(error);
            }
            throw error;
        } finally {
            signal?.removeEventListener('abort', cancel);
            deadline.clear();
        }
    };

    const runPeakbaggerBrowserOperation = <Result>({
        phase,
        operation,
        signal = null,
        timeoutMs = PEAKBAGGER_OPERATION_TIMEOUT_MS,
        onCancel = null,
        onLateResult = null,
    }: BrowserOperation<Result> & { phase: string }) => runBrowserOperation<Result>({
        operation,
        signal,
        timeoutMs,
        onCancel,
        onLateResult,
        timeoutError: (cause: unknown) => peakbaggerOperationTimeoutError(phase, cause),
    });

    const runProviderBrowserOperation = <Result>({
        phase,
        operation,
        signal = null,
        timeoutMs = PROVIDER_PAGE_OPERATION_TIMEOUT_MS,
        onCancel = null,
        onLateResult = null,
    }: BrowserOperation<Result> & { phase: string }) => runBrowserOperation<Result>({
        operation,
        signal,
        timeoutMs,
        onCancel,
        onLateResult,
        timeoutError: (cause: unknown) => providerOperationTimeoutError(phase, cause),
    });

    const cleanPeakbaggerHelperLease = (value: Partial<HelperLease> | null | undefined): HelperLease | null => {
        const expectedUrl = canonicalPeakbaggerUrl(value?.expectedUrl);
        return Number.isInteger(value?.tabId)
            && typeof value?.generation === 'string' && value.generation
            && Number.isFinite(value?.createdAt)
            && Number.isFinite(value?.expiresAt)
            && expectedUrl
            && typeof value?.adopted === 'boolean'
            ? {
                tabId: value!.tabId as number,
                generation: value!.generation as string,
                createdAt: value!.createdAt as number,
                expiresAt: value!.expiresAt as number,
                expectedUrl,
                adopted: value!.adopted as boolean,
            }
            : null;
    };

    const forgetPeakbaggerHelperLease = (tabId: number, generation: string | null = null) =>
        mutateMap(PEAKBAGGER_HELPER_LEASES_KEY, (leases: Record<string, HelperLease>) => {
            const lease = cleanPeakbaggerHelperLease(leases[tabId]);
            if (lease && (generation === null || lease.generation === generation)) delete leases[tabId];
        });

    const markPeakbaggerHelperAdopted = (tabId: number, navigatedUrl: string | null = null) =>
        mutateMap(PEAKBAGGER_HELPER_LEASES_KEY, (leases: Record<string, HelperLease>) => {
            const lease = cleanPeakbaggerHelperLease(leases[tabId]);
            if (!lease) return;
            const navigation = navigatedUrl === null ? null : canonicalPeakbaggerUrl(navigatedUrl);
            if (navigatedUrl !== null && navigation === lease.expectedUrl) return;
            leases[tabId] = { ...lease, adopted: true };
        });

    const rememberRecentHelperEvent = (events: Map<number, RecentHelperEvent>, tabId: number | undefined, value: unknown) => {
        if (!Number.isInteger(tabId)) return;
        const cutoff = now() - 60_000;
        for (const [candidateId, event] of events) {
            if (event.at < cutoff) events.delete(candidateId);
        }
        events.set(tabId as number, { at: now(), value });
    };

    const createPeakbaggerHelperLease = async (tab: Tab, generation: string, createdAt: number) => {
        const expectedUrl = canonicalPeakbaggerUrl(tab?.url) || PEAKBAGGER_HELPER_URL;
        const activation = recentHelperActivations.get(tab.id as number);
        const navigation = recentHelperNavigations.get(tab.id as number);
        const navigatedAway = (navigation?.at as number) >= createdAt
            && canonicalPeakbaggerUrl(navigation!.value) !== expectedUrl;
        const lease: HelperLease = {
            tabId: tab.id as number,
            generation,
            createdAt,
            expiresAt: createdAt + JOB_TTL_MS,
            expectedUrl,
            adopted: tab.active === true || (activation?.at as number) >= createdAt || navigatedAway,
        };
        await mutateMap(PEAKBAGGER_HELPER_LEASES_KEY, (leases: Record<string, HelperLease>) => {
            leases[tab.id as number] = lease;
        });
        recentHelperActivations.delete(tab.id as number);
        recentHelperNavigations.delete(tab.id as number);
        return lease;
    };

    const closePeakbaggerHelperLease = async (tabId: number, generation: string) => {
        const leases = await readMap<HelperLease>(PEAKBAGGER_HELPER_LEASES_KEY);
        const lease = cleanPeakbaggerHelperLease(leases[tabId]);
        if (!lease || lease.generation !== generation) return;
        const activated = recentHelperActivations.get(tabId);
        const navigated = recentHelperNavigations.get(tabId);
        const wasAdopted = lease.adopted
            || (activated?.at as number) >= lease.createdAt
            || ((navigated?.at as number) >= lease.createdAt
                && canonicalPeakbaggerUrl(navigated!.value) !== lease.expectedUrl);
        if (wasAdopted) {
            await forgetPeakbaggerHelperLease(tabId, generation);
            return;
        }

        let tab: Tab | undefined;
        try {
            tab = await runPeakbaggerBrowserOperation({
                phase: 'temporary-tab cleanup check',
                timeoutMs: PEAKBAGGER_CLEANUP_TIMEOUT_MS,
                operation: () => ext.tabs.get(tabId),
            });
        } catch (error) {
            // A rejected get means the tab is already gone. A deadline is
            // ambiguous, so retain the lease for the next bounded cleanup.
            if (!PublicErrors.isPublic(error)) await forgetPeakbaggerHelperLease(tabId, generation);
            return;
        }
        if (!tab) {
            await forgetPeakbaggerHelperLease(tabId, generation);
            return;
        }
        if (tab.active || canonicalPeakbaggerUrl(tab.url) !== lease.expectedUrl) {
            await forgetPeakbaggerHelperLease(tabId, generation);
            return;
        }

        try {
            await runPeakbaggerBrowserOperation({
                phase: 'temporary-tab cleanup',
                timeoutMs: PEAKBAGGER_CLEANUP_TIMEOUT_MS,
                operation: () => ext.tabs.remove(tabId),
            });
            await forgetPeakbaggerHelperLease(tabId, generation);
        } catch (_error) {
            // Fail open. The still-durable lease permits a later exact-match
            // cleanup without risking a user-owned or ID-reused tab.
        }
    };

    const cleanupExpiredPeakbaggerHelperLeases = async (cutoff: number) => {
        const leases = await readMap<HelperLease>(PEAKBAGGER_HELPER_LEASES_KEY);
        await Promise.all(Object.values(leases).map(value => {
            const lease = cleanPeakbaggerHelperLease(value);
            if (!lease || lease.expiresAt > cutoff) return Promise.resolve();
            return closePeakbaggerHelperLease(lease.tabId, lease.generation);
        }));
    };

    const waitForPeakbaggerTab = async (tabId: number, signal: AbortSignal | null | undefined, { created = false } = {}): Promise<Tab> => {
        let awaitingFirstDocument = created;
        let readinessError: unknown = null;
        const expiresAt = now() + PEAKBAGGER_OPERATION_TIMEOUT_MS;
        try {
            while (true) {
                if (signal?.aborted) throw cancelledCaptureError();
                const remaining = expiresAt - now();
                if (remaining <= 0) {
                    if (readinessError) throw readinessError;
                    throw peakbaggerOperationTimeoutError(
                        'temporary-tab readiness',
                        new Error('Peakbagger request tab did not finish loading.'),
                    );
                }
                const tab = await runPeakbaggerBrowserOperation({
                    phase: 'temporary-tab readiness',
                    operation: () => ext.tabs.get(tabId),
                    signal,
                    timeoutMs: remaining,
                });
                // Firefox may omit url (Chrome may report about:blank) until a
                // newly created tab commits its first document. Wait without
                // injecting; only a canonical committed document can be used.
                const uncommitted = awaitingFirstDocument && tab
                    && (!tab.url || tab.url === 'about:blank')
                    && (!tab.pendingUrl || canonicalPeakbaggerUrl(tab.pendingUrl));
                if (!uncommitted) {
                    if (!canonicalPeakbaggerTab(tab)
                        || (tab.pendingUrl && !canonicalPeakbaggerUrl(tab.pendingUrl))) {
                        throw peakbaggerTabChangedError(new Error('The Peakbagger request tab navigated away.'));
                    }
                    awaitingFirstDocument = false;
                    if (tab.status === 'complete') return tab;
                    // A usable document can remain "loading" indefinitely while
                    // an unrelated image or subframe is pending.
                    let results: chrome.scripting.InjectionResult<{ url: string; readyState: string }>[] | undefined;
                    try {
                        results = await runPeakbaggerBrowserOperation({
                            phase: 'page-document readiness',
                            signal,
                            timeoutMs: Math.max(1, expiresAt - now()),
                            operation: () => ext.scripting.executeScript({
                                target: { tabId },
                                world: 'MAIN',
                                injectImmediately: true,
                                func: () => ({ url: location.href, readyState: document.readyState }),
                            }),
                        });
                        readinessError = null;
                    } catch (error) {
                        if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
                        // Injection can race document creation/replacement. A
                        // rejection alone is not evidence that the tab closed.
                        // Recheck its identity before retrying within the deadline.
                        readinessError = error;
                    }
                    const documentState = results?.[0]?.result;
                    if (documentState?.url === tab.url
                        && (documentState!.readyState === 'interactive' || documentState!.readyState === 'complete')) {
                        return tab;
                    }
                }
                if (typeof globalThis.setTimeout !== 'function') {
                    throw peakbaggerPageError(
                        'peakbagger-tab-load-failed',
                        'Peakbagger could not finish loading for account verification. Reload Peakbagger, wait for the page to finish, then try again.',
                        new Error('Tab readiness polling is unavailable.'),
                    );
                }
                await runPeakbaggerBrowserOperation({
                    phase: 'temporary-tab readiness',
                    operation: () => new Promise<void>(resolve => globalThis.setTimeout(resolve, 50)),
                    signal,
                    timeoutMs: remaining,
                });
            }
        } catch (error) {
            if (signal?.aborted) throw cancelledCaptureError();
            if (readinessError && (error as WorkerError)?.code === 'peakbagger-page-timeout') {
                throw await peakbaggerPageConnectionError(tabId, readinessError, signal);
            }
            if (PublicErrors.isPublic(error)) throw error;
            throw await peakbaggerPageConnectionError(tabId, error, signal);
        }
    };

    const ensurePeakbaggerPage = async (tabId: number, signal?: AbortSignal | null) => {
        const probe = async () => {
            const results = await runPeakbaggerBrowserOperation({
                phase: 'page-helper probe',
                signal,
                operation: () => ext.scripting.executeScript({
                    target: { tabId },
                    func: (version: number) => (globalThis as PageGlobals).BPBPeakbaggerPage?.version === version,
                    args: [PEAKBAGGER_PAGE_VERSION],
                    world: 'MAIN',
                    injectImmediately: true,
                }),
            });
            return results?.[0]?.result === true;
        };
        if (await probe()) return;
        await runPeakbaggerBrowserOperation({
            phase: 'page-helper injection',
            signal,
            operation: () => ext.scripting.executeScript({
                target: { tabId },
                files: ['peakbagger-page.js'],
                world: 'MAIN',
                injectImmediately: true,
            }),
        });
        if (!await probe()) throw new Error('The Peakbagger page helper did not start.');
    };

    const readFreshPeakbaggerAccount = async (tabId: number, signal?: AbortSignal | null) => {
        if (signal?.aborted) throw cancelledCaptureError();
        try {
            const results = await runPeakbaggerBrowserOperation({
                phase: 'account-evidence read',
                signal,
                operation: () => ext.scripting.executeScript({
                    target: { tabId },
                    func: (version: number) => (globalThis as PageGlobals).BPBPeakbaggerPage?.version === version
                        ? (globalThis as PageGlobals).BPBPeakbaggerPage!.accountEvidence()
                        : null,
                    args: [PEAKBAGGER_PAGE_VERSION],
                    world: 'MAIN',
                    injectImmediately: true,
                }),
            });
            const tab = await runPeakbaggerBrowserOperation({
                phase: 'account-evidence tab check',
                signal,
                operation: () => ext.tabs.get(tabId),
            });
            if (!canonicalPeakbaggerTab(tab) || tab.status !== 'complete') return null;
            return PeakbaggerAccount.freshAccountCid(results?.[0]?.result, tab.url as string) as string | null;
        } catch (error) {
            if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
            // Evidence is only a fresh-page optimization. Any ambiguity or
            // page-realm failure falls back to the authoritative live request.
            return null;
        }
    };

    const PAGE_FAILURE_KINDS: Readonly<Record<string, string>> = Object.freeze({
        cloudflare: 'challenged',
        'signed-out': 'wrong-content',
        network: 'transient',
        timeout: 'transient',
        cancelled: 'transient',
        'response-read': 'transient',
        'response-too-large': 'wrong-content',
        'rate-limit': 'transient',
        server: 'transient',
        'not-found': 'wrong-content',
        http: 'wrong-content',
        'unexpected-content': 'wrong-content',
    });

    // What the page helper returns for one request, before validation.
    type PageResult = { requestedUrl?: unknown; url?: string; status?: number; redirected?: unknown; kind?: string; text?: unknown; error?: { code?: unknown; retryAt?: unknown } };
    const validatePeakbaggerPageResult = (value: unknown, requestedUrl: string, resource: string): PeakbaggerReply => {
        const result = value as PageResult | null;
        if (!result || typeof result !== 'object'
            || result.requestedUrl !== requestedUrl
            || !isPeakbaggerUrl(result.url)
            || (resource === 'markers' && (result.url !== requestedUrl || result.redirected !== false))
            || !Number.isInteger(result.status) || (result.status as number) < 0 || (result.status as number) > 599
            || typeof result.redirected !== 'boolean') {
            throw invalidPeakbaggerPageResponse(
                resource,
                new Error('The Peakbagger page returned invalid request metadata.'),
            );
        }
        if (result.kind === 'ok') {
            const limit = CaptureLimits.peakbaggerResponseLimit(resource);
            if (typeof result.text !== 'string' || result.text.length > limit
                || new TextEncoder().encode(result.text).byteLength > limit
                || classifyPeakbaggerResponse(result.status as number, null, result.text, { kind: resource as PeakbaggerResourceKind }) !== 'ok') {
                throw invalidPeakbaggerPageResponse(
                    resource,
                    new Error('The Peakbagger page returned invalid response content.'),
                );
            }
            return {
                kind: 'ok',
                requestedUrl,
                url: result.url,
                status: result.status,
                redirected: result.redirected,
                text: result.text,
            } as PeakbaggerReply;
        }
        const code = typeof result.error?.code === 'string' ? result.error.code as string : '';
        if (!code || PAGE_FAILURE_KINDS[code] !== result.kind || 'text' in result) {
            throw invalidPeakbaggerPageResponse(
                resource,
                new Error('The Peakbagger page returned an invalid failure.'),
            );
        }
        const retryAt = code === 'rate-limit' ? cleanPeakbaggerRetryAt(result.error?.retryAt) : null;
        const error = PeakbaggerError.failure(code as PeakbaggerErrorCode, {
            resource,
            status: result.status,
            ...(retryAt ? { retryAt } : {}),
        });
        return {
            kind: result.kind as string,
            requestedUrl,
            url: result.url,
            status: result.status,
            redirected: result.redirected,
            error,
            reason: PeakbaggerError.message(error),
        };
    };

    const peakbaggerPageConnectionError = async (tabId: number, cause: unknown, signal: AbortSignal | null | undefined = null) => {
        let tab: Tab | undefined;
        try {
            tab = await runPeakbaggerBrowserOperation({
                phase: 'page-helper connection check',
                signal,
                operation: () => ext.tabs.get(tabId),
            });
        } catch (error) {
            if (signal?.aborted || PublicErrors.isPublic(error)) return error;
            return peakbaggerTabChangedError(cause);
        }
        if (!canonicalPeakbaggerTab(tab)) return peakbaggerTabChangedError(cause);
        return peakbaggerPageError(
            'peakbagger-page-connect-failed',
            'Better Peakbagger could not connect to the open Peakbagger page. Reload that page, wait for it to finish, then try again.',
            cause,
        );
    };

    const requestThroughPeakbaggerPage = async (tabId: number, url: string, { kind, signal }: { kind?: string; signal?: AbortSignal | null } = {}) => {
        if (signal?.aborted) throw cancelledCaptureError();
        let requestId: string | null = null;
        const cancelPageRequest = () => {
            if (requestId === null) return;
            void ext.scripting.executeScript({
                target: { tabId },
                func: (id: string) => (globalThis as PageGlobals).BPBPeakbaggerPage?.cancel?.(id) === true,
                args: [requestId],
                world: 'MAIN',
                injectImmediately: true,
            }).catch(() => {});
        };
        const attempt = async () => {
            if (signal?.aborted) throw cancelledCaptureError();
            requestId = makeId();
            const results = await runPeakbaggerBrowserOperation({
                phase: `${kind || 'resource'} page request`,
                signal,
                onCancel: cancelPageRequest,
                operation: () => ext.scripting.executeScript({
                    target: { tabId },
                    func: async (version: number, id: string, requestedUrl: string, resource: string | undefined) => {
                        const api = (globalThis as PageGlobals).BPBPeakbaggerPage as
                            { version?: number; request?: (...args: unknown[]) => Promise<unknown> } | undefined;
                        if (api?.version !== version || typeof api.request !== 'function') {
                            return { bridge: 'missing' } as { bridge: string; value?: unknown };
                        }
                        return {
                            bridge: 'result',
                            value: await api.request(id, requestedUrl, resource),
                        };
                    },
                    args: [PEAKBAGGER_PAGE_VERSION, requestId as string, url, kind],
                    world: 'MAIN',
                    injectImmediately: true,
                }),
            });
            if (!results?.[0]) throw new Error('The Peakbagger page returned no request result.');
            return results[0].result;
        };
        try {
            let bridge = await attempt();
            if (bridge?.bridge === 'missing') {
                if (signal?.aborted) throw cancelledCaptureError();
                await ensurePeakbaggerPage(tabId, signal);
                bridge = await attempt();
            }
            if (bridge?.bridge !== 'result') {
                throw new Error('The Peakbagger page returned an invalid bridge result.');
            }
            return validatePeakbaggerPageResult(bridge.value, url, kind as string);
        } catch (error) {
            if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
            throw await peakbaggerPageConnectionError(tabId, error, signal);
        }
    };

    const acquirePeakbaggerPage = async (sourceWindowId: number | undefined, generation: string, signal?: AbortSignal | null) => {
        if (signal?.aborted) throw cancelledCaptureError();
        let tab: Tab | undefined;
        let created = false;
        let leaseCreatedAt: number | null = null;
        try {
            let candidates: Tab[];
            try {
                const leasedTabs = await readMap<HelperLease>(PEAKBAGGER_HELPER_LEASES_KEY);
                candidates = await runPeakbaggerBrowserOperation({
                    phase: 'Peakbagger tab lookup',
                    signal,
                    operation: () => ext.tabs.query({
                        windowId: sourceWindowId,
                        url: `${PEAKBAGGER_ORIGIN}/*`,
                    }),
                });
                candidates = candidates.filter(candidate =>
                    !cleanPeakbaggerHelperLease(leasedTabs[candidate.id as number]));
            } catch (error) {
                if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
                throw peakbaggerPageError(
                    'peakbagger-tab-access-failed',
                    'Better Peakbagger could not access a Peakbagger tab for this capture. Open Peakbagger in this browser window, then try again.',
                    error,
                );
            }
            // Memory-saving tabs still have a URL but cannot run the page
            // helper. Leave them asleep and use a live tab or our own helper.
            tab = candidates.find(candidate => canonicalPeakbaggerTab(candidate)
                && !candidate.discarded && !(candidate as Tab & { frozen?: boolean }).frozen && candidate.status !== 'unloaded');
            if (!tab) {
                try {
                    leaseCreatedAt = now();
                    tab = await runPeakbaggerBrowserOperation({
                        phase: 'temporary-tab creation',
                        signal,
                        onLateResult: (lateTab: Tab) => runDetachedCleanup(
                            'late temporary Peakbagger tab cleanup',
                            async () => {
                                if (!Number.isInteger(lateTab?.id)) return;
                                await createPeakbaggerHelperLease(lateTab, generation, leaseCreatedAt as number);
                                await closePeakbaggerHelperLease(lateTab.id as number, generation);
                            },
                        ),
                        operation: () => ext.tabs.create({
                            active: false,
                            ...(Number.isInteger(sourceWindowId) ? { windowId: sourceWindowId } : {}),
                            url: PEAKBAGGER_HELPER_URL,
                        }),
                    });
                } catch (error) {
                    if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
                    throw peakbaggerPageError(
                        'peakbagger-tab-open-failed',
                        'Better Peakbagger could not open Peakbagger for account verification. Open Peakbagger in this browser window, then try again.',
                        error,
                    );
                }
                created = true;
                await createPeakbaggerHelperLease(tab, generation, leaseCreatedAt as number);
            }
            const pageTab = tab;
            const pageTabId = pageTab.id as number;
            const accountEvidenceIsFresh = created || pageTab.status !== 'complete';
            await waitForPeakbaggerTab(pageTabId, signal, { created });
            await ensurePeakbaggerPage(pageTabId, signal);
            let adoptedForRecovery = false;
            return {
                tabId: pageTabId,
                freshAccount: () => accountEvidenceIsFresh
                    ? readFreshPeakbaggerAccount(pageTabId, signal)
                    : Promise.resolve(null),
                request: ((url: string, options?: { kind?: string; signal?: AbortSignal | null }) => requestThroughPeakbaggerPage(pageTabId, url, options)) as PeakbaggerRequest,
                adoptForRecovery: async () => {
                    adoptedForRecovery = true;
                    if (created) {
                        try { await markPeakbaggerHelperAdopted(pageTabId); }
                        catch (error) {
                            console.error('Better Peakbagger: challenge tab adoption failed', error);
                        }
                    }
                    return pageTabId;
                },
                release: () => created
                    ? (adoptedForRecovery
                        ? forgetPeakbaggerHelperLease(pageTabId, generation)
                        : closePeakbaggerHelperLease(pageTabId, generation))
                    : Promise.resolve(),
            };
        } catch (error) {
            if (created && Number.isInteger(tab?.id)) {
                try { await closePeakbaggerHelperLease(tab!.id as number, generation); }
                catch (cleanupError) {
                    console.error('Better Peakbagger: temporary request tab cleanup failed', cleanupError);
                }
            }
            if (signal?.aborted || PublicErrors.isPublic(error)) throw error;
            if (Number.isInteger(tab?.id)) throw await peakbaggerPageConnectionError(tab!.id as number, error, signal);
            throw peakbaggerPageError(
                'peakbagger-tab-access-failed',
                'Better Peakbagger could not access Peakbagger for this capture. Open Peakbagger in this browser window, then try again.',
                error,
            );
        }
    };

    // Explicit Settings navigation uses the same bounded page-session path as
    // capture. The separate deletion check continues to require its own fresh
    // authority; neither a stale open tab nor a worker-cookie failure is login.
    const peakbaggerNavigationAccount = async () => {
        await ensurePeakbaggerRequestsAllowed();
        const page = await acquirePeakbaggerPage(undefined, makeId());
        try {
            const cid = await page.freshAccount();
            if (cid) return { status: 'signed-in', cid };
            return await readPeakbaggerAccount({ request: (url: string, options?: Parameters<PeakbaggerRequest>[1]) => schedulePeakbaggerRequest(
                page.request, url, options, { recoveryTabId: page.tabId },
            ) });
        } finally { await page.release(); }
    };

    const fetchBox = async (box: CorridorBox, { signal, budget, request = fetchPeakbaggerResource as unknown as PeakbaggerRequest }: { signal?: AbortSignal; budget: { requests: number }; request?: PeakbaggerRequest }) => {
        const params = new URLSearchParams({
            miny: String(box.miny),
            maxy: String(box.maxy),
            minx: String(box.minx),
            maxx: String(box.maxx)
        });
        let lastError: WorkerError | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (signal?.aborted) throw cancelledCaptureError();
            if (++budget.requests > CaptureLimits.MAX_CORRIDOR_REQUESTS) {
                throw PublicErrors.exception(
                    'track-too-large',
                    'This GPX needs too many summit requests. Split the activity into shorter tracks and try again.',
                );
            }
            const response = await request(
                `https://www.peakbagger.com/Async/pllbb2.aspx?${params}`,
                { kind: 'peaks', signal }
            );
            if (response.kind === 'ok') return response.text ?? '';
            if (response.error?.code === 'cancelled') throw cancelledCaptureError();
            lastError = peakbaggerPublicError(response.error);
            if (response.error?.code !== 'network' && response.error?.code !== 'server') break;
            if (attempt === 0) {
                if (signal?.aborted) throw cancelledCaptureError();
                const delayMs = 150 + Math.floor(Math.random() * 101);
                await new Promise<void>((resolve, reject) => {
                    const cancelled = () => {
                        clearTimeout(timer);
                        reject(cancelledCaptureError());
                    };
                    const timer = setTimeout(() => {
                        signal?.removeEventListener('abort', cancelled);
                        resolve();
                    }, delayMs);
                    signal?.addEventListener('abort', cancelled, { once: true });
                });
            }
        }
        throw lastError || PublicErrors.exception(
            'peakbagger-unavailable',
            'Peakbagger could not return nearby summit data. Try again.',
        );
    };

    const mapWithConcurrency = async <Item, Result>(items: Item[], concurrency: number, worker: (item: Item) => Promise<Result>) => {
        const results: Result[] = new Array(items.length);
        let nextIndex = 0;
        const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
            while (nextIndex < items.length) {
                const index = nextIndex++;
                results[index] = await worker(items[index]);
            }
        });
        await Promise.all(runners);
        return results;
    };

    const peakResponseLimitError = (cause: unknown) => PublicErrors.exception(
        'peak-response-too-large',
        `Peakbagger returned more than ${CaptureLimits.MAX_PEAKBAGGER_PEAKS.toLocaleString('en-US')} nearby summits. Split the activity into a shorter track and try again.`,
        { cause },
    );

    const fetchPeaks = async (boxes: CorridorBox[], {
        signal,
        request,
        checkpoint = async () => {},
        onProgress = async () => {},
    }: { signal?: AbortSignal; request?: PeakbaggerRequest; checkpoint?: () => Promise<unknown>; onProgress?: ProgressReport }) => {
        const budget = { requests: 0 };
        let completed = 0;
        const responses = await mapWithConcurrency(
            boxes,
            CaptureLimits.CORRIDOR_CONCURRENCY,
            async (box: CorridorBox) => {
                const response = await fetchBox(box, { signal, budget, request });
                completed++;
                await onProgress({ completed, total: boxes.length });
                return response;
            },
        );
        const byId = new Map<unknown, PeakCandidate>();
        for (const response of responses) {
            let parsed: PeakCandidate[];
            try {
                parsed = Core.parsePeakbaggerPeaks(response, {
                    maxPeaks: CaptureLimits.MAX_PEAKBAGGER_PEAKS,
                });
            } catch (error) {
                if ((error as WorkerError)?.code === 'too-many-peaks') throw peakResponseLimitError(error);
                throw error;
            }
            for (const peak of parsed) {
                byId.set(peak.id, peak);
                if (byId.size > CaptureLimits.MAX_PEAKBAGGER_PEAKS) {
                    throw peakResponseLimitError(new Error('Unique peak limit exceeded.'));
                }
            }
            await checkpoint();
        }
        return [...byId.values()];
    };

    const cancelProviderCapture = async (tabId: number, generation: string) => {
        const results = await runProviderBrowserOperation({
            phase: 'capture cancellation',
            timeoutMs: PROVIDER_CLEANUP_TIMEOUT_MS,
            operation: () => ext.scripting.executeScript({
                target: { tabId },
                func: (captureGeneration: string) =>
                    (globalThis as PageGlobals).BPBProviderPage?.cancelCapture?.(captureGeneration) === true,
                args: [generation],
                world: 'MAIN'
            }),
        });
        return !!results?.[0]?.result;
    };

    const requestProviderCancellation = (tabId: number, generation: string) => {
        if (!Number.isInteger(tabId) || typeof generation !== 'string' || !generation) return;
        const key = `${tabId}:${generation}`;
        if (providerCancellationRequests.has(key)) return;
        providerCancellationRequests.add(key);
        runDetachedCleanup('provider capture cancellation', async () => {
            try { await cancelProviderCapture(tabId, generation); }
            finally { providerCancellationRequests.delete(key); }
        });
    };

    const providerOperationCancellation = (tabId: number, generation: string) => () =>
        requestProviderCancellation(tabId, generation);

    const injectProvider = (tabId: number, generation: string, signal?: AbortSignal | null) => runProviderBrowserOperation({
        phase: 'injection',
        signal,
        onCancel: providerOperationCancellation(tabId, generation),
        operation: () => ext.scripting.executeScript({
            target: { tabId },
            files: ['provider-page.js'],
            world: 'MAIN'
        }),
    });

    const inspectProviderOwnership = async (tabId: number, expectedActivity: unknown, generation: string, signal?: AbortSignal | null): Promise<ProviderResult> => {
        const results = await runProviderBrowserOperation({
            phase: 'ownership inspection',
            signal,
            onCancel: providerOperationCancellation(tabId, generation),
            operation: () => ext.scripting.executeScript({
                target: { tabId },
                // Narrowed in the page realm: the worker needs the verdict, not the
                // provider profile identifiers the adapter compared to reach it.
                func: (expected: unknown, captureGeneration: string) =>
                    (globalThis as PageGlobals).BPBProviderPage!.waitForOwnership(expected, captureGeneration),
                args: [expectedActivity, generation],
                world: 'MAIN'
            }),
        });
        if (!results || !results[0]) throw new Error('The activity page returned no ownership result.');
        return results[0].result as ProviderResult;
    };

    const captureProvider = async (
        tabId: number,
        capturePreferences: CapturePreferences,
        generation: string,
        expectedActivity: unknown,
        signal?: AbortSignal | null,
        diagnostic = false,
    ): Promise<ProviderResult> => {
        const results = await runProviderBrowserOperation({
            phase: 'GPX capture',
            signal,
            timeoutMs: PROVIDER_CAPTURE_OPERATION_TIMEOUT_MS,
            onCancel: providerOperationCancellation(tabId, generation),
            operation: () => ext.scripting.executeScript({
                target: { tabId },
                func: async (options: unknown, captureGeneration: string, timeoutMs: number, activity: unknown, includeDiagnostics: boolean) => {
                    try {
                        return await (globalThis as PageGlobals).BPBProviderPage!.capture(
                            options,
                            captureGeneration,
                            timeoutMs,
                            activity,
                            includeDiagnostics,
                        );
                    } catch (error) {
                        return {
                            ok: false,
                            code: 'provider-export-failed',
                        };
                    }
                },
                args: [{
                    retainWaypoints: capturePreferences.retainWaypoints,
                    includeTripName: capturePreferences.fillTripInfo
                }, generation, PROVIDER_EXPORT_TIMEOUT_MS, expectedActivity, diagnostic === true],
                world: 'MAIN'
            }),
        });
        if (!results || !results[0]) throw new Error('The activity page returned no capture result.');
        return results[0].result as ProviderResult;
    };

    const captureTimeoutError = (cause?: unknown) => PublicErrors.exception(
        'capture-timeout',
        captureErrorMessage('capture-timeout'),
        cause ? { cause } : undefined,
    );

    const createCaptureCpuScheduler = ({ signal, deadline, timeoutMs }: { signal?: AbortSignal | null; deadline: Deadline; timeoutMs: number }) => {
        const monotonicNow = () => typeof globalThis.performance?.now === 'function'
            ? globalThis.performance.now()
            : Date.now();
        const startedAt = monotonicNow();
        let sliceStartedAt = startedAt;
        const assertActive = () => {
            if (signal?.aborted) throw cancelledCaptureError();
            if (deadline.expired || monotonicNow() - startedAt >= timeoutMs) {
                deadline.abort();
                throw captureTimeoutError();
            }
        };
        const checkpoint = async (force = false) => {
            assertActive();
            if (!force && monotonicNow() - sliceStartedAt < 8) return;
            if (typeof globalThis.setTimeout === 'function') {
                await new Promise<void>(resolve => globalThis.setTimeout(resolve, 0));
            } else {
                await Promise.resolve();
            }
            sliceStartedAt = monotonicNow();
            assertActive();
        };
        return { assertActive, checkpoint };
    };

    // Shared post-capture pipeline: sanitize → corridor lookup → detect →
    // reduce → serialize → derive. Used by activity capture and the local-file
    // GPX process flow so drafted values can never diverge between the two.
    // Returns a discriminated result; job bookkeeping stays with the caller.
    // boundPid names the peak the calling page is bound to. When the track
    // encounters it below the visible-match bar, the result carries an
    // explicit closest-approach fallback ("Use ⟨peak⟩ anyway") instead of
    // silently promoting a weak match — detection itself stays fail-closed.
    const analyzeTrack = async ({
        segments,
        waypoints,
        metadata,
        capturePreferences,
        boundPid = null,
        onPhase = async () => {},
        onProgress = async () => {},
        diagnostics = createCaptureDiagnostics(),
        signal = null,
        peakbaggerRequest = fetchPeakbaggerResource as unknown as PeakbaggerRequest,
    }: AnalyzeOptions) => {
        const deadline = Deadline.createRequestDeadline(CaptureLimits.CORRIDOR_TOTAL_TIMEOUT_MS);
        const cancel = () => deadline.abort();
        if (signal?.aborted) cancel();
        else signal?.addEventListener('abort', cancel, { once: true });
        const cpu = createCaptureCpuScheduler({
            signal,
            deadline,
            timeoutMs: CaptureLimits.CORRIDOR_TOTAL_TIMEOUT_MS,
        });
        const { assertActive } = cpu;
        try {
            if (!Array.isArray(segments) || segments.length > CaptureLimits.MAX_GPX_TRACK_SEGMENTS
                || (Array.isArray(waypoints) && waypoints.length > CaptureLimits.MAX_GPX_WAYPOINTS)) {
                throw PublicErrors.exception('gpx-too-large', CaptureLimits.gpxLimitMessage());
            }
            let sourcePointCount = 0;
            for (const segment of segments) {
                if (!Array.isArray(segment)) continue;
                sourcePointCount += segment.length;
                if (sourcePointCount > CaptureLimits.MAX_GPX_TRACK_POINTS) {
                    throw PublicErrors.exception('gpx-too-large', CaptureLimits.gpxLimitMessage());
                }
            }
            assertActive();
            const sanitized = Core.sanitizeTrack(segments);
            const cleanWaypoints = capturePreferences.retainWaypoints
                ? Core.sanitizeWaypoints(waypoints as readonly RawWaypoint[] | null | undefined)
                : [];
            await cpu.checkpoint(true);
            const pointCount = sanitized.segments.reduce((sum: number, segment: unknown[]) => sum + segment.length, 0);
            diagnostics.mark('local.sanitize');
            diagnostics.count('track.source-points', sourcePointCount);
            diagnostics.count('track.sanitized-points', pointCount);
            diagnostics.count('track.waypoints', cleanWaypoints.length);
            if (pointCount === 0) {
                return { status: 'no-gps', message: 'The exported activity contains no usable route coordinates.' };
            }
            if (pointCount < 2) {
                throw PublicErrors.exception(
                    'invalid-track',
                    'The exported GPX contains fewer than two usable track points.'
                );
            }
            if (sanitized.segments.length > Core.MAX_TRACK_SEGMENTS) {
                throw PublicErrors.exception(
                    'invalid-track',
                    `The sanitized track has ${sanitized.segments.length} segments; Peakbagger allows 50.`
                );
            }

            const boxes = Core.buildQueryBoxes(sanitized.segments);
            await cpu.checkpoint();
            diagnostics.mark('local.boxes');
            diagnostics.count('peakbagger.areas', boxes.length);
            if (!boxes.length) {
                throw PublicErrors.exception(
                    'invalid-track',
                    'No valid path remained for summit lookup.'
                );
            }
            if (boxes.length > CaptureLimits.MAX_CORRIDOR_BOXES) {
                throw PublicErrors.exception(
                    'track-too-large',
                    `This GPX needs ${boxes.length} summit-search areas; the safe limit is ${CaptureLimits.MAX_CORRIDOR_BOXES}. Split the activity into shorter tracks and try again.`,
                );
            }
            await onPhase('searching-summits', { completed: 0, total: boxes.length });
            assertActive();
            const peaks: PeakCandidate[] = await deadline.run(fetchPeaks(boxes, {
                signal: deadline.signal,
                request: peakbaggerRequest,
                checkpoint: cpu.checkpoint,
                onProgress,
            }));
            assertActive();
            diagnostics.mark('peakbagger.corridor');
            diagnostics.count('peakbagger.candidates', peaks.length);
            await onPhase('preparing-results');
            const allMatches = await Core.detectPeaksAsync(
                sanitized.segments,
                peaks,
                (sanitized.quality as { score?: number }).score,
                { checkpoint: cpu.checkpoint },
            );
            diagnostics.mark('local.matching');
            diagnostics.count('track.matches', allMatches.length);
            if (allMatches.length > CaptureLimits.MAX_CAPTURE_MATCHES) {
                throw PublicErrors.exception(
                    'capture-analysis-too-large',
                    `This route passes more than ${CaptureLimits.MAX_CAPTURE_MATCHES} summit candidates. Split the activity into a shorter track and try again.`,
                );
            }
            const visibleMatches = allMatches.filter(match => match.classification === 'strong' || match.classification === 'probable');
            const boundBelowBar = boundPid === null ? null
                : allMatches.find(match => match.id === Number(boundPid)
                && !visibleMatches.some(visible => visible.id === match.id)) || null;
            if (!visibleMatches.length && !boundBelowBar) {
                return {
                    status: 'no-matches',
                    trackSummary: { originalPointCount: pointCount, removedPrivateData: true }
                };
            }
            const trackPointLimit = Core.MAX_UPLOAD_POINTS - cleanWaypoints.length;
            if (trackPointLimit < 2) {
                throw PublicErrors.exception(
                    'too-many-waypoints',
                    `The GPX has ${cleanWaypoints.length} waypoints, leaving no room for a usable track within Peakbagger’s 3,000-point limit.`
                );
            }
            const anchorMatches = boundBelowBar ? [...visibleMatches, boundBelowBar] : visibleMatches;
            const reduced = await Core.reduceTrackAsync(
                sanitized.segments,
                anchorMatches,
                trackPointLimit,
                { checkpoint: cpu.checkpoint },
            );
            const uploadGpx = Core.serializeUploadGpx(reduced.segments, cleanWaypoints);
            const uploadGpxWithoutTimestamps = capturePreferences.removeGpxTimestamps
                ? Core.serializeUploadGpx(reduced.segments, cleanWaypoints, { includeTimestamps: false }) : null;
            await cpu.checkpoint();
            diagnostics.mark('local.reduction');
            const matches: CaptureMatch[] = [];
            for (const match of visibleMatches) {
                matches.push({
                    ...Core.publicMatch(match),
                    draftFields: Core.calculateDraftFields(sanitized.segments, match, metadata),
                });
                await cpu.checkpoint();
            }
            // A below-bar bound peak is still selectable on the ascent form. Keep
            // the start date whenever that fallback can turn the operation into a
            // multi-peak trip; prepareDraftOpening() remains the owner of whether
            // the user's eventual selection actually receives Trip Info.
            const tripName = capturePreferences.fillTripInfo
            && matches.length + (boundBelowBar ? 1 : 0) > 1
                ? Core.calculateTripDate(sanitized.segments, metadata)
                : '';
            const nightsOut = Core.calculateNightsOut(sanitized.segments, metadata);
            const dayStats = capturePreferences.fillAscentDetails
                ? Core.calculateDayStats(sanitized.segments, metadata)
                : [];
            await cpu.checkpoint();

            const boundFallback: CaptureMatch | null = boundBelowBar ? {
                ...Core.publicMatch(boundBelowBar),
                selected: false,
                closestApproachM: Math.round(boundBelowBar.encounter.distanceM),
                draftFields: Core.calculateDraftFields(sanitized.segments, boundBelowBar, metadata)
            } : null;

            await cpu.checkpoint();
            diagnostics.mark('local.derivation');
            return {
                status: 'ready',
                matches,
                boundFallback,
                trackSummary: {
                    originalPointCount: reduced.originalPointCount,
                    retainedPointCount: reduced.retainedPointCount,
                    retainedWaypointCount: cleanWaypoints.length,
                    maxDeviationM: reduced.maxDeviationM,
                    removedPrivateData: true,
                    breakCounts: sanitized.quality
                },
                tripName,
                nightsOut,
                dayStats,
                uploadGpx,
                uploadGpxWithoutTimestamps,
                reducedRoute: reduced.segments,
                reducedWaypoints: cleanWaypoints,
            };
        } catch (error) {
            deadline.abort();
            if (signal?.aborted) throw cancelledCaptureError();
            if (deadline.expired || Deadline.isTimeout(error)) {
                throw captureTimeoutError(error);
            }
            throw error;
        } finally {
            deadline.clear();
            signal?.removeEventListener('abort', cancel);
        }
    };

    const processCapture = async (
        tabId: number,
        expectedUrl: string | undefined,
        capturePreferences: CapturePreferences,
        generation: string,
        signal: AbortSignal | undefined,
        diagnostics: Diagnostics = newCaptureDiagnostics(),
    ) => {
        let peakbaggerPage: Awaited<ReturnType<typeof acquirePeakbaggerPage>> | null = null;
        let diagnosticOutcome = 'error';
        try {
            const expectedActivity = providerFromUrl(expectedUrl);
            if (!expectedActivity) {
                await failCaptureJob(
                    tabId,
                    generation,
                    'activity-changed',
                    captureErrorMessage('activity-changed'),
                );
                return;
            }
            const tab = await ext.tabs.get(tabId);
            const startingActivity = providerFromUrl(tab?.url);
            diagnostics.mark('activity.validation');
            if (!sameProviderActivity(startingActivity, expectedActivity)) {
                await failCaptureJob(
                    tabId,
                    generation,
                    'activity-changed',
                    captureErrorMessage('activity-changed'),
                );
                return;
            }

            if (!await updateCaptureJob(tabId, generation, { phase: 'waiting-provider', progress: null })) return;
            await injectProvider(tabId, generation, signal);
            diagnostics.mark('provider.injection');
            if (!await updateCaptureJob(tabId, generation, { phase: 'verifying-ownership' })) return;
            const ownership = await inspectProviderOwnership(
                tabId,
                expectedActivity,
                generation,
                signal,
            );
            diagnostics.mark('provider.ownership');
            const ownershipMatches = sameProviderActivity(ownership, expectedActivity);
            const ownershipChanged = ownership?.code === 'activity-changed'
                || (hasProviderActivity(ownership) && !ownershipMatches);
            if (!ownership || !ownership.ok || !ownershipMatches) {
                const code = ownershipChanged
                    ? 'activity-changed'
                    : (ownership?.code || 'capture-failed');
                await failCaptureJob(
                    tabId,
                    generation,
                    code,
                    captureErrorMessage(code),
                );
                return;
            }

            if (!await updateCaptureJob(tabId, generation, { phase: 'checking-peakbagger', progress: null })) return;
            await ensurePeakbaggerRequestsAllowed();
            peakbaggerPage = await acquirePeakbaggerPage(tab.windowId, generation, signal);
            const page = peakbaggerPage;
            const peakbaggerRequest: PeakbaggerRequest = (url, options) => schedulePeakbaggerRequest(
                page.request,
                url,
                options,
                {
                    recoveryTabId: page.tabId,
                    adoptForRecovery: page.adoptForRecovery,
                },
            );
            const cid = await peakbaggerPage.freshAccount()
                || await peakbaggerLogin({ request: peakbaggerRequest, signal });
            diagnostics.mark('peakbagger.account');
            if (!cid) {
                const recoveryTabId = await peakbaggerPage.adoptForRecovery();
                await failCaptureJob(
                    tabId,
                    generation,
                    'peakbagger-signed-out',
                    'Your Peakbagger login could not be verified. Open Peakbagger, confirm you’re signed in, then try again.',
                    { recoveryTabId },
                );
                return;
            }
            const currentTab = await ext.tabs.get(tabId);
            // (the account check above can outlast a navigation of the activity tab)
            const currentActivity = providerFromUrl(currentTab.url);
            if (!sameProviderActivity(currentActivity, expectedActivity)) {
                await failCaptureJob(
                    tabId,
                    generation,
                    'activity-changed',
                    captureErrorMessage('activity-changed'),
                );
                return;
            }

            if (!await updateCaptureJob(tabId, generation, { phase: 'exporting-gpx', progress: null })) return;
            const capture = await captureProvider(
                tabId,
                capturePreferences,
                generation,
                expectedActivity,
                signal,
                diagnostics.enabled,
            );
            diagnostics.mark('provider.capture');
            const pageDiagnostics = capture?.diagnostics as { durationsMs?: Record<string, number>; counts?: Record<string, number> } | undefined;
            for (const name of ['headers', 'body', 'parse', 'metadata']) {
                diagnostics.add(`provider.${name}`, pageDiagnostics?.durationsMs?.[name]);
            }
            for (const name of ['track-points', 'segments', 'waypoints']) {
                diagnostics.count(`provider.${name}`, pageDiagnostics?.counts?.[name]);
            }
            const captureMatches = sameProviderActivity(capture, expectedActivity);
            const captureChanged = capture?.code === 'activity-changed'
                || (hasProviderActivity(capture) && !captureMatches);
            if (!capture || !capture.ok || !captureMatches) {
                if (capture?.code === 'no-gps-data' && captureMatches) {
                    await finishCaptureWithoutGps(
                        tabId,
                        generation,
                        captureErrorMessage('no-gps-data'),
                    );
                    diagnostics.mark('storage.publish');
                    diagnosticOutcome = 'no-gps';
                    return;
                }
                const code = captureChanged ? 'activity-changed' : (capture?.code || 'capture-failed');
                await failCaptureJob(
                    tabId,
                    generation,
                    code,
                    code === 'gpx-too-large'
                        ? CaptureLimits.gpxLimitMessage()
                        : captureErrorMessage(code),
                    { retryAt: capture?.retryAt },
                );
                return;
            }

            if (!await updateCaptureJob(tabId, generation, { phase: 'processing-track', progress: null })) return;
            await setBadge(tabId, '');
            let progressBucket = 0;
            const reportProgress = async (progress: { completed: number; total: number }) => {
                const completed = Number(progress?.completed);
                const total = Number(progress?.total);
                if (!Number.isInteger(completed) || !Number.isInteger(total)
                    || total < 1 || total > CaptureLimits.MAX_CORRIDOR_BOXES
                    || completed < 1 || completed > total) return;
                const bucket = completed === total ? 10 : Math.floor(completed * 10 / total);
                if (bucket <= progressBucket) return;
                progressBucket = bucket;
                await updateCaptureJob(tabId, generation, {
                    phase: 'searching-summits',
                    progress: { completed, total },
                });
            };
            const analysis = await analyzeTrack({
                segments: capture.segments,
                waypoints: capture.waypoints,
                metadata: capture.metadata,
                capturePreferences,
                signal,
                peakbaggerRequest,
                diagnostics,
                onPhase: (phase: string, progress: { completed: number; total: number } | null = null) => updateCaptureJob(
                    tabId,
                    generation,
                    { phase, progress },
                ),
                onProgress: reportProgress,
            });
            if (analysis.status === 'no-gps') {
                await finishCaptureWithoutGps(tabId, generation, analysis.message);
                diagnostics.mark('storage.publish');
                diagnosticOutcome = 'no-gps';
                return;
            }
            if (analysis.status === 'no-matches') {
                await updateCaptureJobWithoutPayload(tabId, generation, {
                    phase: 'no-matches',
                    matches: [],
                    selectedIds: [],
                    trackSummary: analysis.trackSummary,
                    error: null,
                    expiresAt: now() + JOB_TTL_MS
                });
                diagnostics.mark('storage.publish');
                diagnosticOutcome = 'no-matches';
                return;
            }

            await installCapturePayload(tabId, generation, analysis.uploadGpx, {
                phase: 'ready',
                cid,
                provider: capture.provider,
                activityId: capture.activityId,
                matches: analysis.matches,
                selectedIds: (analysis.matches as CaptureMatch[]).filter(match => match.selected).map(match => match.id),
                trackSummary: analysis.trackSummary,
                tripName: analysis.tripName,
                nightsOut: analysis.nightsOut,
                dayStats: analysis.dayStats,
                error: null,
                expiresAt: now() + JOB_TTL_MS
            }, analysis.uploadGpxWithoutTimestamps);
            diagnostics.mark('storage.publish');
            diagnosticOutcome = 'ready';
        } catch (error) {
            // Cancellation owners delete or replace the generation separately.
            // Never turn their intentional abort into a durable error record;
            // source-tab cleanup is detached and may still be waiting on
            // storage when this non-abortable browser call loses its race.
            if (signal?.aborted) return;
            const failure = publicFailure('activity capture', error, UNEXPECTED_CAPTURE_ERROR);
            await failCaptureJob(tabId, generation, failure.code, failure.message, {
                retryAt: (error as WorkerError)?.retryAt,
                recoveryTabId: (error as WorkerError)?.recoveryTabId,
            });
            diagnostics.mark('storage.failure');
        } finally {
            diagnostics.finish(signal?.aborted ? 'cancelled' : diagnosticOutcome);
            if (peakbaggerPage) {
                try { await peakbaggerPage.release(); }
                catch (error) { console.error('Better Peakbagger: temporary request tab cleanup failed', error); }
            }
            if (processes.get(tabId)?.generation === generation) processes.delete(tabId);
        }
    };

    type Admission =
        | { kind: 'cancelled' }
        | { kind: 'complete'; value: unknown }
        | { kind: 'wait'; process: { promise: Promise<unknown> } | undefined; activity: { provider: string; activityId: string }; capturePreferences: CapturePreferences }
        | { kind: 'started'; job: CaptureJob; process: Promise<unknown>; signal: AbortSignal | undefined };
    const serializeCaptureAdmission = <Result>(tabId: number, admit: () => Promise<Result>): Promise<Result> => {
        const previous = captureAdmissions.get(tabId) || Promise.resolve();
        const operation: Promise<Result> = previous.catch(() => {}).then(admit);
        captureAdmissions.set(tabId, operation);
        return operation.finally(() => {
            if (captureAdmissions.get(tabId) === operation) captureAdmissions.delete(tabId);
        });
    };

    const admitCapture = async (message: WorkerMessage, tabId: number, admissionEpoch: number | undefined): Promise<Admission> => {
        const diagnostics = newCaptureDiagnostics();
        const cancelled = () => captureCancellationEpochs.get(tabId) !== admissionEpoch;
        const cancelledAdmission = (): Admission => {
            diagnostics.finish('cancelled');
            return { kind: 'cancelled' };
        };
        const tab = await ext.tabs.get(tabId);
        diagnostics.mark('admission.active-tab');
        if (cancelled()) return cancelledAdmission();
        const activity = providerFromUrl(tab.url) as { provider: string; activityId: string } | null;
        if (!activity) {
            await setBadge(tabId, '');
            if (cancelled()) return cancelledAdmission();
            diagnostics.mark('admission.unsupported');
            diagnostics.finish('unsupported');
            return {
                kind: 'complete',
                value: {
                    phase: 'error',
                    error: { code: 'unsupported', message: captureErrorMessage('unsupported') },
                },
            };
        }
        let recapture = false;
        if (activity.provider === 'garmin' && globalThis.indexedDB) {
            const current = (await readMap<CaptureJob>(JOBS_KEY))[tabId];
            const ownJob = isFresh(current) && sameProviderActivity(current, activity) ? current : null;
            // A retry in this tab continues the choice already made for it, but
            // an ascent saved since then needs a new one.
            recapture = message.recapture === true
                || (ownJob?.recapture === true && !ownJob.savedPeakIds?.length);
            // Only a job that will be reused may answer for its own receipt.
            const reusedId = !message.force && ownJob && CapturePhases.isReusable(ownJob.phase) ? ownJob.id : undefined;
            const blocked = await garminImports.captureBlocked(activity.activityId, reusedId);
            if (blocked === 'inbox') {
                return { kind: 'complete', value: { phase: 'error', error: {
                    code: 'garmin-inbox-activity', message: 'This Garmin activity is already in your activity inbox. Review its drafts there. If you already saved its ascents, choose Mark activity done there before capturing it again.',
                } } };
            }
            if (blocked === 'history' && !recapture) {
                return { kind: 'complete', value: { phase: 'error', error: {
                    code: 'garmin-history-activity', message: 'You already finished or dismissed this activity. Capture it again only if its ascents are missing from Peakbagger. Saving an ascent you still have creates a duplicate.',
                } } };
            }
        }
        let capturePreferences: CapturePreferences;
        try {
            capturePreferences = await readCapturePreferences();
            diagnostics.mark('admission.settings');
        } catch (error) {
            diagnostics.finish('error');
            throw error;
        }
        if (cancelled()) return cancelledAdmission();
        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        diagnostics.mark('admission.jobs');
        if (cancelled()) return cancelledAdmission();
        const current = jobs[tabId];
        const sameActivity = current && current.provider === activity.provider && current.activityId === activity.activityId;
        if (processes.has(tabId)) {
            diagnostics.finish('joined');
            return { kind: 'wait', process: processes.get(tabId), activity, capturePreferences };
        }
        const retryAt = Number(current?.error?.retryAt);
        const activeCooldown = current?.phase === 'error'
            && (current.error?.code === 'provider-rate-limited' || current.error?.code === 'rate-limit')
            && Number.isFinite(retryAt) && retryAt >= now();
        if (sameActivity && activeCooldown) {
            diagnostics.finish('cooldown');
            return { kind: 'complete', value: publicJob(current) };
        }
        if (!message.force && sameActivity && sameCapturePreferences(current.capturePreferences, capturePreferences)
            && current.expiresAt > now() && CapturePhases.isReusable(current.phase)) {
            diagnostics.finish('reused');
            return { kind: 'complete', value: publicJob(current) };
        }
        await setBadge(tabId, '');
        if (cancelled()) return cancelledAdmission();

        const job: CaptureJob = {
            id: makeId(),
            sourceTabId: tabId,
            provider: activity.provider,
            activityId: activity.activityId,
            phase: 'validating-activity',
            matches: [],
            selectedIds: [],
            capturePreferences,
            ...(recapture ? { recapture } : {}),
            createdAt: now(),
            updatedAt: now(),
            expiresAt: now() + JOB_TTL_MS,
            error: null
        };
        abortOwnedWork(tabId);
        invalidateLifecycle(tabId);
        await serializeLifecycle(tabId, () => installLifecycleJob(job));
        diagnostics.mark('admission.storage');
        if (cancelled()) {
            await mutateMap(JOBS_KEY, (map: JobMap) => {
                if (map[tabId]?.id === job.id) delete map[tabId];
            });
            return cancelledAdmission();
        }
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const process = processCapture(
            tabId,
            tab.url,
            capturePreferences,
            job.id,
            controller?.signal,
            diagnostics,
        );
        processes.set(tabId, { generation: job.id, promise: process, controller });
        return { kind: 'started', job, process, signal: controller?.signal };
    };

    const startCapture = async (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        while (true) {
            const admissionEpoch = captureCancellationEpochs.get(tabId);
            const admission = await serializeCaptureAdmission(
                tabId,
                () => admitCapture(message, tabId, admissionEpoch),
            );
            if (admission.kind === 'cancelled') return null;
            if (admission.kind === 'complete') return admission.value;
            if (admission.kind === 'wait') {
                await admission.process!.promise;
                const completed = (await readMap<CaptureJob>(JOBS_KEY))[tabId];
                const completedSameActivity = completed
                    && completed.provider === admission.activity.provider
                    && completed.activityId === admission.activity.activityId;
                if (completedSameActivity
                    && sameCapturePreferences(completed.capturePreferences, admission.capturePreferences)) {
                    return publicJob(completed);
                }
                continue;
            }

            await admission.process;
            if (admission.signal?.aborted) return null;
            const completed = (await readMap<CaptureJob>(JOBS_KEY))[tabId];
            return completed?.id === admission.job.id ? publicJob(completed) : null;
        }
    };

    const clearCaptureTransaction = async (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId)) {
            throw PublicErrors.exception('invalid-tab', 'Activity tab identity is unavailable.');
        }
        if (processes.has(tabId)) {
            throw PublicErrors.exception(
                'capture-busy',
                'Wait for the current capture to finish before discarding it.'
            );
        }
        const tab = await ext.tabs.get(tabId);
        const activity = providerFromUrl(tab.url) as { provider: string; activityId: string } | null;
        if (!activity) {
            throw PublicErrors.exception(
                'activity-changed',
                'Open the captured Garmin or Strava activity before discarding it.'
            );
        }

        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        const job = jobs[tabId];
        if (!job) return { ok: true, removedGpx: false, removedDraftCount: 0 };
        if (job.provider !== activity.provider || job.activityId !== activity.activityId) {
            throw PublicErrors.exception(
                'activity-changed',
                'The cached capture belongs to a different activity. Reopen the popup and try again.'
            );
        }

        let removedGpx = false;
        let removedPayloadKey: string | null = null;
        await mutateMap(JOBS_KEY, (map: JobMap) => {
            const current = map[tabId];
            if (!current || current.id !== job.id) return;
            removedPayloadKey = referencedPayloadKey(current);
            removedGpx = !!removedPayloadKey;
            delete map[tabId];
        });
        await removePayloadKeys(removedPayloadKey);
        const removedDrafts = await mutateMap(DRAFTS_KEY, (drafts: DraftMap) => {
            const records = Object.values(drafts).filter(draft => draft.jobId === job.id);
            records.forEach(draft => { delete drafts[draft.tabId as number]; });
            return records;
        });
        await Promise.all(removedDrafts.filter(draftNeedsDisconnectNotice).map(async draft => {
            try {
                await ext.tabs.sendMessage?.(draft.tabId as number, { type: 'DRAFT_CLEARED' });
            } catch (_error) {
                // Closed or still-loading draft tabs need no further cleanup.
            }
        }));
        await setBadge(tabId, '');
        return { ok: true, removedGpx, removedDraftCount: removedDrafts.length };
    };

    const clearCapture = (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId)) return clearCaptureTransaction(message);
        abortOwnedWork(tabId);
        invalidateLifecycle(tabId);
        return serializeLifecycle(tabId, () => clearCaptureTransaction(message));
    };

    const abortOwnedWork = (tabId: number, generation: string | null = null) => {
        const provider = processes.get(tabId);
        if (provider && (generation === null || provider.generation === generation)) {
            requestProviderCancellation(tabId, provider.generation);
            provider.controller?.abort();
        }
        const local = localAnalysisOwners.get(tabId);
        if (local && (generation === null || local.generation === generation)) local.controller?.abort();
    };

    const cancelAdmittedCapture = async (tabId: number, cancelledAdmission: boolean) => {
        let cancelled = cancelledAdmission;
        let current: CaptureJob | null = null as CaptureJob | null;
        let removedPayloadKey: string | null = null;
        await mutateMap(JOBS_KEY, (jobs: JobMap) => {
            current = jobs[tabId] || null;
            if (!current || CapturePhases.isTerminal(current.phase)) return;
            removedPayloadKey = referencedPayloadKey(current);
            delete jobs[tabId];
            cancelled = true;
        });
        await removePayloadKeys(removedPayloadKey);
        if (cancelled && current) {
            const process = processes.get(tabId);
            abortOwnedWork(tabId, current.id);
            if (process?.generation === current!.id) processes.delete(tabId);
        }
        if (cancelled) await setBadge(tabId, '');
        return { ok: cancelled, cancelled, job: cancelled ? null : publicJob(current) };
    };

    const cancelCapture = (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId)) {
            throw PublicErrors.exception('invalid-tab', 'Activity tab identity is unavailable.');
        }
        const cancelledAdmission = captureAdmissions.has(tabId) && !processes.has(tabId);
        captureCancellationEpochs.set(tabId, (captureCancellationEpochs.get(tabId) || 0) + 1);
        return serializeCaptureAdmission(
            tabId,
            () => cancelAdmittedCapture(tabId, cancelledAdmission),
        );
    };

    // The selection that produced the open draft tabs is the one that matters.
    // Once drafts exist for the job, a selection write can never take effect —
    // openDrafts() reuses those tabs — so refuse it at the route rather than
    // storing a change the popup would then misreport as actionable.
    const SELECTION_LOCKED_PHASES = new Set(['opening', 'opened', 'previewed']);

    const updateSelectionTransaction = async (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        const current = (await readMap<CaptureJob>(JOBS_KEY))[tabId];
        if (isFresh(current) && SELECTION_LOCKED_PHASES.has(current!.phase)) return current;
        return applySelection(message);
    };

    const updateSelection = (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        return serializeLifecycle(tabId, () => updateSelectionTransaction(message));
    };

    // openDrafts() re-opens a job whose draft tabs were all closed, so the
    // mutation itself stays reachable in phase 'opened'; only the route locks.
    const applySelection = async (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        return mutateMap(JOBS_KEY, (jobs: JobMap) => {
            const job = jobs[tabId];
            if (!isFresh(job) || (job.phase !== 'ready' && job.phase !== 'opened')) return null;
            const allowed = new Set(job.matches.map(match => String(match.id)));
            job.selectedIds = [...new Set(((message.selectedIds || []) as unknown[]).map(String))]
                .filter(id => allowed.has(id))
                .map(Number);
            job.updatedAt = now();
            return job;
        });
    };

    const beginDraftOpening = (message: WorkerMessage, expectedJobId: string) => {
        const tabId = Number(message.tabId);
        const openingId = makeId();
        return mutateMap(JOBS_KEY, (jobs: JobMap) => {
            const job = jobs[tabId];
            if (!isFresh(job) || job.id !== expectedJobId
                || (job.phase !== 'ready' && job.phase !== 'opened' && job.phase !== 'previewed')) return null;
            if (job.phase === 'ready') {
                if (job.provider !== 'upload') job.includeTimestampsOnce = message.includeTimestampsOnce === true;
                const allowed = new Set(job.matches.map(match => String(match.id)));
                job.selectedIds = [...new Set(((message.selectedIds || []) as unknown[]).map(String))]
                    .filter(id => allowed.has(id))
                    .map(Number);
            }
            job.phase = 'opening';
            job.openingId = openingId;
            job.updatedAt = now();
            return { job: structuredClone(job), openingId };
        });
    };

    const prepareDraftOpening = (job: CaptureJob, matches: CaptureMatch[], sourceTabId: number) => {
        const selection = Core.prepareDraftSelection(matches) as unknown as {
            matches: CaptureMatch[]; confidenceOrdered: CaptureMatch[]; sequenceById: Map<string, number>; fallbackTripName: string;
            [field: string]: unknown;
        };
        const useTripInfo = job.capturePreferences?.fillTripInfo && selection.matches.length > 1;
        const useWildernessNights = job.capturePreferences?.fillWildernessNights
            && Number.isInteger(job.nightsOut) && (job.nightsOut as number) > 0;
        const makeDraft = (match: CaptureMatch, {
            tabId,
            previewOrder,
            focusOnReady,
            preserveExistingFields = false,
        }: { tabId: number; previewOrder: number; focusOnReady: boolean; preserveExistingFields?: boolean }): DraftRecord => ({
            tabId,
            jobId: job.id,
            openingId: job.openingId,
            sourceTabId,
            pid: match.id,
            cid: job.cid as string,
            classification: match.classification,
            confidence: match.confidence,
            suffix: match.draftFields.suffix,
            tripInfo: useTripInfo ? {
                sequence: selection.sequenceById.get(String(match.id)),
                name: job.tripName || selection.fallbackTripName,
                nightsOut: Number.isInteger(job.nightsOut) ? job.nightsOut : null
            } : null,
            wildernessNightsOut: useWildernessNights ? job.nightsOut : null,
            previewOrder,
            previewStarted: false,
            applyLease: null,
            complete: false,
            waitForSave: !!job.inboxActivityId || (!!globalThis.indexedDB && job.provider === 'garmin') || selection.matches.length > 1,
            saved: false,
            dayStatsPending: false,
            focusOnReady,
            preserveExistingFields,
            expiresAt: now() + JOB_TTL_MS
        });
        return { ...selection, makeDraft };
    };

    const lifecycleEpoch = (tabId: number) => lifecycleEpochs.get(tabId) || 0;
    const invalidateLifecycle = (tabId: number) => {
        lifecycleEpochs.set(tabId, lifecycleEpoch(tabId) + 1);
    };
    const serializeLifecycle = <Result>(tabId: number, operation: () => Result | Promise<Result>): Promise<Result> => {
        const previous = lifecycleQueues.get(tabId) || Promise.resolve();
        const current: Promise<Result> = previous.catch(() => {}).then(operation);
        lifecycleQueues.set(tabId, current);
        return current.finally(() => {
            if (lifecycleQueues.get(tabId) === current) lifecycleQueues.delete(tabId);
        });
    };
    const installLifecycleJob = (job: CaptureJob) => {
        return enqueueMutation(CAPTURE_MUTATION_QUEUE, async () => {
            const [jobs, drafts] = await Promise.all([readMap<CaptureJob>(JOBS_KEY), readMap<DraftRecord>(DRAFTS_KEY)]);
            const replacedPayloadKey = referencedPayloadKey(jobs[job.sourceTabId as number]);
            const disconnectedDraftTabIds: number[] = [];
            let draftsChanged = false;
            Object.entries(drafts).forEach(([draftTabId, draft]) => {
                if (Number(draft.sourceTabId) === Number(job.sourceTabId) && draft.jobId !== job.id) {
                    delete drafts[draftTabId];
                    draftsChanged = true;
                    if (draftNeedsDisconnectNotice(draft)) disconnectedDraftTabIds.push(Number(draftTabId));
                }
            });
            jobs[job.sourceTabId as number] = job;
            const patch: Record<string, unknown> = { [JOBS_KEY]: jobs };
            if (draftsChanged) patch[DRAFTS_KEY] = drafts;
            await storage().set(patch);
            await removePayloadKeys(replacedPayloadKey);
            await Promise.all(disconnectedDraftTabIds.map(async draftTabId => {
                try {
                    await ext.tabs.sendMessage?.(draftTabId, { type: 'DRAFT_CLEARED' });
                } catch (_error) {
                    // Closed or still-loading draft tabs already lost their
                    // page transaction and need no further cleanup.
                }
            }));
        });
    };

    const sameDraftIdentity = (left: Partial<DraftRecord> | null | undefined, right: Partial<DraftRecord> | null | undefined) => !!left && !!right
        && Number(left.tabId) === Number(right.tabId)
        && left.jobId === right.jobId
        && left.openingId === right.openingId
        && String(left.pid) === String(right.pid)
        && String(left.cid) === String(right.cid);

    const createDraftOpeningTransaction = ({ jobTabId, priorJob, openingId, epoch }: { jobTabId: number; priorJob: CaptureJob; openingId: string; epoch: number }) => {
        const createdTabIds: number[] = [];
        const draftWrites = new Map<string, { previous: DraftRecord | null; installed: DraftRecord }>();

        const isCurrent = async () => {
            if (lifecycleEpoch(jobTabId) !== epoch) return false;
            const current = (await readMap<CaptureJob>(JOBS_KEY))[jobTabId];
            return current?.id === priorJob?.id && current.openingId === openingId
                && (current.phase === 'opening' || current.phase === 'opened' || current.phase === 'previewed');
        };
        const assertCurrent = async () => {
            if (await isCurrent()) return;
            throw PublicErrors.exception(
                'draft-open-cancelled',
                'Draft opening was cancelled because the capture changed.',
            );
        };
        const prepareFinish = (patch: Partial<CaptureJob>) => mutateMap(JOBS_KEY, (jobs: JobMap) => {
            const current = jobs[jobTabId];
            if (lifecycleEpoch(jobTabId) !== epoch || current?.id !== priorJob?.id
                || current.openingId !== openingId || current.phase !== 'opening') return null;
            jobs[jobTabId] = {
                ...current,
                ...patch,
                updatedAt: now(),
            };
            return jobs[jobTabId];
        });
        const finalize = () => mutateLifecycleMaps((jobs: JobMap, drafts: DraftMap) => {
            const current = jobs[jobTabId];
            if (lifecycleEpoch(jobTabId) !== epoch || current?.id !== priorJob?.id
                || current.openingId !== openingId
                || (current.phase !== 'opened' && current.phase !== 'previewed')) return null;
            const next: CaptureJob = { ...current, updatedAt: now() };
            delete next.openingId;
            jobs[jobTabId] = next;
            Object.values(drafts).forEach(draft => {
                if (draft.jobId === priorJob.id && draft.openingId === openingId) delete draft.openingId;
            });
            return next;
        });
        const finish = async (patch: Partial<CaptureJob>) => {
            const prepared = await prepareFinish(patch);
            if (!prepared) return null;
            return finalize();
        };

        const trackTab = (tabId: number) => {
            createdTabIds.push(tabId);
        };
        const writeDraft = (draft: DraftRecord) => mutateMap(DRAFTS_KEY, (drafts: DraftMap) => {
            const key = String(draft.tabId);
            if (!draftWrites.has(key)) {
                draftWrites.set(key, {
                    previous: drafts[key] ? structuredClone(drafts[key]) : null,
                    installed: draft,
                });
            } else {
                draftWrites.get(key)!.installed = draft;
            }
            drafts[key] = draft;
        });
        const rollback = async (cause: unknown) => {
            const closeResults = await Promise.allSettled(createdTabIds.map(tabId =>
                Promise.resolve().then(() => ext.tabs.remove(tabId))));
            closeResults.forEach((result, index) => {
                if (result.status === 'rejected') {
                    console.error(`Better Peakbagger: failed to close rolled-back draft tab ${createdTabIds[index]}`, result.reason);
                }
            });
            try {
                await mutateLifecycleMaps((jobs: JobMap, drafts: DraftMap) => {
                    draftWrites.forEach(({ previous, installed }, key) => {
                        if (!sameDraftIdentity(drafts[key], installed)) return;
                        if (previous) drafts[key] = previous;
                        else delete drafts[key];
                    });
                    const current = jobs[jobTabId];
                    if (current?.id === priorJob?.id && current.openingId === openingId) {
                        jobs[jobTabId] = structuredClone(priorJob);
                    }
                });
            } catch (rollbackError) {
                console.error('Better Peakbagger: draft-opening state rollback failed', rollbackError);
            }
            console.error('Better Peakbagger: draft opening failed', cause);
        };

        return { trackTab, writeDraft, assertCurrent, prepareFinish, finalize, finish, rollback };
    };

    const SAVE_RECOVERY_MESSAGE = 'A previous summit left its ascent form before its saved GPX and trip were checked. Review that ascent before starting a new capture.';
    const draftNeedsSaveVerification = (draft: DraftRecord) => draft.waitForSave && !draft.saved
        && (draft.previewStarted || draft.complete);

    const draftTabMatches = (tab: Tab | undefined, draft: DraftRecord) => {
        if (!tab || tab.pendingUrl || typeof tab.url !== 'string') return false;
        try {
            const url = new URL(tab.url);
            return isPeakbaggerSenderUrl(tab.url)
                && url.protocol === 'https:'
                && /^\/climber\/ascentedit\.aspx$/i.test(url.pathname)
                && url.searchParams.size === 2
                && url.searchParams.get('pid') === String(draft.pid)
                && url.searchParams.get('cid') === String(draft.cid);
        } catch {
            return false;
        }
    };

    // Whether any of these jobs still has an unsaved draft form on screen. The
    // job's phase cannot answer this: it outlives a saved, closed or navigated
    // draft tab for as long as the page that started the capture stays open.
    const hasOpenDrafts = async (jobs: CaptureJob[], drafts: DraftMap) => {
        for (const job of jobs) {
            // Tabs being created have no form URL to recognize yet. A worker
            // that stopped mid-opening leaves the phase but no running operation.
            if (job.phase === 'opening' && lifecycleQueues.has(job.sourceTabId as number)) return true;
            for (const draft of Object.values(drafts)) {
                if (draft.jobId !== job.id || draft.saved || !isFresh(draft)) continue;
                try {
                    const tab = await ext.tabs.get(draft.tabId as number);
                    // A new tab can still show the packaged holding page, with
                    // no pendingUrl to say that its form is on the way.
                    if (tab.url === ext.runtime.getURL('capture/draft-tab.html')) return true;
                    if ([tab.url, tab.pendingUrl].some(url => !!url
                        && draftTabMatches({ ...tab, url, pendingUrl: undefined }, draft))) return true;
                } catch { /* The draft tab was closed. */ }
            }
        }
        return false;
    };

    const inspectRecordedDrafts = async (jobId: string, drafts: DraftMap) => {
        const live: DraftRecord[] = [];
        const stale: DraftRecord[] = [];
        for (const draft of Object.values(drafts).filter(candidate => candidate.jobId === jobId)) {
            if (!isFresh(draft)) {
                stale.push(draft);
                continue;
            }
            try {
                const tab = await ext.tabs.get(draft.tabId as number);
                (draftTabMatches(tab, draft) ? live : stale).push(draft);
            } catch {
                stale.push(draft);
            }
        }
        // Keep uncertain saves available for review; replacing their forms
        // could duplicate an ascent and create another trip.
        const saveRecoveryRequired = stale.some(draftNeedsSaveVerification);
        if (stale.length && !saveRecoveryRequired) {
            await mutateMap(DRAFTS_KEY, (current: DraftMap) => {
                stale.forEach(draft => {
                    if (sameDraftIdentity(current[draft.tabId as number], draft)) delete current[draft.tabId as number];
                });
            });
        }
        return { live, stale, saveRecoveryRequired };
    };

    type DraftTransaction = ReturnType<typeof createDraftOpeningTransaction>;
    const waitForDraftTabReady = async (tabId: number, transaction: DraftTransaction) => {
        const expiresAt = now() + DRAFT_TAB_READY_TIMEOUT_MS;
        const timeoutError = (cause?: unknown) => new Error('The new draft tab did not finish opening.', { cause });
        let onUpdated!: (updatedTabId: number, changeInfo: { status?: string }, tab: Tab) => void;
        let pollTimer: ReturnType<typeof setTimeout> | null = null;
        const completed = new Promise<Tab>(resolve => {
            onUpdated = (updatedTabId, changeInfo, tab) => {
                if (updatedTabId === tabId && changeInfo.status === 'complete') resolve(tab);
            };
        });
        ext.tabs.onUpdated.addListener(onUpdated);
        try {
            while (true) {
                await transaction.assertCurrent();
                const remaining = expiresAt - now();
                if (remaining <= 0) throw timeoutError();
                const tab = await runBrowserOperation({
                    operation: () => Promise.race([ext.tabs.get(tabId), completed]),
                    timeoutMs: remaining,
                    timeoutError,
                });
                if (now() >= expiresAt) throw timeoutError();
                if (!tab) throw new Error('The new draft tab closed before it was ready.');
                if (tab.status === 'complete') return;
                // A worker timer can wake much later than requested. Browser
                // completion must wake the wait as soon as the document loads.
                await Promise.race([completed, new Promise(resolve => {
                    pollTimer = globalThis.setTimeout(resolve, 50);
                })]);
                globalThis.clearTimeout(pollTimer as unknown as ReturnType<typeof setTimeout>);
                pollTimer = null;
            }
        } finally {
            ext.tabs.onUpdated.removeListener(onUpdated);
            if (pollTimer !== null) globalThis.clearTimeout(pollTimer);
        }
    };

    const openNewDraftTabs = async ({
        sourceTabId,
        matches,
        makeDraft,
        transaction,
        startOrder = 0,
        focusFirst = false,
        onBeforeNavigate = null,
    }: {
        sourceTabId: number; matches: CaptureMatch[]; transaction: DraftTransaction;
        makeDraft: ReturnType<typeof prepareDraftOpening>['makeDraft'];
        startOrder?: number; focusFirst?: boolean;
        onBeforeNavigate?: ((opened: { created: DraftRecord[]; groupWarning: boolean | null }) => unknown) | null;
    }) => {
        const sourceTab = await ext.tabs.get(sourceTabId);
        await transaction.assertCurrent();
        const created: DraftRecord[] = [];
        for (let index = 0; index < matches.length; index++) {
            const match = matches[index];
            const tab = await ext.tabs.create({ url: ext.runtime.getURL('capture/draft-tab.html'), active: false, windowId: sourceTab.windowId });
            transaction.trackTab(tab.id as number);
            await transaction.assertCurrent();
            const draft = makeDraft(match, {
                tabId: tab.id as number,
                previewOrder: startOrder + index,
                focusOnReady: focusFirst && index === 0,
            });
            await transaction.writeDraft(draft);
            // Use a real packaged document: Chromium may leave an initial
            // about:blank provisional, with no reliable load-complete signal.
            await waitForDraftTabReady(tab.id as number, transaction);
            await transaction.assertCurrent();
            created.push(draft);
        }

        let groupWarning: boolean | null = null;
        if (created.length) {
            try {
                const groupId = await ext.tabs.group({
                    tabIds: created.map(draft => draft.tabId as number) as [number, ...number[]],
                    createProperties: { windowId: sourceTab.windowId }
                });
                await ext.tabGroups.update(groupId, { title: 'Peak Drafts', color: 'green', collapsed: false });
            } catch (error) {
                // Grouping is cosmetic, and the exception text is browser
                // internals. Flag it so each surface can say so in its own
                // plain copy, and keep the cause in the log for diagnosis.
                groupWarning = true;
                console.warn('Better Peakbagger: tab grouping failed', error);
            }
            await transaction.assertCurrent();
        }
        if (onBeforeNavigate) await onBeforeNavigate({ created, groupWarning });
        await transaction.assertCurrent();
        await Promise.all(created.map(draft => ext.tabs.update(draft.tabId as number, {
            url: `${PEAKBAGGER_ORIGIN}/climber/ascentedit.aspx?pid=${draft.pid}&cid=${draft.cid}`,
            active: false
        })));
        await transaction.assertCurrent();
        return { created, groupWarning };
    };

    const focusReviewDraft = async (ordered: DraftRecord[], transaction: DraftTransaction) => {
        for (const draft of ordered) {
            await ext.tabs.update(draft.tabId as number, { active: false });
            await transaction.assertCurrent();
        }
        // Save confirmations may remain on the original form URL.
        const target = ordered.find(draft => !draft.saved) ?? ordered[0];
        await ext.tabs.update(target.tabId as number, { active: true });
        await transaction.assertCurrent();
    };

    const openDraftsTransaction = async (message: WorkerMessage, tabId: number) => {
        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        const existingJob = jobs[tabId];
        if (!isFresh(existingJob)) {
            throw PublicErrors.exception(
                'job-expired',
                'Capture results are no longer available. Capture the activity again.'
            );
        }
        if (existingJob!.saveRecoveryRequired) {
            throw PublicErrors.exception('draft-save-unverified', SAVE_RECOVERY_MESSAGE);
        }
        const epoch = lifecycleEpoch(tabId);
        const started = await beginDraftOpening(message, existingJob!.id);
        if (!started) {
            throw PublicErrors.exception(
                'job-expired',
                'Capture results are no longer available. Capture the activity again.'
            );
        }
        const job = started.job;
        const transaction = createDraftOpeningTransaction({
            jobTabId: tabId,
            priorJob: existingJob!,
            openingId: started.openingId,
            epoch,
        });
        let payloadMissing = false;
        let saveRecoveryRequired = false;
        try {
            if (!isFresh(job)) {
                throw PublicErrors.exception(
                    'job-expired',
                    'Capture results are no longer available. Capture the activity again.'
                );
            }
            const existingDrafts = await readMap<DraftRecord>(DRAFTS_KEY);
            await transaction.assertCurrent();
            const inspected = await inspectRecordedDrafts(job.id, existingDrafts);
            await transaction.assertCurrent();
            if (inspected.saveRecoveryRequired) {
                saveRecoveryRequired = true;
                throw PublicErrors.exception('draft-save-unverified', SAVE_RECOVERY_MESSAGE);
            }
            const existingForJob = inspected.live
                .sort((a, b) => (b.confidence as number) - (a.confidence as number));
            if (existingForJob.length && !inspected.stale.length) {
                await focusReviewDraft(existingForJob, transaction);
                const opened = await transaction.finish({
                    phase: existingJob!.phase === 'previewed' ? 'previewed' : 'opened',
                    openedDraftTabIds: existingForJob.map(draft => draft.tabId),
                    groupWarning: job.groupWarning || null,
                });
                if (!opened) await transaction.assertCurrent();
                return {
                    tabIds: existingForJob.map(draft => draft.tabId),
                    reused: true,
                    job: publicJob(opened)
                };
            }
            if (await timestampsTurnedOn(job)) {
                throw PublicErrors.exception('capture-timestamps-changed', TIMESTAMPS_TURNED_ON_MESSAGE);
            }
            if (!await readCapturePayload(job)) {
                payloadMissing = true;
                throw PublicErrors.exception(
                    'job-expired',
                    'Capture results are no longer available. Capture the activity again.'
                );
            }
            const opening = prepareDraftOpening(
                job,
                job.matches.filter(match => job.selectedIds.includes(match.id)),
                tabId
            );
            if (!opening.matches.length) {
                throw PublicErrors.exception('no-selection', 'Select at least one detected peak.');
            }
            let alreadySaved: number[] = [];
            if (job.provider === 'garmin' && !job.inboxActivityId && globalThis.indexedDB) {
                // Another tab's capture of this activity may still have open,
                // unsaved drafts; a second set would let both be saved.
                const otherOpen = await hasOpenDrafts(Object.values(await readMap<CaptureJob>(JOBS_KEY))
                    .filter(other => other.id !== job.id && sameProviderActivity(other, job)), existingDrafts);
                if (otherOpen) {
                    throw PublicErrors.exception('garmin-capture-open',
                        'Drafts for this activity are already open from another tab. Finish or close them first.');
                }
                try {
                    alreadySaved = await garminImports.reserveCapture(job as Parameters<typeof garminImports.reserveCapture>[0]);
                } catch (error) {
                    // The inbox can finish this activity between capture and opening.
                    throw error instanceof GarminError ? PublicErrors.exception(error.code, error.message) : error;
                }
            }

            const liveByPeak = new Map(existingForJob.map(draft => [String(draft.pid), draft]));
            // Peaks a taken-over receipt already records as saved are not offered again.
            const savedPeaks = new Set([...(job.savedPeakIds || []), ...alreadySaved]);
            const missing = opening.confidenceOrdered.filter(match => !liveByPeak.has(String(match.id))
                && !savedPeaks.has(match.id));
            if (alreadySaved.length && !missing.length && !existingForJob.length) {
                throw PublicErrors.exception('garmin-history-activity',
                    'You already saved every ascent you selected. Capture this activity again only if they are missing from Peakbagger. Saving an ascent you still have creates a duplicate.');
            }
            const previewOrder = new Map(opening.confidenceOrdered
                .map((match, index) => [String(match.id), index]));
            const { created, groupWarning } = await openNewDraftTabs({
                sourceTabId: tabId,
                matches: missing,
                makeDraft: (match, options) => opening.makeDraft(match, {
                    ...options,
                    previewOrder: previewOrder.get(String(match.id)) as number,
                }),
                transaction,
                focusFirst: existingForJob.length === 0,
            });
            const allDrafts = [...existingForJob, ...created].sort((a, b) => (a.previewOrder as number) - (b.previewOrder as number));
            const tabIds = allDrafts.map(draft => draft.tabId);
            if (existingForJob.length) await focusReviewDraft(allDrafts, transaction);
            const opened = await transaction.finish({ phase: 'opened', openedDraftTabIds: tabIds, groupWarning });
            if (!opened) await transaction.assertCurrent();
            return { tabIds, groupWarning, reused: false, job: publicJob(opened) };
        } catch (cause) {
            await transaction.rollback(cause);
            if (saveRecoveryRequired) {
                await updateCaptureJob(tabId, existingJob!.id, { saveRecoveryRequired: true });
            }
            if (payloadMissing) {
                await updateCaptureJobWithoutPayload(tabId, existingJob!.id, {
                    phase: 'error',
                    error: {
                        code: 'capture-payload-missing',
                        message: 'The private GPX data is no longer available. Capture the activity again.',
                    },
                });
            }
            if (PublicErrors.isPublic(cause)) throw cause;
            throw PublicErrors.exception(
                'draft-open-failed',
                'Drafts could not be opened. Try again.',
                { cause }
            );
        }
    };

    const openDrafts = (message: WorkerMessage) => {
        const tabId = Number(message.tabId);
        return serializeLifecycle(tabId, () => openDraftsTransaction(message, tabId));
    };

    // ---- Local-file GPX processing (ascentedit.aspx upload field) ----------
    //
    // The capture pipeline with a different entry point: the ascent form's own
    // content script parses the chosen file on the page and sends only the
    // allowlisted analysis fields here. Jobs share the capture job map, TTL,
    // cleanup alarm, and the DRAFT_READY/DRAFT_PROCEED handshake; the current
    // tab serves as its own draft tab after the same identity checks.

    const uploadPageIdentity = (sender: Sender | null | undefined) => {
        if (sender?.id !== ext.runtime.id || sender?.frameId !== 0
            || !isPeakbaggerSender(sender) || !Number.isInteger(sender.tab?.id)) return null;
        let url: URL;
        try {
            url = new URL(sender.url as string);
        } catch {
            return null;
        }
        if (!/^\/climber\/ascentedit\.aspx$/i.test(url.pathname)
            || ['pid', 'cid'].some(key => url.searchParams.getAll(key).length > 1)) return null;
        const pidText = url.searchParams.get('pid');
        const cid = url.searchParams.get('cid');
        if ((pidText !== null && !/^-?\d+$/.test(pidText))
            || (cid !== null && !/^[1-9]\d*$/.test(cid))) return null;
        const pid = pidText === null ? null : Number(pidText);
        if (pid !== null && !Number.isSafeInteger(pid)) return null;
        return {
            tabId: sender.tab!.id as number,
            windowId: sender.tab!.windowId,
            isEdit: [...url.searchParams.keys()].some(key => key.toLowerCase() === 'aid'),
            pid: Number.isInteger(pid) ? pid : null,
            cid: cid || null
        };
    };

    const uploadMatchSummary = (match: CaptureMatch) => ({
        id: match.id,
        name: match.name,
        location: match.location,
        confidence: match.confidence,
        classification: match.classification,
        selected: match.selected,
        date: match.draftFields?.date || '',
        time: match.draftFields?.time || '',
        upDistanceM: Number.isFinite(match.draftFields?.upDistanceM) ? match.draftFields.upDistanceM as number : null
    });

    type UploadSelection = { pageSessionId: string; selectionGeneration: number; selectionNonce: string };
    const cleanUploadSelection = (message: WorkerMessage | null | undefined): UploadSelection | null => {
        const pageSessionId = typeof message?.pageSessionId === 'string'
            && /^[a-zA-Z0-9:_-]{8,100}$/.test(message.pageSessionId)
            ? message!.pageSessionId as string : null;
        const selectionGeneration = Number(message?.selectionGeneration);
        const selectionNonce = typeof message?.selectionNonce === 'string'
            && /^[a-zA-Z0-9:_-]{8,100}$/.test(message.selectionNonce)
            ? message!.selectionNonce as string : null;
        if (!pageSessionId || !Number.isSafeInteger(selectionGeneration)
            || selectionGeneration <= 0 || !selectionNonce) return null;
        return { pageSessionId, selectionGeneration, selectionNonce };
    };
    const sameUploadSelection = (left: Partial<UploadSelection> | null | undefined, right: Partial<UploadSelection> | null | undefined) => !!left && !!right
        && left.pageSessionId === right.pageSessionId
        && left.selectionGeneration === right.selectionGeneration
        && left.selectionNonce === right.selectionNonce;
    const uploadSelectionIsCurrent = async (tabId: number, selection: UploadSelection) => {
        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        return jobs[tabId]?.provider === 'upload'
            && sameUploadSelection(jobs[tabId], selection);
    };

    const invalidateGpxSelection = async (message: WorkerMessage, sender: Sender) => {
        const page = uploadPageIdentity(sender);
        const selection = cleanUploadSelection(message);
        if (!page || !selection) return { ok: false, error: { code: 'invalid-selection' } };
        return serializeLifecycle(page.tabId, async () => {
            const [jobs, drafts] = await Promise.all([readMap<CaptureJob>(JOBS_KEY), readMap<DraftRecord>(DRAFTS_KEY)]);
            const current = jobs[page.tabId];
            if (current?.pageSessionId === selection.pageSessionId
                && (current.selectionGeneration as number) > selection.selectionGeneration) {
                return { ok: false, error: { code: 'superseded' } };
            }
            // Once Apply has committed a draft, the old page's pagehide is an
            // ownership transfer, not a new upload selection. The new bound
            // page still needs this job and private payload for DRAFT_READY.
            // After Preview, a replacement file may repair this ascent through
            // native attachment. Keep the multi-summit payload until Save is
            // verified; earlier selections still supersede analysis normally.
            const sourceDraft = drafts[page.tabId];
            const repairingPreparedAscent = sourceDraft?.jobId === current?.id
                && sourceDraft?.waitForSave && sourceDraft.complete && !sourceDraft.saved;
            const preservesCommittedDraft = current?.provider === 'upload'
                && (current.phase === 'opened' || current.phase === 'previewed')
                && Object.values(drafts).some(draft => isFresh(draft)
                    && draft.jobId === current!.id
                    && Number(draft.sourceTabId) === page.tabId
                    && (message.reason === 'page-lifecycle' || repairingPreparedAscent));
            if (preservesCommittedDraft) {
                return { ok: true, preserved: true, ...selection };
            }
            abortOwnedWork(page.tabId);
            invalidateLifecycle(page.tabId);
            let replacedPayloadKey: string | null = null;
            await mutateMap(JOBS_KEY, (currentJobs: JobMap) => {
                replacedPayloadKey = referencedPayloadKey(currentJobs[page.tabId]);
                currentJobs[page.tabId] = {
                    id: `selection:${selection.pageSessionId}:${selection.selectionGeneration}`,
                    sourceTabId: page.tabId,
                    provider: 'upload',
                    phase: 'selection',
                    createdAt: now(),
                    updatedAt: now(),
                    expiresAt: now() + JOB_TTL_MS,
                    ...selection,
                    // A selection placeholder: it has no matches until analysis
                    // installs the real job, and readers check its phase first.
                } as unknown as CaptureJob;
            });
            await removePayloadKeys(replacedPayloadKey);
            return { ok: true, ...selection };
        });
    };

    const startGpxProcess = async (message: WorkerMessage, sender: Sender) => {
        const page = uploadPageIdentity(sender);
        const selection = cleanUploadSelection(message);
        const reply = (result: Record<string, unknown>) => ({ ...(result || {}), ...(selection || {}) });
        if (!page || page.isEdit) {
            return reply({ phase: 'error', error: { code: 'forbidden', message: 'GPX processing is only available on a Peakbagger ascent form.' } });
        }
        // The page-realm request helper only serves the canonical www origin, so
        // a form on the bare host would fail later with misleading account copy.
        if (!canonicalPeakbaggerUrl(sender.url)) {
            return reply({ phase: 'error', error: { code: 'peakbagger-host', message: 'Summit lookup works on www.peakbagger.com. Open this ascent form there, then process the GPX again.' } });
        }
        const tabId = page.tabId;
        let capturePreferences: CapturePreferences;
        let peakbaggerPageRequest: PeakbaggerRequest;
        let job: CaptureJob;
        let controller: AbortController | null;
        try {
            if (!selection || !(await uploadSelectionIsCurrent(tabId, selection))) {
                return reply({ phase: 'error', error: { code: 'superseded', message: 'A newer GPX was chosen for this form; this result was discarded.' } });
            }
            capturePreferences = await readCapturePreferences();
            if (!(await uploadSelectionIsCurrent(tabId, selection))) {
                return reply({ phase: 'error', error: { code: 'superseded', message: 'A newer GPX was chosen for this form; this result was discarded.' } });
            }
            // Peakbagger's managed challenge can reject an MV3 worker while the
            // signed-in site page remains authorized. Local uploads already belong
            // to that exact ascent page, so use the same narrow MAIN-world request
            // bridge as provider capture instead of bypassing it with worker fetch.
            // The bridge revalidates the canonical login/summit URL and the complete
            // response shape on both sides of the world boundary.
            await ensurePeakbaggerRequestsAllowed();
            await ensurePeakbaggerPage(tabId);
            peakbaggerPageRequest = (url, options) => schedulePeakbaggerRequest(
                ((requestUrl: string, requestOptions?: { kind?: string; signal?: AbortSignal | null }) =>
                    requestThroughPeakbaggerPage(tabId, requestUrl, requestOptions)) as PeakbaggerRequest,
                url,
                options,
                { recoveryTabId: tabId },
            );
            const cid = await peakbaggerLogin({ request: peakbaggerPageRequest });
            if (!(await uploadSelectionIsCurrent(tabId, selection))) {
                return reply({ phase: 'error', error: { code: 'superseded', message: 'A newer GPX was chosen for this form; this result was discarded.' } });
            }
            if (!cid) {
                return reply({ phase: 'error', error: { code: 'peakbagger-signed-out', message: 'Your Peakbagger login could not be verified. Confirm you’re signed in, then try again.' } });
            }
            if (page.cid && String(page.cid) !== String(cid)) {
                return reply({ phase: 'error', error: { code: 'identity-mismatch', message: 'This ascent form belongs to a different Peakbagger account.' } });
            }

            // Re-picking a file supersedes any earlier job for this tab (same
            // tab-keyed map rule capture uses); late results from a superseded run
            // must never overwrite the newer job.
            job = {
                id: makeId(),
                sourceTabId: tabId,
                provider: 'upload',
                includeTimestampsOnce: message.includeTimestampsOnce === true,
                activityId: null,
                boundPid: page.pid,
                cid: cid as string,
                phase: 'starting',
                matches: [],
                selectedIds: [],
                capturePreferences,
                createdAt: now(),
                updatedAt: now(),
                expiresAt: now() + JOB_TTL_MS,
                error: null,
                ...selection,
            };
            controller = typeof AbortController === 'function' ? new AbortController() : null;
            const installed = await serializeLifecycle(tabId, async () => {
                if (!(await uploadSelectionIsCurrent(tabId, selection))) return false;
                abortOwnedWork(tabId);
                invalidateLifecycle(tabId);
                await installLifecycleJob(job);
                localAnalysisOwners.set(tabId, { generation: job.id, controller });
                return true;
            });
            if (!installed) {
                return reply({ phase: 'error', error: { code: 'superseded', message: 'A newer GPX was chosen for this form; this result was discarded.' } });
            }
        } catch (error) {
            const failure = publicFailure('local GPX processing', error, UNEXPECTED_PROCESS_ERROR);
            return reply({ phase: 'error', error: failure });
        }
        const finish = (patch: Partial<CaptureJob>) => mutateMap(JOBS_KEY, (map: JobMap) => {
            if (!map[tabId] || map[tabId].id !== job.id) return null;
            map[tabId] = { ...map[tabId], ...patch, updatedAt: now(), expiresAt: now() + JOB_TTL_MS };
            return map[tabId];
        });

        try {
            const metadata = {
                utcOffsetMinutes: Core.cleanUtcOffsetMinutes(message.utcOffsetMinutes),
                title: capturePreferences.fillTripInfo && typeof message.trackName === 'string' ? message.trackName : ''
            };
            const analysis = await analyzeTrack({
                segments: Array.isArray(message.segments) ? message.segments : [],
                waypoints: Array.isArray(message.waypoints) ? message.waypoints : [],
                metadata,
                capturePreferences,
                boundPid: page.pid,
                signal: controller?.signal,
                peakbaggerRequest: peakbaggerPageRequest,
            });
            if (analysis.status === 'no-gps') {
                await updateCaptureJobWithoutPayload(tabId, job.id, {
                    phase: 'no-gps',
                    message: analysis.message,
                    expiresAt: now() + JOB_TTL_MS,
                });
                return reply({ phase: 'no-gps', message: analysis.message });
            }
            if (analysis.status === 'no-matches') {
                await updateCaptureJobWithoutPayload(tabId, job.id, {
                    phase: 'no-matches',
                    trackSummary: analysis.trackSummary,
                    expiresAt: now() + JOB_TTL_MS,
                });
                return reply({ phase: 'no-matches', boundPid: page.pid });
            }
            const updated = await installCapturePayload(tabId, job.id, analysis.uploadGpx, {
                phase: 'ready',
                matches: analysis.matches,
                boundFallback: analysis.boundFallback,
                selectedIds: (analysis.matches as CaptureMatch[]).filter(match => match.selected).map(match => match.id),
                trackSummary: analysis.trackSummary,
                tripName: analysis.tripName,
                nightsOut: analysis.nightsOut,
                dayStats: analysis.dayStats,
                expiresAt: now() + JOB_TTL_MS,
            }, analysis.uploadGpxWithoutTimestamps);
            if (!updated) {
                return reply({ phase: 'error', error: { code: 'superseded', message: 'A newer GPX was chosen for this form; this result was discarded.' } });
            }
            return reply({
                phase: 'ready',
                jobId: job.id,
                boundPid: page.pid,
                matches: (analysis.matches as CaptureMatch[]).map(uploadMatchSummary),
                boundFallback: analysis.boundFallback ? {
                    ...uploadMatchSummary(analysis.boundFallback),
                    closestApproachM: analysis.boundFallback.closestApproachM
                } : null
            });
        } catch (error) {
            const failure = publicFailure('local GPX processing', error, UNEXPECTED_PROCESS_ERROR);
            await finish({ phase: 'error', error: failure as JobError });
            return reply({ phase: 'error', error: failure });
        } finally {
            if (localAnalysisOwners.get(tabId)?.generation === job.id) localAnalysisOwners.delete(tabId);
        }
    };

    type UploadPage = NonNullable<ReturnType<typeof uploadPageIdentity>>;
    const applyGpxProcessTransaction = async (message: WorkerMessage, page: UploadPage | null) => {
        if (!page) {
            return { ok: false, error: { code: 'forbidden', message: 'GPX processing is only available on a Peakbagger ascent form.' } };
        }
        const tabId = page.tabId;
        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        let job = jobs[tabId];
        const selection = cleanUploadSelection(message);
        if (!selection || !(await uploadSelectionIsCurrent(tabId, selection))
            || !isFresh(job) || job!.provider !== 'upload' || job!.id !== message.jobId
            || !sameUploadSelection(job, selection)
            || job!.phase !== 'ready') {
            return { ok: false, error: { code: 'job-expired', message: 'The processed GPX is no longer available. Process the file again.' } };
        }
        if (await timestampsTurnedOn(job)) {
            return { ok: false, error: { code: 'capture-timestamps-changed', message: 'Remove GPX timestamps was turned on after this file was processed. Process it again.' } };
        }
        const uploadGpx = await readCapturePayload(job);
        if (!uploadGpx) {
            await updateCaptureJobWithoutPayload(tabId, job.id, {
                phase: 'error',
                error: {
                    code: 'capture-payload-missing',
                    message: 'The private GPX data is no longer available. Process the file again.',
                },
            });
            return { ok: false, error: { code: 'job-expired', message: 'The processed GPX is no longer available. Process the file again.' } };
        }
        // The page's URL cid, when present, must match the job's verified
        // login; a page without one relies on the login check alone.
        if (page.cid !== null && String(page.cid) !== String(job.cid)) {
            return { ok: false, error: { code: 'identity-mismatch', message: 'This ascent form belongs to a different Peakbagger account.' } };
        }
        const byId = new Map(job.matches.map(match => [String(match.id), match]));
        if (job.boundFallback) byId.set(String(job.boundFallback.id), job.boundFallback);
        const selectedIds = [...new Set(((message.selectedIds || []) as unknown[]).map(String))].filter(id => byId.has(id));
        if (!selectedIds.length) {
            return { ok: false, error: { code: 'no-selection', message: 'Select at least one detected peak.' } };
        }
        // The primary selection fills the current page. A bound page may fill
        // itself only for its own peak; an unbound page becomes the primary's
        // peak by navigation after its draft is registered.
        const primaryId = message.primaryId !== null && message.primaryId !== undefined
            && selectedIds.includes(String(message.primaryId)) ? String(message.primaryId) : null;
        if (primaryId && page.pid !== null && primaryId !== String(page.pid)) {
            return { ok: false, error: { code: 'identity-mismatch', message: 'This form is bound to a different peak.' } };
        }

        const priorJob = job;
        const epoch = lifecycleEpoch(tabId);
        const started = await beginDraftOpening({ ...message, tabId }, job.id);
        if (!started) {
            return { ok: false, error: { code: 'job-expired', message: 'The processed GPX is no longer available. Process the file again.' } };
        }
        job = started.job;

        const opening = prepareDraftOpening(job, selectedIds.map(id => byId.get(id) as CaptureMatch), tabId);
        const primaryMatch = primaryId
            ? opening.matches.find(match => String(match.id) === primaryId)
            : null;
        const siblings = opening.confidenceOrdered.filter(match => match !== primaryMatch);
        const transaction = createDraftOpeningTransaction({
            jobTabId: tabId,
            priorJob,
            openingId: started.openingId,
            epoch,
        });

        // Every draft is registered before any tab changes URL, so a fast
        // page load can never race its own identity checks.
        try {
            let order = 0;
            if (primaryMatch) {
                const currentDraft = opening.makeDraft(primaryMatch, {
                    tabId,
                    previewOrder: order++,
                    focusOnReady: false,
                    preserveExistingFields: true,
                });
                await transaction.writeDraft(currentDraft);
                await transaction.assertCurrent();
            }
            let tabIds: number[] = [];
            const { groupWarning } = await openNewDraftTabs({
                sourceTabId: tabId,
                matches: siblings,
                makeDraft: opening.makeDraft,
                transaction,
                startOrder: order,
                focusFirst: !primaryMatch,
                onBeforeNavigate: async ({ created: pending }) => {
                    tabIds = [...(primaryMatch ? [tabId] : []), ...pending.map(draft => draft.tabId)];
                    await transaction.assertCurrent();
                },
            });
            const prepared = await transaction.prepareFinish({
                phase: 'opened',
                openedDraftTabIds: tabIds,
                groupWarning,
            });
            if (!prepared) await transaction.assertCurrent();
            if (primaryMatch) {
                if (page.pid !== null) {
                    await notifyDraftToProceed({ tabId } as DraftRecord);
                    await transaction.assertCurrent();
                } else {
                    // Unbound page: peak selection on the native form is a
                    // postback, so the standard draft delivery fills the page
                    // this navigation reloads.
                    await ext.tabs.update(tabId, {
                        url: `${PEAKBAGGER_ORIGIN}/climber/ascentedit.aspx?pid=${primaryMatch.id}&cid=${job.cid}`
                    });
                    await transaction.assertCurrent();
                }
            }
            const opened = await transaction.finalize();
            if (!opened) await transaction.assertCurrent();
            return { ok: true, tabIds, groupWarning };
        } catch (cause) {
            await transaction.rollback(cause);
            return {
                ok: false,
                error: PublicErrors.expose(PublicErrors.exception(
                    'draft-open-failed',
                    'The prepared drafts could not be opened. Try again.',
                    { cause }
                )),
            };
        }
    };

    const applyGpxProcess = (message: WorkerMessage, sender: Sender) => {
        const page = uploadPageIdentity(sender);
        if (!page || page.isEdit) {
            return Promise.resolve({
                ok: false,
                error: {
                    code: 'forbidden',
                    message: 'GPX processing is only available on a Peakbagger ascent form.',
                },
            });
        }
        return serializeLifecycle(page.tabId, () => applyGpxProcessTransaction(message, page));
    };

    const validateDraftPage = (draft: DraftRecord, message: { pid?: unknown; cid?: unknown }) => String(draft.pid) === String(message.pid)
        && String(draft.cid) === String(message.cid);

    const draftOrder = (draft: DraftRecord) => Number.isInteger(draft.previewOrder) ? draft.previewOrder as number : Number(draft.tabId);
    const compareDraftOrder = (left: DraftRecord, right: DraftRecord) => draftOrder(left) - draftOrder(right);
    const orderedDrafts = (drafts: DraftMap, jobId: string) => Object.values(drafts)
        .filter(candidate => isFresh(candidate) && candidate.jobId === jobId)
        .sort(compareDraftOrder);
    const firstPendingDraft = (drafts: DraftMap, jobId: string) => orderedDrafts(drafts, jobId)
        .find(candidate => !candidate.complete || (candidate.waitForSave && !candidate.saved)) || null;

    const notifyDraftToProceed = async (draft: DraftRecord | null | undefined) => {
        if (!draft || !ext.tabs.sendMessage) return;
        try {
            await ext.tabs.sendMessage(draft.tabId, { type: 'DRAFT_PROCEED' });
        } catch (_error) {
            // A tab still loading will run its own ready handshake shortly.
        }
    };

    const normalizedPreviewResult = (value: { state?: unknown; message?: unknown } | null | undefined) => {
        const state = value?.state === 'success' || value?.state === 'error' ? value.state : 'unknown';
        const message = typeof value?.message === 'string'
            ? (value!.message as string).replace(/\s+/g, ' ').trim().slice(0, 200)
            : '';
        return { state, message };
    };

    const draftDocumentKey = (message: WorkerMessage, sender: Sender & { documentId?: string }) => {
        if (typeof sender.documentId === 'string' && sender.documentId) return `document:${sender.documentId}`;
        // Firefox versions/contexts without documentId still get a fresh
        // content-script nonce on navigation. Page/frame authorization remains
        // mandatory; this nonce owns a lease, never access to the draft.
        return typeof message.documentToken === 'string' && /^[a-z0-9-]{8,100}$/i.test(message.documentToken)
            ? `nonce:${message.documentToken}` : null;
    };

    const timestampsMessage = (job: CaptureJob) => job.provider === 'upload'
        ? 'Remove GPX timestamps was turned on after this file was processed. Process it again.'
        : job.inboxActivityId
            ? 'Remove GPX timestamps was turned on after these drafts were prepared. Close them and open the activity from the inbox again.'
            : TIMESTAMPS_TURNED_ON_MESSAGE;

    const draftReadyTransaction = async (message: WorkerMessage, sender: Sender) => {
        const tabId = sender.tab?.id as number;
        if (!Number.isInteger(tabId)) return { action: 'error', message: 'Draft tab identity is unavailable.' };
        const drafts = await readMap<DraftRecord>(DRAFTS_KEY);
        const draft = drafts[tabId];
        if (!isFresh(draft)) return { action: 'ignore' };
        const page = uploadPageIdentity(sender);
        if (page?.isEdit) return { action: 'ignore' };
        if (!page || !validateDraftPage(draft, page) || !validateDraftPage(draft, message)) {
            return { action: 'error', message: 'This Peakbagger page does not match its prepared ascent draft.' };
        }
        const jobs = await readMap<CaptureJob>(JOBS_KEY);
        // A fresh draft intentionally keeps its source job alive past the
        // job's own TTL; cleanup preserves that relationship until every draft
        // expires or closes.
        const job = Object.values(jobs).find(candidate => candidate.id === draft.jobId);
        const shownPreview = normalizedPreviewResult(message.previewResult);
        const previewMissing = (canRetry: boolean) => ({
            action: 'preview-missing',
            canRetry,
            message: (shownPreview.state === 'error' && !/no gps data/i.test(shownPreview.message)
                ? `Peakbagger rejected GPS Preview: ${shownPreview.message}` : 'This form no longer has its GPS track.')
                + ' If you already saved this ascent, close this tab. '
                + (canRetry ? 'Otherwise, retry GPS Preview before saving.'
                    : 'Otherwise, attach a GPX and preview it here, or start over in a new tab.'),
        });
        if (!job && draft.complete && !draft.waitForSave) {
            // Choosing another file on an upload form replaces its job. The
            // finished draft needs nothing more from it, so the form decides.
            if (shownPreview.state === 'success') {
                return { action: 'banner', classification: draft.classification, confidence: draft.confidence };
            }
            return draft.saved ? { action: 'ignore' } : previewMissing(false);
        }
        if (!job) return { action: 'error', message: 'The private draft data expired. Capture the activity again.' };
        if (job.saveRecoveryRequired) {
            return { action: 'error', message: SAVE_RECOVERY_MESSAGE };
        }
        const match = job.matches.find(candidate => candidate.id === draft.pid)
            // An upload job's bound peak may have been drafted through the
            // explicit closest-approach override rather than a visible match.
            || (job.boundFallback && job.boundFallback.id === draft.pid ? job.boundFallback : null);
        if (!match) return { action: 'error', message: 'The selected peak is no longer available.' };
        const peakName = typeof match.name === 'string' ? match.name : '';

        // Completion belongs to the document that showed Peakbagger's success. A
        // reload, or a discarded tab loading again, serves a blank form that
        // would save the ascent without its GPX.
        if (draft.complete && shownPreview.state !== 'success') {
            if (draft.saved) return { action: 'ignore' };
            const canRetry = !!await readCapturePayload(job);
            if (!canRetry || message.retryPreview !== true) return previewMissing(canRetry);
            // Refuse before reopening, so a retry that cannot run changes nothing.
            if (await timestampsTurnedOn(job)) return { action: 'error', message: timestampsMessage(job) };
            // Only this explicit retry reopens a finished Preview: the ascent may
            // already be saved, and its unverified save must stay on record.
            const reopened = { complete: false, previewStarted: false, previewError: null, dayStatsPending: false,
                // Keep whatever the user has typed into the reloaded form.
                preserveExistingFields: true };
            await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
                if (sameDraftIdentity(map[tabId], draft) && !map[tabId].saved) Object.assign(map[tabId], reopened);
            });
            Object.assign(draft, reopened);
        }

        if (draft.complete) {
            return {
                action: 'banner',
                peakName,
                classification: draft.classification,
                confidence: draft.confidence,
                ...(draft.dayStatsPending ? {
                    jobId: job.id,
                    pid: draft.pid,
                    cid: draft.cid,
                    dayStats: job.dayStats || [],
                    dayStatsPending: true
                } : {})
            };
        }

        if (draft.previewStarted) {
            const result = normalizedPreviewResult(message.previewResult);
            if (result.state !== 'success') {
                await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
                    if (!sameDraftIdentity(map[tabId], draft)) return;
                    map[tabId].previewStarted = false;
                    map[tabId].previewError = result.message || 'Peakbagger returned no success confirmation.';
                });
                const explanation = result.state === 'error' && result.message
                    ? `Peakbagger rejected GPS Preview: ${result.message}`
                    : 'Peakbagger did not confirm that GPS Preview succeeded.';
                return {
                    action: 'preview-error',
                    peakName,
                    message: `${explanation} The GPX and draft were kept.`
                };
            }
            await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
                if (!sameDraftIdentity(map[tabId], draft)) return;
                map[tabId].complete = true;
                map[tabId].previewError = null;
                map[tabId].dayStatsPending = job.capturePreferences?.fillAscentDetails !== false
                    && Array.isArray(job.dayStats) && job.dayStats.length > 1;
            });
            const currentDrafts = await readMap<DraftRecord>(DRAFTS_KEY);
            const nextDraft = firstPendingDraft(currentDrafts, draft.jobId);
            if (nextDraft && nextDraft.tabId !== tabId) await notifyDraftToProceed(nextDraft);
            else if (!nextDraft) await updateCaptureJobWithoutPayload(draft.sourceTabId, job.id, { phase: 'previewed' });
            const completedDraft = currentDrafts[tabId];
            return {
                action: 'banner',
                peakName,
                classification: draft.classification,
                confidence: draft.confidence,
                ...(completedDraft?.dayStatsPending ? {
                    jobId: job.id,
                    pid: draft.pid,
                    cid: draft.cid,
                    dayStats: job.dayStats,
                    dayStatsPending: true
                } : {})
            };
        }

        const currentDraft = firstPendingDraft(drafts, draft.jobId);
        if (!currentDraft || currentDraft.tabId !== tabId) {
            return { action: 'wait', peakName, message: 'Save the previous ascent to prepare this summit with its GPX and trip.' };
        }

        if (await timestampsTurnedOn(job)) {
            return { action: 'error', message: timestampsMessage(job) };
        }
        const uploadGpx = await readCapturePayload(job);
        if (!uploadGpx) {
            await updateCaptureJobWithoutPayload(draft.sourceTabId, job.id, {
                phase: 'error',
                error: {
                    code: 'capture-payload-missing',
                    message: 'The private GPX data is no longer available. Capture the activity again.',
                },
            });
            return { action: 'error', message: 'The private draft data expired. Capture the activity again.' };
        }

        if (draft.focusOnReady) {
            await ext.tabs.update(tabId, { active: true });
            await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
                if (sameDraftIdentity(map[tabId], draft)) map[tabId].focusOnReady = false;
            });
        }
        const applyLeaseToken = makeId();
        const applyLeaseExpiresAt = now() + DRAFT_APPLY_LEASE_MS;
        const documentKey = draftDocumentKey(message, sender);
        if (!documentKey) return { action: 'error', message: 'Reload this ascent form to prepare its draft.' };
        const claim = await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
            const current = map[tabId];
            const first = current ? firstPendingDraft(map, current.jobId) : null;
            if (!sameDraftIdentity(current, draft) || !isFresh(current)
                || first?.tabId !== tabId || current.previewStarted || current.complete
                || (current.applyLease?.documentKey === documentKey
                    && current.applyLease.expiresAt > now())) {
                return { ok: false, retryAt: current?.applyLease?.expiresAt };
            }
            current.applyLease = { token: applyLeaseToken, expiresAt: applyLeaseExpiresAt, documentKey };
            return { ok: true };
        });
        if (!claim.ok) {
            return { action: 'wait', peakName, message: 'This draft is already being prepared.',
                retryAt: claim.retryAt };
        }
        return {
            action: 'apply',
            peakName,
            jobId: job.id,
            pid: draft.pid,
            cid: draft.cid,
            classification: draft.classification,
            confidence: draft.confidence,
            applyLeaseToken,
            applyLeaseExpiresAt,
            preserveExistingFields: draft.preserveExistingFields === true,
            fields: {
                ...match.draftFields,
                suffix: draft.suffix || '',
                fillAscentDetails: job.capturePreferences?.fillAscentDetails !== false,
                // Rebuilt from provider+activityId (never the raw tab URL);
                // null for local-GPX jobs (no activityId) or when the setting
                // is off, so nothing is written into #URLTB.
                externalUrl: job.capturePreferences?.fillExternalUrl !== false
                    ? providerActivityUrl(job) : null,
                dayStats: job.dayStats || [],
                tripInfo: draft.tripInfo ? { ...draft.tripInfo, ...(job.savedTripId ? { id: job.savedTripId } : {}) } : null,
                wildernessNightsOut: draft.wildernessNightsOut ?? null
            },
            allowWaypoints: !!job.capturePreferences?.retainWaypoints,
            gpx: uploadGpx
        };
    };

    const draftReady = async (message: WorkerMessage, sender: Sender) => {
        const tabId = sender.tab?.id as number;
        if (!Number.isInteger(tabId)) return { action: 'error', message: 'Draft tab identity is unavailable.' };
        const draft = (await readMap<DraftRecord>(DRAFTS_KEY))[tabId];
        if (!isFresh(draft)) return { action: 'ignore' };
        return serializeLifecycle(draft.sourceTabId, () => draftReadyTransaction(message, sender));
    };

    // Only the identity-bound content script on Peakbagger's save-success
    // surface may verify the persisted ascent. Preview alone owns no saved GPX.
    const savedDraftContext = async (message: WorkerMessage, sender: Sender) => {
        const draft = (await readMap<DraftRecord>(DRAFTS_KEY))[sender.tab?.id as number];
        const page = uploadPageIdentity(sender);
        if (!page || page.isEdit || !isFresh(draft) || !validateDraftPage(draft, page)
            || !draft.waitForSave || !draft.complete || draft.saved
            || !/^[1-9]\d*$/.test(String(message.aid)) || String(message.aid) === '1') return null;
        const job = (await readMap<CaptureJob>(JOBS_KEY))[draft.sourceTabId];
        if (job?.id !== draft.jobId) return null;
        return { draft, job };
    };
    const draftSaveContext = async (message: WorkerMessage, sender: Sender) => {
        const context = await savedDraftContext(message, sender);
        if (!context) return { action: 'ignore' };
        const { draft, job } = context;
        const gpx = await readCapturePayload(job);
        if (!gpx) return { action: 'error', message: 'The retained GPX expired. Check the saved ascent before continuing.' };
        return { action: 'verify', jobId: job.id, pid: draft.pid, cid: draft.cid,
            tripRequired: !!draft.tripInfo, tripId: job.savedTripId || null, gpx };
    };
    const draftSaveConfirmed = async (message: WorkerMessage, sender: Sender) => {
        const context = await savedDraftContext(message, sender);
        if (!context) return { ok: false };
        return serializeLifecycle(context.draft.sourceTabId, async () => {
            const current = await savedDraftContext(message, sender);
            if (!current || current.job.id !== message.jobId
                || !validateDraftPage(current.draft, message) || message.gpxVerified !== true) return { ok: false };
            const { draft, job } = current;
            const tripId = /^[1-9]\d*$/.test(String(message.tripId)) ? String(message.tripId) : null;
            if (draft.tripInfo && (!tripId || (job.savedTripId && job.savedTripId !== tripId))) {
                return { ok: false, message: 'The saved ascent does not belong to the shared trip. Correct its Trip Info before continuing.' };
            }
            await mutateLifecycleMaps((jobs: JobMap, drafts: DraftMap) => {
                if (jobs[draft.sourceTabId]?.id !== job.id || !sameDraftIdentity(drafts[draft.tabId], draft)) return;
                drafts[draft.tabId].saved = true;
                drafts[draft.tabId].savedAid = String(message.aid);
                // Completion belongs to the job, not to a tab that may close
                // or navigate to the saved ascent before Review drafts.
                jobs[draft.sourceTabId].savedPeakIds = [...new Set([
                    ...(jobs[draft.sourceTabId].savedPeakIds || []), draft.pid,
                ])];
                if (draft.tripInfo) jobs[draft.sourceTabId].savedTripId = tripId;
            });
            if (job.inboxActivityId) await garminImports.saved(job.inboxActivityId, String(draft.pid), String(message.aid), job.id, String(job.cid));
            else if (job.provider === 'garmin' && globalThis.indexedDB) await garminImports.captureSaved(job as Parameters<typeof garminImports.captureSaved>[0], String(draft.pid), String(message.aid));
            const next = firstPendingDraft(await readMap<DraftRecord>(DRAFTS_KEY), job.id);
            if (next) {
                // The waiting form predates trip creation. Reload its native
                // options and WebForms event validation before selecting the id.
                const recovery = { ok: true, message: job.inboxActivityId
                    ? 'Ascent checked. Return to the activity inbox to review the remaining drafts.'
                    : job.provider === 'upload' ? 'Ascent checked. Review the remaining summits manually before continuing.'
                        : 'Ascent checked. Return to the activity and choose Show opened drafts to continue.' };
                try {
                    // A retained tab id can now belong to an unrelated page.
                    // A cross-site navigation can hide its pending URL.
                    const tab = await ext.tabs.get(next.tabId);
                    if (!draftTabMatches(tab, next) || tab.status === 'loading') return recovery;
                    await ext.tabs.update(next.tabId, {
                        url: `${PEAKBAGGER_ORIGIN}/climber/ascentedit.aspx?pid=${next.pid}&cid=${next.cid}`,
                        active: true,
                    });
                }
                catch { return recovery; }
            } else {
                await updateCaptureJobWithoutPayload(draft.sourceTabId, job.id, { phase: 'previewed' });
            }
            return { ok: true, message: next ? 'Ascent and GPX checked. The next summit is ready.' : 'All selected ascents and their GPX tracks have been checked.' };
        });
    };

    const previewStartedTransaction = async (message: WorkerMessage, sender: Sender) => {
        const tabId = sender.tab?.id as number;
        const page = uploadPageIdentity(sender);
        if (!page) return { ok: false };
        return mutateMap(DRAFTS_KEY, (drafts: DraftMap) => {
            const draft = drafts[tabId];
            const currentDraft = draft ? firstPendingDraft(drafts, draft.jobId) : null;
            if (!isFresh(draft) || currentDraft?.tabId !== tabId || draft.jobId !== message.jobId
                || !validateDraftPage(draft, page) || !validateDraftPage(draft, message) || draft.previewStarted || draft.complete
                || typeof message.applyLeaseToken !== 'string'
                || draft.applyLease?.token !== message.applyLeaseToken
                || draft.applyLease.documentKey !== draftDocumentKey(message, sender)
                || draft.applyLease.expiresAt <= now()) {
                if ((draft?.applyLease?.expiresAt as number) <= now()) draft!.applyLease = null;
                return { ok: false };
            }
            draft.applyLease = null;
            draft.previewStarted = true;
            draft.expiresAt = now() + JOB_TTL_MS;
            return { ok: true };
        });
    };

    const previewStarted = async (message: WorkerMessage, sender: Sender) => {
        const draft = (await readMap<DraftRecord>(DRAFTS_KEY))[sender.tab?.id as number];
        if (!draft) return { ok: false };
        return serializeLifecycle(draft.sourceTabId, () => previewStartedTransaction(message, sender));
    };

    const dayStatsAppliedTransaction = async (message: WorkerMessage, sender: Sender) => {
        const tabId = sender.tab?.id as number;
        const page = uploadPageIdentity(sender);
        if (!page) return { ok: false };
        return mutateMap(DRAFTS_KEY, (drafts: DraftMap) => {
            const draft = drafts[tabId];
            if (!isFresh(draft) || !draft.complete || !draft.dayStatsPending || draft.jobId !== message.jobId
                || !validateDraftPage(draft, page) || !validateDraftPage(draft, message)) return { ok: false };
            draft.dayStatsPending = false;
            draft.expiresAt = now() + JOB_TTL_MS;
            return { ok: true };
        });
    };

    const dayStatsApplied = async (message: WorkerMessage, sender: Sender) => {
        const draft = (await readMap<DraftRecord>(DRAFTS_KEY))[sender.tab?.id as number];
        if (!draft) return { ok: false };
        return serializeLifecycle(draft.sourceTabId, () => dayStatsAppliedTransaction(message, sender));
    };

    const cleanupSource = async (sourceTabId: number, cutoff: number) => {
        const result = await mutateMap(DRAFTS_KEY, (map: DraftMap) => {
            const disconnectedDraftTabIds: number[] = [];
            Object.entries(map).forEach(([tabId, draft]) => {
                if (Number(draft.sourceTabId) === Number(sourceTabId) && draft.expiresAt <= cutoff) {
                    delete map[tabId];
                    if (draftNeedsDisconnectNotice(draft)) disconnectedDraftTabIds.push(Number(tabId));
                }
            });
            return { drafts: { ...map }, disconnectedDraftTabIds };
        });
        const activeJobIds = new Set(Object.values(result.drafts).map(draft => draft.jobId));
        let removedPayloadKey: string | null = null;
        await mutateMap(JOBS_KEY, (jobs: JobMap) => {
            const job = jobs[sourceTabId];
            if (job?.expiresAt <= cutoff && !activeJobIds.has(job.id)) {
                removedPayloadKey = referencedPayloadKey(job);
                delete jobs[sourceTabId];
            }
        });
        await removePayloadKeys(removedPayloadKey);
        await Promise.all(result.disconnectedDraftTabIds.map(async draftTabId => {
            try {
                await ext.tabs.sendMessage?.(draftTabId, { type: 'DRAFT_CLEARED' });
            } catch (_error) {
                // Closed or still-loading tabs require no page rollback.
            }
        }));
    };

    const cleanup = async () => {
        const cutoff = now();
        const [jobs, drafts] = await Promise.all([readMap<CaptureJob>(JOBS_KEY), readMap<DraftRecord>(DRAFTS_KEY)]);
        const sourceTabIds = new Set([
            ...Object.keys(jobs).map(Number),
            ...Object.values(drafts).map(draft => Number(draft.sourceTabId)),
        ].filter(Number.isInteger));
        await Promise.all([...sourceTabIds].map(sourceTabId => {
            const expiring = jobs[sourceTabId]?.expiresAt <= cutoff
                || Object.values(drafts).some(draft => Number(draft.sourceTabId) === sourceTabId
                    && draft.expiresAt <= cutoff);
            if (expiring) {
                abortOwnedWork(sourceTabId, jobs[sourceTabId]?.id ?? null);
                invalidateLifecycle(sourceTabId);
            }
            return serializeLifecycle(sourceTabId, () => cleanupSource(sourceTabId, cutoff));
        }));
        await githubRoutes.cleanup(cutoff);
        await trustedActions.cleanup(cutoff);
        await photoRoutes.cleanup(cutoff);
        await reportDraftRoutes.cleanup(cutoff);
        await cleanupExpiredPeakbaggerHelperLeases(cutoff);
        await reconcileCapturePayloads();
    };

    const isPeakbaggerSender = (sender: Sender | null | undefined) => isPeakbaggerContentSender(sender);

    const isClimbListSender = (sender: Sender) => {
        if (!isPeakbaggerSender(sender)) return false;
        try { return /\/climber\/climblistc\.aspx$/i.test(new URL(sender.url as string).pathname); }
        catch { return false; }
    };

    // Only extension-owned pages may call account setup and navigation routes.
    const isExtensionPage = createPackagedPageMatcher(ext, [
        'popup/popup.html', 'options/options.html', 'options/favorites.html',
        'options/drafts.html', 'photos/photos.html',
        'options/inbox.html',
    ]);
    const openPeakMapTab = createPeakMapTabOpener(ext);
    const isPopupPage = createPackagedPageMatcher(ext, ['popup/popup.html']);
    const isPackagedPeakMap = createPackagedPageMatcher(ext, [PEAK_MAP_PAGE]);
    const isPeakMapSender = (sender: Sender | null | undefined) => !!sender?.tab && isPackagedPeakMap(sender);
    const peakMapMarkers = createPeakMapMarkerRoutes({
        ext, now, scheduler: peakbaggerScheduler, currentCooldown: activePeakbaggerCooldown, requestThroughPage: requestThroughPeakbaggerPage,
        runBounded(operation, signal) {
            const deadline = new AbortController();
            return runPeakbaggerBrowserOperation({
                phase: 'live peak markers', signal, onCancel: () => deadline.abort(),
                operation: () => operation(AbortSignal.any([signal, deadline.signal])),
            });
        },
        async isHelperTab(tabId) {
            const leases = await readMap<HelperLease>(PEAKBAGGER_HELPER_LEASES_KEY);
            return !!cleanPeakbaggerHelperLease(leases[tabId]);
        },
        async stopForCooldown(retryAt, signal) {
            const failure = peakbaggerPublicError(PeakbaggerError.failure('rate-limit', { resource: 'markers', retryAt: cleanPeakbaggerRetryAt(retryAt) }));
            const saved = retainPeakbaggerCooldown(failure.retryAt);
            peakbaggerScheduler.stop(failure, { exceptSignal: signal });
            failure.retryAt = await saved as number;
            return failure.retryAt;
        },
    });
    const peakMapSettings = new Set(['enable3dMap', 'bpbMapOverlayOpacityV1', 'peakMapPanelWidth']);
    const isCustomMapSender = (sender: Sender | null | undefined) => isPeakbaggerSender(sender) || isPeakMapSender(sender);
    const isCustomOptionsParent = (value: unknown) => {
        try { const actual = new URL(value as string), expected = new URL(ext.runtime.getURL('options/options.html'));
            return actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname;
        } catch { return false; }
    };
    const customPage = (sender: Sender | null | undefined, paths: string[]) => {
        if (sender?.id !== ext.runtime.id || sender.tab && (!Number.isInteger(sender.tab.id) || !Number.isInteger(sender.frameId)
            || (sender.frameId as number) > 0 && !isPeakbaggerSenderUrl(sender.tab.url) && !isCustomOptionsParent(sender.tab.url))) return false;
        try { const actual = new URL(sender!.url as string); return paths.some(path => {
            const expected = new URL(ext.runtime.getURL(path));
            return actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname && !actual.username && !actual.password;
        }); } catch { return false; }
    };
    const customEditor = (sender: Sender) => customPage(sender, ['custom-overlay/editor.html', 'options/options.html']);
    const customReader = (sender: Sender) => customPage(sender, ['custom-overlay/editor.html', 'terrain/terrain.html', 'options/options.html']);
    const privateEditor = async (sender: Sender) => {
        if (!customEditor(sender)) return false;
        if (!sender.tab) return isCustomOptionsParent(sender.url);
        try { return isCustomOptionsParent((await ext.tabs.get(sender.tab.id as number)).url); } catch { return false; }
    };
    // Route factories below that are still JavaScript infer their option types
    // from destructuring defaults (often null), which no real dependency can
    // satisfy. Their options are asserted to that parameter type at the call;
    // the ones that do typecheck use `satisfies`. Convert a factory to drop its cast.
    const customPrivate = createCustomPrivateStore();
    const customOverlays = createCustomOverlayStore({ storage: ext.storage.local,
        canRead: (sender: Sender) => isCustomMapSender(sender) || customReader(sender), canEdit: customEditor,
        privateStore: customPrivate, canReadPrivate: privateEditor } as unknown as Parameters<typeof createCustomOverlayStore>[0]);
    const tileSenders = { ext, isPeakbaggerSender, isStandaloneSender: isPeakMapSender,
        isTerrainSender: (sender: Sender) => {
            if (sender.id !== ext.runtime.id || !Number.isInteger(sender.frameId) || (sender.frameId as number) < 1 || !isPeakbaggerSenderUrl(sender.tab?.url)) return false;
            try {
                const actual = new URL(sender.url as string), expected = new URL(ext.runtime.getURL('terrain/terrain.html'));
                return actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname && !actual.username && !actual.password;
            } catch { return false; }
        } } as unknown as Parameters<typeof createBCLandRoutes>[0];
    const bcLandRoutes = createBCLandRoutes(tileSenders), stravaRoutes = createStravaHeatmapRoutes({ ...tileSenders,
        enabled: async () => experimentalFeatureEnabled(await Settings.requireCurrent(), 'stravaHeatmap') } as unknown as Parameters<typeof createStravaHeatmapRoutes>[0]);
    const tileHandlers = { ...bcLandRoutes.handlers, ...stravaRoutes.handlers } as unknown as Record<string, RouteHandler>;
    const captureControlTypes = new Set([
        'CAPTURE_START', 'CAPTURE_STATUS', 'CAPTURE_CANCEL', 'CAPTURE_CLEAR',
        'CAPTURE_SELECTION', 'CAPTURE_OPEN_DRAFTS', 'CAPTURE_FOCUS_RECOVERY',
    ]);

    const focusCaptureRecoveryTab = async (message: WorkerMessage, sender: Sender) => {
        if (!isPopupPage(sender)) return { ok: false, error: { code: 'forbidden' } };
        const sourceTabId = Number(message?.tabId);
        if (!Number.isInteger(sourceTabId)) return { ok: false, error: { code: 'invalid-tab' } };
        const job = (await readMap<CaptureJob>(JOBS_KEY))[sourceTabId];
        const recoveryTabId = Number(job?.error?.recoveryTabId);
        if (!Number.isInteger(recoveryTabId)) return { ok: false, error: { code: 'not-found' } };
        try {
            const tab = await ext.tabs.get(recoveryTabId);
            if (!canonicalPeakbaggerTab(tab)) return { ok: false, error: { code: 'not-found' } };
            await ext.tabs.update(recoveryTabId, { active: true });
            if (Number.isInteger(tab.windowId)) await ext.windows.update(tab.windowId, { focused: true });
            return { ok: true, tabId: recoveryTabId };
        } catch {
            return { ok: false, error: { code: 'not-found' } };
        }
    };

    const terrainFrameUrl = (() => {
        try { return ext.runtime.getURL('terrain/terrain.html'); }
        catch { return null; }
    })();
    const isTerrainFrameSender = (sender: Sender | null | undefined) => !!(terrainFrameUrl && sender?.url === terrainFrameUrl
        && Number.isInteger(sender?.tab?.id));
    const mapLayerHandoff = createMapLayerHandoff({ storage: ext.storage.session, isPeakbaggerSender } as unknown as Parameters<typeof createMapLayerHandoff>[0]);
    const terrainActivation = TerrainActivation.create({
        isPeakbaggerSender,
        isTerrainFrameSender,
        now,
    } as unknown as Parameters<typeof TerrainActivation.create>[0]);
    const vectorFrameUrl = ext.runtime.getURL('terrain/vector.html');
    const vectorActivation = TerrainActivation.create({
        isPeakbaggerSender,
        isTerrainFrameSender: (sender: Sender | null | undefined) => sender?.url === vectorFrameUrl && Number.isInteger(sender?.tab?.id),
        now,
    } as unknown as Parameters<typeof TerrainActivation.create>[0]);
    const trustedActions = TrustedActions.create({
        storage,
        isPeakbaggerSender,
        isCustomMapSender: isPeakMapSender,
        now,
    } as unknown as Parameters<typeof TrustedActions.create>[0]);

    const customRelay = createCustomLayerRelay({ ext, privateStore: customPrivate, catalog: customOverlays,
        isPage: isCustomMapSender, isTerrain: (sender: Sender) => customPage(sender, ['terrain/terrain.html']),
        isEditor: privateEditor, isAccess: createPackagedPageMatcher(ext, ['custom-overlay/access.html']),
        trustedActions, action: TrustedActions.ACTIONS.CUSTOM_LAYER_ACCESS,
        refreshAction: TrustedActions.ACTIONS.CUSTOM_LAYER_REFRESH } as unknown as Parameters<typeof createCustomLayerRelay>[0]);
    ext.permissions?.onRemoved?.addListener(() => customRelay.revoke());
    ext.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.bpbCustomMapOverlaysV1) customRelay.revoke(); });

    const instagramFrames = createInstagramFrames({ext,settings:Settings,trustedActions,isPeakbaggerSender,mutateMap,now} as unknown as Parameters<typeof createInstagramFrames>[0]);
    const instagramDisplay = createInstagramDisplayRegistration(ext, { onChanged: async () => {
        // Firefox treats embedded web-accessible pages like content scripts for
        // several APIs. Notify both extension views and Peakbagger frames; each
        // wrapper re-reads authoritative permission state through the worker.
        const message = { type: 'INSTAGRAM_DISPLAY_CHANGED' };
        await ext.runtime.sendMessage(message).catch(() => {});
        const tabs = await ext.tabs.query({ url: [...PEAKBAGGER_HOSTS].map(host => `https://${host}/*`) });
        await Promise.all(tabs.map(tab => ext.tabs.sendMessage(tab.id as number, message).catch(() => {})));
    } });

    const terrainPrefetch = createTerrainPrefetch({
        isPeakbaggerSender,
        consumeActivation: terrainActivation.consumePrefetch,
        mapWithConcurrency,
        now
    } as unknown as Parameters<typeof createTerrainPrefetch>[0]);

    const favoriteMutations = createFavoritesStore({ storage: ext.storage.local, now } as unknown as Parameters<typeof createFavoritesStore>[0]);
    const ignoredMutations = createIgnoredStore({ storage: ext.storage.local } satisfies Parameters<typeof createIgnoredStore>[0]);
    const githubRoutes = createGithubRoutes({
        customLayers: customOverlays,
        ignoredStore: ignoredMutations,
        favoritesStore: favoriteMutations,
        ext,
        snapshotKey: SNAPSHOTS_KEY,
        storage,
        now,
        peakbaggerLogin,
        peakbaggerNavigationAccount,
        isPeakbaggerSender,
        isClimbListSender,
        isFresh,
        readMap,
        mutateMap,
        trustedActions,
    } as unknown as Parameters<typeof createGithubRoutes>[0]);
    const caltopoRoutes = createCaltopoRoutes({
        ext, isPeakbaggerSender, trustedActions, action: TrustedActions.ACTIONS.CALTOPO_IMPORT,
    } satisfies Parameters<typeof createCaltopoRoutes>[0]);
    const alltrailsRoutes = createAlltrailsRoutes({
        ext,
        isPeakbaggerSender,
        trustedActions,
        action: TrustedActions.ACTIONS.ALLTRAILS_IMPORT,
    } satisfies Parameters<typeof createAlltrailsRoutes>[0]);
    const gaiaRoutes = createGaiaRoutes({
        ext,
        isPeakbaggerSender,
        trustedActions,
        action: TrustedActions.ACTIONS.GAIA_IMPORT,
    } satisfies Parameters<typeof createGaiaRoutes>[0]);
    const onxRoutes = createOnxRoutes({
        ext,
        isPeakbaggerSender,
        trustedActions,
        action: TrustedActions.ACTIONS.ONX_IMPORT,
    } as unknown as Parameters<typeof createOnxRoutes>[0]);
    const photoRoutes = createPhotoRoutes({
        ext,
        storage,
        now,
        isPeakbaggerSender,
        mutateMap,
        readMap,
        trustedActions,
        onPhotoLibraryChanged: githubRoutes.schedulePhotoLibraryBackup,
    } as unknown as Parameters<typeof createPhotoRoutes>[0]);
    const openMeteoRoutes = createOpenMeteoRoutes({ ext, isPeakbaggerSender } as unknown as Parameters<typeof createOpenMeteoRoutes>[0]);
    const reportDraftRoutes = ReportDraftRoutes.createReportDraftRoutes({
        ext,
        now,
        isPeakbaggerSender,
        isExtensionPage: createPackagedPageMatcher(ext, ['options/drafts.html']),
        mutateMap,
    } as unknown as Parameters<typeof ReportDraftRoutes.createReportDraftRoutes>[0]);
    // Imports reuse existing authenticated Peakbagger tabs only. An alarm may
    // not manufacture the activeTab gesture or open/focus a helper window.
    const garminBinding = async (expectedCid: string | null | undefined, { tabId = null, signal }: { tabId?: number | null; signal?: AbortSignal } = {}) => {
        await ensurePeakbaggerRequestsAllowed();
        // Like acquirePeakbaggerPage: sleeping tabs cannot run the page helper,
        // and trying one costs a failed injection. Try the tab in view first.
        const open = (await ext.tabs.query({})).filter(tab => tabId === null || tab.id === tabId);
        const candidates = open.filter(tab => canonicalPeakbaggerTab(tab)
            && !tab.discarded && !(tab as Tab & { frozen?: boolean }).frozen && tab.status !== 'unloaded')
            .sort((left, right) => Number(right.active === true) - Number(left.active === true));
        // Why no tab could be used, most specific first, so the inbox can say
        // what to do instead of a generic "open Peakbagger".
        let failure: unknown, reason: 'peakbagger-climber' | 'peakbagger-signed-out' | null = null;
        for (const tab of candidates) {
            const candidateTabId = tab.id as number;
            try {
                await ensurePeakbaggerPage(candidateTabId, signal);
                const request: PeakbaggerRequest = (url, options) => schedulePeakbaggerRequest(
                    ((target: string, init?: { kind?: string; signal?: AbortSignal | null }) => requestThroughPeakbaggerPage(candidateTabId, target, init)) as PeakbaggerRequest, url, options,
                );
                const cid = await peakbaggerLogin({ request, signal });
                if (cid && (!expectedCid || String(cid) === String(expectedCid))) return { cid, request, tabId: candidateTabId };
                if (cid) reason = 'peakbagger-climber';
                else reason ||= 'peakbagger-signed-out';
            } catch (error) {
                failure = error;
                if (['cloudflare', 'rate-limit'].includes((error as WorkerError).code as string)) throw error;
            }
        }
        if (reason) throw new GarminError(reason);
        if (failure) throw failure;
        // Summit lookup runs through the www page helper only (see the
        // peakbagger-host refusal for ascent forms); a bare-host tab cannot serve it.
        throw new GarminError(open.some(tab => isPeakbaggerUrl(tab.url) && !canonicalPeakbaggerTab(tab)) ? 'peakbagger-host' : 'peakbagger');
    };
    const garminImports = createGarminImports({
        ext, settings: Settings, binding: garminBinding,
        prepare: async (item, route, context, signal) => {
            const preferences = await readCapturePreferences();
            const analysis = await analyzeTrack({ ...(route as { segments: unknown; waypoints?: unknown }),
                metadata: { displayedLocalStart: item.summary.localStart!.replace(' ', 'T'),
                    utcOffsetMinutes: item.summary.utcStart
                        ? Math.round((Date.parse(`${item.summary.localStart!.replace(' ', 'T')}Z`) - Date.parse(`${item.summary.utcStart.replace(' ', 'T')}Z`)) / 60000) : undefined },
                capturePreferences: preferences, peakbaggerRequest: context.request as PeakbaggerRequest, signal });
            if (analysis.status !== 'ready') return { phase: analysis.status, analysis: null };
            // Rebuild Preview XML only at handoff; persist narrow reduced fields.
            type RoutePoint = { lat: number; lon: number; ele?: number; time: unknown };
            const reduced = (analysis.reducedRoute as RoutePoint[][]).map(segment => segment.map(point => ({
                lat: point.lat, lon: point.lon, ele: point.ele,
                time: preferences.removeGpxTimestamps ? null : point.time,
            })));
            return { analysis: { matches: analysis.matches as CaptureMatch[], route: reduced,
                waypoints: analysis.reducedWaypoints, trackSummary: analysis.trackSummary,
                tripName: analysis.tripName, nightsOut: analysis.nightsOut, dayStats: analysis.dayStats } };
        },
        openDrafts: async (message, sender) => {
            const state = await garminImports.store.read(); const item = state.items[message.id];
            if (!item?.analysis || !item.cid || item.phase === 'dismissed') throw PublicErrors.exception('garmin-not-ready', 'This activity is not ready.');
            await garminBinding(item.cid);
            const tabId = (sender.tab?.id ?? Number(message.tabId)) as number;
            const source = await ext.tabs.get(tabId);
            if (!createPackagedPageMatcher(ext, ['options/inbox.html'])({ ...sender, url: source.url })) throw PublicErrors.exception('garmin-inbox-tab', 'Open the activity inbox to continue.');
            return serializeLifecycle(tabId, async () => {
                const jobs = await readMap<CaptureJob>(JOBS_KEY); const existing = jobs[tabId];
                if (item.handoff?.phase === 'preparing') {
                    // This durable stage precedes every call that can create a
                    // draft tab. It is safe to retry after interrupted setup,
                    // but never reinterpret a recorded opening as setup.
                    const handoff = item.handoff;
                    const priorJob = jobs[handoff.tabId as number];
                    const drafts = await readMap<DraftRecord>(DRAFTS_KEY);
                    if (Object.values(drafts).some(draft => draft.jobId === handoff.jobId)
                        || priorJob?.id === handoff.jobId && priorJob.phase !== 'ready') throw new GarminError('handoff');
                    await garminImports.store.mutate(current => {
                        if (current.items[item.id]?.handoff?.jobId === handoff.jobId
                            && current.items[item.id].handoff!.phase === 'preparing') delete current.items[item.id].handoff;
                    });
                    delete item.handoff;
                }
                // Drafts prepared before timestamp removal was turned on cannot be
                // delivered. With nothing saved, reopening releases that handoff
                // and prepares the activity again from current preferences.
                if (item.handoff && isFresh(existing) && existing!.id === item.handoff.jobId
                    && !existing!.savedPeakIds?.length && await timestampsTurnedOn(existing!)) {
                    const staleJobId = item.handoff.jobId;
                    await garminImports.store.mutate(current => {
                        if (current.items[item.id]?.handoff?.jobId === staleJobId) delete current.items[item.id].handoff;
                    });
                    delete item.handoff;
                }
                if (item.handoff) {
                    if (!isFresh(existing) || existing.id !== item.handoff.jobId) throw new GarminError('handoff');
                    return { ok: true, ...await openDraftsTransaction({ ...message, tabId } as WorkerMessage, tabId) };
                }
                if (existing) {
                    const inspected = await inspectRecordedDrafts(existing.id, await readMap<DraftRecord>(DRAFTS_KEY));
                    if (existing.saveRecoveryRequired || inspected.saveRecoveryRequired) throw PublicErrors.exception('draft-save-unverified', SAVE_RECOVERY_MESSAGE);
                    if (inspected.live.length) throw PublicErrors.exception('garmin-previous-drafts', 'Finish reviewing the previous activity’s draft forms first.');
                }
                const preferences = await readCapturePreferences();
                const analysis = item.analysis!;
                const matches = (analysis.matches as CaptureMatch[]).filter(match => !item.saved.includes(String(match.id)));
                if (!Array.isArray(message.selectedIds) || !message.selectedIds.length
                    || message.selectedIds.some((pid: unknown) => !matches.some(match => match.id === pid))) throw PublicErrors.exception('garmin-selection', 'Select current summit matches before opening drafts.');
                const waypoints = preferences.retainWaypoints ? Core.sanitizeWaypoints(analysis.waypoints as readonly RawWaypoint[] | undefined) : [];
                const route = Core.sanitizeTrack(analysis.route).segments;
                if (route.reduce((n: number, segment: unknown[]) => n + segment.length, 0) + waypoints.length > Core.MAX_UPLOAD_POINTS) throw new Error('Invalid retained route.');
                const upload = Core.serializeUploadGpx(route, waypoints);
                const id = makeId();
                await garminImports.store.mutate(current => {
                    const live = current.items[item.id];
                    if (current.epoch !== state.epoch || !live || live.handoff || live.phase === 'dismissed'
                        || (live.revision || 0) !== (item.revision || 0)) throw PublicErrors.exception('garmin-inbox-changed', 'The inbox changed. Review the activity again.');
                    current.items[item.id].handoff = { jobId: id, tabId, phase: 'preparing' };
                });
                try {
                    await installLifecycleJob({ id, sourceTabId: tabId, provider: 'garmin', activityId: item.id,
                        inboxActivityId: item.id, cid: item.cid, phase: 'ready', createdAt: now(), updatedAt: now(), expiresAt: now() + JOB_TTL_MS,
                        matches, selectedIds: [], capturePreferences: preferences, tripName: analysis.tripName,
                        nightsOut: analysis.nightsOut, dayStats: analysis.dayStats, trackSummary: analysis.trackSummary });
                    await installCapturePayload(tabId, id, upload, {},
                        preferences.removeGpxTimestamps ? Core.serializeUploadGpx(route, waypoints, { includeTimestamps: false }) : null);
                    await garminImports.store.mutate(current => {
                        if (current.epoch !== state.epoch || current.items[item.id]?.handoff?.jobId !== id) throw PublicErrors.exception('garmin-inbox-changed', 'The inbox changed. Review the activity again.');
                        current.items[item.id].handoff!.phase = 'opening';
                    });
                } catch (error) {
                    // No draft-opening call has occurred. Release only this
                    // operation's reservation; a failed cleanup remains durable.
                    try { await garminImports.store.mutate(current => {
                        if (current.items[item.id]?.handoff?.jobId === id) delete current.items[item.id].handoff;
                    }); } catch (cleanupError) { console.error('Better Peakbagger: Garmin setup cleanup failed', cleanupError); }
                    throw error;
                }
                return { ok: true, ...await openDraftsTransaction({ ...message, tabId } as WorkerMessage, tabId) };
            });
        },
    });
    const settingsFileRoutes = createSettingsFileRoutes({
        ext,
        customLayers: customOverlays,
        garmin: garminImports,
        verifyGithubConnection: githubRoutes.validateImportedConnection,
    } as unknown as Parameters<typeof createSettingsFileRoutes>[0]);
    const buddyMutations = createBuddyStore({ storage: ext.storage.local, settings: () => Settings.requireCurrent(), now });
    const buddyCache = createBuddyCacheStore({ storage: ext.storage.local, now });
    const {
        isOptionsPageUrl, forgetBetaSettingsTab, registerBetaSettingsTab, openBetaSettings, openDraftsManager,
    } = createOptionsTabRoutes({ ext, isPeakbaggerSender, isCustomMapSender: isPeakMapSender, isExtensionPage, trustedActions, publicFailure, readMap, mutateMap });

    ext.runtime.onMessage.addListener((message: WorkerMessage, sender: Sender, sendResponse: (response: unknown) => void) => {
        const run = async () => {
            const type = message?.type;
            if (Object.hasOwn(instagramFrames.handlers, type)) {
                const reply = await (instagramFrames.handlers as unknown as Record<string, RouteHandler>)[type](message, sender);
                if (type === 'INSTAGRAM_FRAME_CLAIM' && (reply as { ok?: boolean } | undefined)?.ok) await instagramDisplay.sync().catch(() => false);
                return reply;
            }
            if (type === 'INSTAGRAM_DISPLAY_SYNC') {
                if (!isExtensionPage(sender) || !isOptionsPageUrl(sender?.url)) return { ok: false };
                return { ok: true, allowed: await instagramDisplay.sync() };
            }
            if (type === 'INSTAGRAM_DISPLAY_STATE') {
                // MessageSender.tab.url is absent for some embedded extension
                // pages. This read-only boolean needs only our exact wrapper,
                // extension identity and child-frame identity, like its claim.
                const expected = new URL(ext.runtime.getURL('reports/instagram.html'));
                let actual: URL;try { actual = new URL(sender?.url as string); } catch { return { ok: false }; }
                if (sender.id !== ext.runtime.id || !Number.isInteger(sender.tab?.id) || !((sender.frameId as number) > 0)
                    || actual.protocol !== expected.protocol || actual.host !== expected.host || actual.pathname !== expected.pathname
                    || actual.username || actual.password || actual.search) return { ok: false };
                return { ok: true, allowed: await instagramDisplay.sync() };
            }
            if (typeof type === 'string' && type.startsWith('CUSTOM_PRIVATE_')) return customRelay.handle(message, sender);
            if (typeof type === 'string' && type.startsWith('CUSTOM_OVERLAYS_')) return customOverlays.handle(message, sender);
            if (typeof type === 'string' && type.startsWith('GARMIN_')) return garminImports.handle(message as unknown as Parameters<typeof garminImports.handle>[0], sender);
            if (Object.hasOwn(tileHandlers, type)) return tileHandlers[type](message, sender);
            if (captureControlTypes.has(type) && !isPopupPage(sender)) {
                return { ok: false, error: { code: 'forbidden' } };
            }
            // Account setup and navigation helpers are extension-page only;
            // neither the GitHub token nor the signed-in climber identity
            // crosses to a content script.
            if (githubRoutes.isExtensionOnly(type) && !isExtensionPage(sender)) {
                return { error: 'forbidden' };
            }
            if (type === 'PEAK_MAP_OPEN') return openPeakMapTab(sender);
            if (type === LIVE_PEAKS_REQUEST || type === LIVE_PEAKS_CANCEL) return peakMapMarkers.handle(message, sender);
            const settingsFileHandler = (settingsFileRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (settingsFileHandler) return settingsFileHandler(message, sender);
            const photoHandler = (photoRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (photoHandler) return photoHandler(message, sender);
            const openMeteoHandler = (openMeteoRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (openMeteoHandler) return openMeteoHandler(message, sender);
            const reportDraftHandler = (reportDraftRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (reportDraftHandler) return reportDraftHandler(message, sender);
            const githubHandler = (githubRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (githubHandler) return githubHandler(message, sender);
            const caltopoHandler = (caltopoRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (caltopoHandler) return caltopoHandler(message, sender);
            const alltrailsHandler = (alltrailsRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (alltrailsHandler) return alltrailsHandler(message, sender);
            const gaiaHandler = (gaiaRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (gaiaHandler) return gaiaHandler(message, sender);
            const onxHandler = (onxRoutes.handlers as unknown as Record<string, RouteHandler>)[type];
            if (onxHandler) return onxHandler(message, sender);
            switch (type) {
            case BUDDY_CACHE_MESSAGE:
                if (!isExtensionPage(sender) && !isPeakbaggerSender(sender)) {
                    return { ok: false, error: { code: 'forbidden', message: 'This page cannot refresh your Buddy List.' } };
                }
                return buddyCache.action(message);
            case BUDDY_MESSAGE:
                if (!isPeakbaggerSender(sender) || !Number.isInteger(sender.tab?.id)) {
                    return { ok: false, error: { code: 'forbidden', message: 'Use a Peakbagger climber action to change buddies.' } };
                }
                return buddyMutations.action(message, sender);
            case Ignored.MUTATE_MESSAGE:
            case Ignored.PREFERENCE_MESSAGE:
                if (!isExtensionPage(sender) && !isPeakbaggerSender(sender)) {
                    return { ok: false, error: { code: 'forbidden', message: 'This page cannot change climber lists.' } };
                }
                return type === Ignored.MUTATE_MESSAGE
                    ? ignoredMutations.mutate(message.mutation)
                    : ignoredMutations.preference(message.favoritesOnly);
            case 'SETTINGS_PATCH': {
                // The map can consent to terrain and remember its layer controls.
                const keys = message.patch && typeof message.patch === 'object' && !Array.isArray(message.patch)
                    ? Object.keys(message.patch) : [];
                const patch = message.patch as Record<string, unknown>;
                const standalonePatch = isPeakMapSender(sender) && keys.length > 0 && keys.every(key =>
                    peakMapSettings.has(key) || (key === 'mapLastLayer' && settingsSchema.peakMapRaster(patch[key]))
                    || (key === 'rememberedAscentMaptoolkit' && patch[key] === true));
                if (!isExtensionPage(sender) && !isPeakbaggerSender(sender) && !standalonePatch) {
                    return {
                        ok: false,
                        error: {
                            code: 'forbidden',
                            message: 'This page cannot change settings.',
                        },
                    };
                }
                // Settings alone decides which slope provider receives viewed areas.
                if (keys.includes('slopeSource') && !(isExtensionPage(sender) && isOptionsPageUrl(sender.url))) {
                    return { ok: false, error: { code: 'forbidden', message: 'Change the slope source in Settings.' } };
                }
                // The browser reports the installation type; no page may claim it.
                const accepted = Object.fromEntries(keys.filter(key => key !== 'developmentInstall').map(key => [key, patch[key]]));
                return { ok: true, settings: await Settings.applyPatch(accepted, {
                    onlyIfUnset: message.onlyIfUnset === true,
                    mapChoiceAt: typeof message.mapChoiceAt === 'number' ? message.mapChoiceAt : undefined,
                }) };
            }
            case FavoritesStore.MESSAGE_TYPE:
                if (!isExtensionPage(sender) && !isPeakbaggerSender(sender)) {
                    return {
                        ok: false,
                        error: {
                            code: 'forbidden',
                            message: 'This page cannot change favorite climbers.',
                        },
                    };
                }
                return favoriteMutations.mutate(message.mutation);
            case 'OPTIONS_TAB_REGISTER': return registerBetaSettingsTab(sender);
            case 'OPEN_BETA_SETTINGS': return openBetaSettings(message, sender);
            case 'OPEN_CUSTOM_LAYER_SETTINGS': return openBetaSettings(message, sender, { action: TrustedActions.ACTIONS.CUSTOM_LAYER_SETTINGS, section: 'custom-map-layers' });
            case 'OPEN_MAP_SETTINGS': return openBetaSettings(message, sender, { action: TrustedActions.ACTIONS.MAP_SETTINGS, section: 'map-chart-map' });
            case 'OPEN_DRAFTS_MANAGER': return openDraftsManager(message, sender);
            case 'CAPTURE_START': return startCapture(message);
            case 'CAPTURE_FOCUS_RECOVERY': return focusCaptureRecoveryTab(message, sender);
            case 'CAPTURE_STATUS': {
                const jobs = await readMap<CaptureJob>(JOBS_KEY);
                const job = jobs[Number(message.tabId)] || null;
                // Local-file GPX jobs belong to the ascent form, not the popup.
                return job && job.provider !== 'upload' ? publicJob(job) : null;
            }
            case 'GPX_PROCESS_START': return startGpxProcess(message, sender);
            case 'GPX_PROCESS_INVALIDATE': return invalidateGpxSelection(message, sender);
            case 'GPX_PROCESS_APPLY': return applyGpxProcess(message, sender);
            case 'CAPTURE_CANCEL': return cancelCapture(message);
            case 'CAPTURE_CLEAR': return clearCapture(message);
            case 'CAPTURE_SELECTION': return publicJob(await updateSelection(message));
            case 'CAPTURE_OPEN_DRAFTS': return openDrafts(message);
            case 'DRAFT_READY': return draftReady(message, sender);
            case 'DRAFT_PREVIEW_STARTED': return previewStarted(message, sender);
            case 'DRAFT_DAY_STATS_APPLIED': return dayStatsApplied(message, sender);
            case 'DRAFT_SAVE_CONTEXT': return draftSaveContext(message, sender);
            case 'DRAFT_SAVE_CONFIRMED': return draftSaveConfirmed(message, sender);
            case TrustedActions.ISSUE_TYPE: return trustedActions.issue(message, sender);
            case TrustedActions.BEGIN_TYPE: return trustedActions.begin(message, sender);
            case TrustedActions.END_TYPE: return trustedActions.end(message, sender);
            case 'MAP_LAYERS_HANDOFF_PREPARE': return mapLayerHandoff.prepare(message, sender);
            case 'MAP_LAYERS_HANDOFF_CONSUME': return mapLayerHandoff.consume(message, sender);
            case TerrainActivation.ISSUE_TYPE: return terrainActivation.issue(message as { action?: unknown }, sender);
            case TerrainActivation.CONSUME_TYPE: return terrainActivation.consumeFrame(message as { token?: unknown; action?: unknown }, sender);
            case 'VECTOR_MAP_ACTIVATION_ISSUE': return vectorActivation.issue(message as { action?: unknown }, sender);
            case 'VECTOR_MAP_ACTIVATION_CONSUME': return vectorActivation.consumeFrame(message as { token?: unknown; action?: unknown }, sender);
            case 'TERRAIN_PREFETCH': return terrainPrefetch.handle(message, sender);
            default: return null;
            }
        };
        run().then(sendResponse).catch(error => {
            sendResponse({
                phase: 'error',
                error: publicFailure(`runtime route ${message?.type || 'unknown'}`, error, PublicErrors.DEFAULT_ERROR)
            });
        });
        return true;
    });

    const cleanupRemovedTab = async (tabId: number) => {
        const removedDraft = await mutateMap(DRAFTS_KEY, (drafts: DraftMap) => {
            const value = drafts[tabId] || null;
            delete drafts[tabId];
            return value;
        });
        const remainingDrafts = await readMap<DraftRecord>(DRAFTS_KEY);
        const nextDraft = removedDraft && !removedDraft.complete
                && !orderedDrafts(remainingDrafts, removedDraft.jobId)
                    .some(candidate => !candidate.complete && compareDraftOrder(candidate, removedDraft) < 0)
            ? firstPendingDraft(remainingDrafts, removedDraft.jobId)
            : null;
        const removedPayloadKeys: (string | null)[] = [];
        await mutateMap(JOBS_KEY, (jobs: JobMap) => {
            if (jobs[tabId]) {
                const job = jobs[tabId];
                const hasPendingDraft = Object.values(remainingDrafts).some(draft => draft.jobId === job.id);
                if (hasPendingDraft) job.sourceClosed = true;
                else {
                    removedPayloadKeys.push(referencedPayloadKey(job));
                    delete jobs[tabId];
                }
            }
            if (removedDraft) {
                const sourceJob = Object.values(jobs).find(job => job.id === removedDraft.jobId);
                if (sourceJob && draftNeedsSaveVerification(removedDraft)) sourceJob.saveRecoveryRequired = true;
                const hasSiblingDraft = Object.values(remainingDrafts).some(draft => draft.jobId === removedDraft.jobId);
                if (sourceJob && !hasSiblingDraft) {
                    if (sourceJob.sourceClosed) {
                        removedPayloadKeys.push(referencedPayloadKey(sourceJob));
                        delete jobs[sourceJob.sourceTabId as number];
                    } else if (referencedPayloadKey(sourceJob)) {
                        sourceJob.phase = sourceJob.savedPeakIds?.length || sourceJob.saveRecoveryRequired ? 'opened' : 'ready';
                        sourceJob.openedDraftTabIds = [];
                        sourceJob.updatedAt = now();
                    }
                }
            }
        });
        await removePayloadKeys(removedPayloadKeys);
        await notifyDraftToProceed(nextDraft);
    };

    ext.tabs.onRemoved.addListener(tabId => {
        peakMapMarkers.forget(tabId);
        runDetachedCleanup('onX source cleanup', () => onxRoutes.forgetSource(tabId));
        runDetachedCleanup('Instagram tab cleanup', () => instagramFrames.forgetTab(tabId));
        customRelay.forgetTab(tabId);
        bcLandRoutes.cancelTab(tabId);
        stravaRoutes.cancelTab(tabId);
        recentHelperActivations.delete(tabId);
        recentHelperNavigations.delete(tabId);
        terrainActivation.forgetTab(tabId);
        vectorActivation.forgetTab(tabId);
        terrainPrefetch.forgetTab(tabId);
        runDetachedCleanup('temporary Peakbagger tab cleanup', () =>
            forgetPeakbaggerHelperLease(tabId));
        runDetachedCleanup('trusted action cleanup', () => trustedActions.forgetTab(tabId));
        runDetachedCleanup('settings tab cleanup', () => forgetBetaSettingsTab(tabId));
        runDetachedCleanup('photo tab cleanup', () => photoRoutes.forgetTab(tabId));
        runDetachedCleanup('report draft tab cleanup', () => reportDraftRoutes.forgetTab(tabId));
        runDetachedCleanup('capture tab cleanup', async () => {
            const [drafts, jobs] = await Promise.all([readMap<DraftRecord>(DRAFTS_KEY), readMap<CaptureJob>(JOBS_KEY)]);
            const sourceTabId = Number(drafts[tabId]?.sourceTabId ?? (jobs[tabId] ? tabId : NaN));
            if (!Number.isInteger(sourceTabId)) return;
            abortOwnedWork(sourceTabId, jobs[sourceTabId]?.id ?? null);
            invalidateLifecycle(sourceTabId);
            await serializeLifecycle(sourceTabId, () => cleanupRemovedTab(tabId));
        });
    });
    const resumeGarminOnVisit = async (tabId: number) => {
        if (!globalThis.indexedDB) return;
        const tab = await ext.tabs.get(tabId);
        if (!tab.active || tab.status !== 'complete' || !isPeakbaggerUrl(tab.url)) return;
        // A bare-host page cannot run the check itself: resume through any www
        // tab, or record that Peakbagger must be opened on www.
        await garminImports.peakbaggerVisited(canonicalPeakbaggerTab(tab) ? tabId : null);
    };
    // Returning to a window whose Peakbagger tab is already in view is a visit too.
    ext.windows?.onFocusChanged?.addListener(windowId => {
        if (!(windowId >= 0)) return; // WINDOW_ID_NONE: focus left the browser
        runDetachedCleanup('Garmin queue on Peakbagger window focus', async () => {
            const tab = (await ext.tabs.query({ active: true, windowId })).find(candidate => candidate.active);
            if (tab && Number.isInteger(tab.id)) await resumeGarminOnVisit(tab.id as number);
        });
    });
    ext.tabs.onActivated?.addListener(({ tabId }) => {
        runDetachedCleanup('Garmin queue on Peakbagger visit', () => resumeGarminOnVisit(tabId));
        rememberRecentHelperEvent(recentHelperActivations, tabId, true);
        runDetachedCleanup('temporary Peakbagger tab adoption', () =>
            markPeakbaggerHelperAdopted(tabId));
    });
    ext.tabs.onUpdated?.addListener((tabId, changeInfo) => {
        if (changeInfo?.status === 'complete') runDetachedCleanup('Garmin queue on Peakbagger load', () => resumeGarminOnVisit(tabId));
        if (changeInfo?.status === 'loading') {
            peakMapMarkers.forget(tabId);
            runDetachedCleanup('onX source navigation cleanup', () => onxRoutes.forgetSource(tabId));
            customRelay.forgetTab(tabId, false);
            runDetachedCleanup('Instagram navigation cleanup', () => instagramFrames.forgetTab(tabId));
            runDetachedCleanup('photo source navigation cleanup', () =>
                photoRoutes.forgetSourceTab(tabId));
        }
        if (changeInfo?.url) {
            rememberRecentHelperEvent(recentHelperNavigations, tabId, changeInfo.url);
            runDetachedCleanup('temporary Peakbagger tab navigation', () =>
                markPeakbaggerHelperAdopted(tabId, changeInfo.url));
        }
        if (changeInfo?.url && !isOptionsPageUrl(changeInfo.url)) {
            runDetachedCleanup('settings tab navigation cleanup', () => forgetBetaSettingsTab(tabId));
        }
    });

    // A storage event can be the event that wakes the MV3 worker.
    ext.storage.onChanged.addListener((changes, area) => {
        const change = changes[Settings.STORAGE_KEY];
        if (area !== 'sync' || !change) return;
        const enabled = (value: unknown) => (value as { rememberMapLayer?: unknown } | null)?.rememberMapLayer === true;
        if (enabled(change.oldValue) && !enabled(change.newValue)) {
            void Settings.forgetSyncedMapChoice().catch(error => console.error('Better Peakbagger: could not forget the map layer', error));
        }
    });
    ext.storage.onChanged.addListener(githubRoutes.onStorageChanged);
    Settings.subscribe(githubRoutes.onSettingsChanged);
    Settings.subscribe(() => runDetachedCleanup('Strava heatmap switch', stravaRoutes.settingsChanged));
    Settings.subscribe(() => { if (globalThis.indexedDB) runDetachedCleanup('Garmin preferences', garminImports.settingsChanged); });
    if (globalThis.indexedDB) runDetachedCleanup('Garmin startup', garminImports.reconcile);
    // Gives keys saved before the flag existed one; see imgbb-auth.ts.
    runDetachedCleanup('ImgBB key flag', () => ImgbbAuth.keyStore.syncFlag());
    // A prompt can be answered after the switch was turned off.
    ext.permissions?.onAdded?.addListener(() => runDetachedCleanup('Strava heatmap access granted', stravaRoutes.settingsChanged));
    ext.permissions?.onRemoved?.addListener(() => {
        runDetachedCleanup('Strava heatmap access change', stravaRoutes.accessChanged);
        if (globalThis.indexedDB) runDetachedCleanup('Garmin permission change', garminImports.accessChanged);
    });
    runDetachedCleanup('capture payload recovery', reconcileCapturePayloads);
    runDetachedCleanup('temporary Peakbagger tab recovery', () =>
        cleanupExpiredPeakbaggerHelperLeases(now()));
    ext.runtime.onInstalled?.addListener(() => {
        runDetachedCleanup('settings storage migration', async () => Settings.migrate(await readInstallation(ext.management)));
    });
    runDetachedCleanup('automatic backup watchdog startup', () =>
        githubRoutes.startAutomaticBackups());

    runDetachedCleanup('climber list transaction recovery', () => githubRoutes.startClimberLists());
    ext.runtime.onStartup?.addListener(() => {
        runDetachedCleanup('climber list browser startup', () => githubRoutes.startClimberLists({ startup: true }));
        runDetachedCleanup('automatic backup browser startup', () => githubRoutes.startAutomaticBackups());
        // Covers a first run whose installation check did not finish.
        runDetachedCleanup('installation type check', async () => Settings.applyPatch(await readInstallation(ext.management)));
    });

    if (ext.alarms) {
        // Creating a same-named alarm replaces it and restarts its period, and
        // this runs on every worker start; keep an existing five-minute alarm.
        const armCleanup = () => ext.alarms.create(CLEANUP_ALARM, { periodInMinutes: 5 });
        void Promise.resolve().then(() => typeof ext.alarms.get === 'function' ? ext.alarms.get(CLEANUP_ALARM) : undefined)
            .then(existing => { if (existing?.periodInMinutes !== 5) return armCleanup(); })
            .catch(armCleanup);
        ext.alarms.onAlarm.addListener(alarm => {
            if (alarm.name === GARMIN_ALARM) { void garminImports.check(false, true); return; }
            if (alarm.name === CLEANUP_ALARM) {
                runDetachedCleanup('expired capture cleanup', cleanup);
            }
            runDetachedCleanup('automatic GitHub backup', () => githubRoutes.onAlarm(alarm.name));
        });
    }
})();
