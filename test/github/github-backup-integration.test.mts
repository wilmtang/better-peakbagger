// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// End-to-end GitHub backup through the real built background worker: the
// save-time snapshot is stored, the saved ascent page asks for status, then
// GITHUB_BACKUP_ASCENT merges the snapshot with the page fields and pushes one
// commit through a scripted GitHub Git Data fetch (no network). Pins the merge
// (page wins on identity/peak, snapshot supplies the report), the commit
// payload, and that the snapshot is consumed and the token never leaves.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { IDBFactory } from 'fake-indexeddb';
import { createGarminStore, type GarminConnection } from '../../src/garmin/garmin-store.ts';
import type { GithubFetchResponse } from '../../src/github/github-api.ts';
import type { GithubRepoRecord } from '../../src/github/github-auth.ts';
import type { AscentBackupSnapshot } from '../../src/github/github-client.ts';
import type { SettingsData } from '../../src/settings/settings.ts';
import { deferred } from '../helpers/deferred.mts';
import { required } from '../helpers/required.mts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { settingsTransfer as Transfer } from '../../src/settings/settings-transfer.ts';
import { favoriteClimbers as Favorites, type FavoriteClimberEntry, type FavoriteClimbersList } from '../../src/favorites/favorite-climbers.ts';
import { githubWriteQueue as Queue } from '../../src/github/github-write-queue.ts';
import { readIgnoredSyncState, type IgnoredSyncState } from '../../src/background/climber-list-sync.ts';
import { SYNC_KEY as IGNORED_SYNC_KEY, IGNORED_KEY,
    parseBackup as parseIgnoredBackup } from '../../src/favorites/ignored-climbers.ts';

const workerBundle = await fs.readFile(process.env.BPB_GITHUB_WORKER_BUNDLE || new URL('../../dist/background.js', import.meta.url), 'utf8');

type Values = Record<string, unknown>;
type Sender = Values & { tab?: { id: number }; url?: string };
type Message = Values & { type: string };
type Account = { login: string; id?: number | null };
type AuthRecord = Values & {
    token?: string;
    account?: Account | null;
    repo?: GithubRepoRecord | null;
    installationId?: number | null;
};
type AutoBackupState = { signature?: string; scope?: string; syncedAt?: string; attempts?: number; needsReview?: boolean };
interface LocalValues extends Values {
    bpbGithubAuth?: AuthRecord | null;
    bpbGithubAuthEpoch?: number;
    bpbImgbbAuth?: { key: string; savedAt?: string | null } | null;
    bpbCustomMapOverlayPreferencesV1?: Record<string, number>;
    [IGNORED_SYNC_KEY]?: ReturnType<typeof readIgnoredSyncState>;
    bpbSettingsBackupState?: AutoBackupState;
    bpbFavoritesSyncState?: IgnoredSyncState<FavoriteClimberEntry>;
    bpbFavoriteClimbers?: FavoriteClimbersList;
}
interface SessionValues extends Values {
    bpbGithubSnapshots?: Record<string, { generation: string; savedAt: number; snapshot: ReturnType<typeof editSnapshot>['snapshot'] }>;
    bpbGithubAscentDeleteIntents?: Record<string, { state: string }>;
    bpbGithubAuthPending?: { deviceCode: string; nextPollAt: number };
}
interface WriteResult {
    commitUrl?: string | null;
    folder?: string;
    isUpdate?: boolean;
    count?: number;
    message?: string;
    items?: unknown[];
    path?: string;
    repo?: string;
    signature?: string;
    sha?: string;
    superseded?: boolean;
    removedFileCount?: number;
}
// The VM only exposes wire data. These are the fields this suite inspects across routes.
interface Reply extends Values {
    ok?: boolean;
    error?: string | { code?: string; message?: string; retryAfterSeconds?: number };
    result?: WriteResult;
    token?: string;
    grantToken?: string;
    repo?: GithubRepoRecord | null;
    account?: Account | null;
    content?: string | null;
    inspection?: { kind?: string };
    preview?: { id: string; kind: string; remote: FavoriteClimberEntry[] | null; deviceCount: number; githubCount: number };
    folders?: string[];
}
const errorCode = (reply: Reply) => typeof reply.error === 'object' ? reply.error?.code : undefined;

type MessageListener = (message: Message, sender: Sender, reply: (result: Reply) => void) => unknown;
type StorageChangeListener = (changes: Values, areaName: string) => unknown;
type AlarmListener = (alarm: { name: string }) => unknown;
type StorageGetHook = (keys: string | string[], values: LocalValues) => unknown;
type StorageSetHook = (patch: LocalValues, values: LocalValues) => unknown;
type GithubEndpoint = (method: string, path: string, body?: unknown) =>
    GithubFetchResponse | null | undefined | Promise<GithubFetchResponse | null | undefined>;
interface WorkerOptions {
    settings?: Partial<SettingsData> & Values;
    auth?: AuthRecord | null;
    github?: GithubEndpoint;
    githubPermission?: () => boolean;
    session?: SessionValues | null;
    local?: LocalValues | null;
    failLocalGetAfterClear?: boolean;
    localGetHook?: StorageGetHook | null;
    localSetHook?: StorageSetHook | null;
    syncReadFailures?: (Error | null)[];
    migrateFavorites?: boolean;
    fastAscentOperationTimeout?: boolean;
    clockNow?: number | null;
    garminDB?: IDBFactory | null;
    peakbaggerLoginHtml?: string;
}
interface GitTreeEntry { path: string; type?: string; mode?: string; content?: string; sha?: string | null }
interface GitTreeWrite { tree: GitTreeEntry[]; base_tree?: string }

const event = <Listener,>() => {
    const listeners: Listener[] = [];
    return { listeners, addListener: (listener: Listener) => listeners.push(listener) };
};
const respond = (status: number, body?: unknown): GithubFetchResponse => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? {})),
});
const waitFor = async (predicate: () => unknown, ms = 2000) => {
    const started = Date.now();
    while (!predicate()) {
        if (Date.now() - started > ms) throw new Error('waitFor timed out');
        await new Promise(resolve => setTimeout(resolve, 0));
    }
};
// Asserting that nothing happened has no postcondition to wait for, so the wait
// has to outlast every stage the work would pass through — including the window
// a root-file batch stays open for before it commits.
const settleQuietly = () =>
    new Promise(resolve => setTimeout(resolve, Queue.DEFAULT_COALESCE_WINDOW_MS + 100));

const createWorker = ({ settings = { enableGithubBackup: true }, auth = null, github, session: sharedSession = null,
    local: sharedLocal = null, failLocalGetAfterClear = false, localGetHook = null,
    localSetHook = null, syncReadFailures = [], migrateFavorites = false, githubPermission = () => true,
    fastAscentOperationTimeout = false, clockNow = null, garminDB = null,
    peakbaggerLoginHtml = '<div>Logged in: Test Climber | <a href="climber/climber.aspx?cid=900001">My Home Page</a></div>' }: WorkerOptions = {}) => {
    const session: SessionValues = sharedSession || {};
    const sync = { bpbSettings: structuredClone(settings) };
    const local: LocalValues = sharedLocal || (auth ? { bpbGithubAuth: structuredClone(auth) } : {});
    // Isolate unrelated transactions from startup sync. Migration tests start
    // with the real pre-upgrade state instead of pre-seeding the new preference.
    local[IGNORED_SYNC_KEY] ??= required(readIgnoredSyncState(undefined));
    if (!migrateFavorites && !local.bpbFavoritesSyncState) {
        local.bpbFavoritesSyncState = { ...required(readIgnoredSyncState(undefined)), base: null, pending: null, review: null };
    }
    const area = (values: Values, { failGetAfterClear = false, getHook = null, setHook = null }: {
        failGetAfterClear?: boolean; getHook?: StorageGetHook | null; setHook?: StorageSetHook | null;
    } = {}) => {
        let cleared = false;
        return {
            get: async (keys: string | string[]) => {
                if (failGetAfterClear && cleared) throw new Error('local read failed after clear');
                if (getHook) await getHook(keys, values);
                const requested = Array.isArray(keys) ? keys : [keys];
                return Object.fromEntries(requested.map(key => [key, structuredClone(values[key])]));
            },
            set: async (patch: Values) => {
                if (setHook) await setHook(structuredClone(patch), values);
                Object.assign(values, structuredClone(patch));
                if (Object.hasOwn(patch, 'bpbGithubAuth') && patch.bpbGithubAuth === null) cleared = true;
            },
            remove: async (key: string) => { delete values[key]; },
        };
    };
    const runtimeMessage = event<MessageListener>();
    const storageChanged = event<StorageChangeListener>();
    const syncArea = area(sync);
    const readSync = syncArea.get;
    let syncReadCount = 0;
    syncArea.get = async key => {
        const failure = syncReadFailures[syncReadCount++];
        if (failure) throw failure;
        return readSync(key);
    };
    const alarms = {
        created: [] as { name: string; info: { delayInMinutes?: number; periodInMinutes?: number } | null }[],
        create(name: string, info?: { delayInMinutes?: number; periodInMinutes?: number }) { this.created.push({ name, info: info || null }); },
        clear: async () => true,
        onAlarm: event<AlarmListener>(),
    };
    const browser = {
        permissions: {
            contains: async ({ origins }: { origins?: string[] }) =>
                origins?.length === 2 && origins.includes('https://github.com/*')
                && origins.includes('https://api.github.com/*') && githubPermission(),
        },
        storage: {
            session: area(session),
            sync: syncArea,
            local: area(local, {
                failGetAfterClear: failLocalGetAfterClear,
                getHook: localGetHook,
                setHook: localSetHook,
            }),
            onChanged: storageChanged,
        },
        runtime: {
            id: 'test',
            onMessage: runtimeMessage,
            getManifest: () => ({ version: '2.2.0' }),
            getURL: (p: string) => `chrome-extension://test/${p || ''}`,
        },
        tabs: { onRemoved: event() },
        alarms,
    };
    const githubCalls: { method: string; url: string; body: unknown }[] = [];
    const fetch = async (url: string | URL, init: { method?: string; body?: string } = {}) => {
        const method = init.method || 'GET';
        if (String(url) === 'https://www.peakbagger.com/Default.aspx') {
            return respond(200, peakbaggerLoginHtml);
        }
        let body: unknown = init.body;
        if (typeof body === 'string' && body) {
            try { body = JSON.parse(body); } catch { /* OAuth device flow is form-encoded. */ }
        }
        githubCalls.push({ method, url: String(url), body });
        assert.ok(github, 'fixture must route its GitHub requests');
        const reply = github(method, String(url).replace('https://api.github.com', '').split('?')[0], body);
        if (!reply) throw new Error(`unrouted ${method} ${url}`);
        return reply;
    };
    // A real service worker has timers; the worker uses them to hold a root-file
    // batch open briefly, to back off from a ref conflict, and to ride out a
    // transient GitHub failure on a repeatable read.
    //
    // That last backoff is the only one these tests would otherwise pay in real
    // seconds — a scripted 5xx GET is a normal fixture here — so it fires
    // immediately and its requested delays are recorded instead. The schedule
    // is still asserted, so shortening the test cannot quietly change the
    // shipped contract.
    const transientBackoffs: number[] = [];
    const TRANSIENT_DELAYS = new Set([400, 1200]);
    const workerSetTimeout = (callback: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
        if (fastAscentOperationTimeout && delay === 120_000) {
            return setTimeout(callback, 0, ...args);
        }
        if (TRANSIENT_DELAYS.has(delay)) {
            transientBackoffs.push(delay);
            return setTimeout(callback, 0, ...args);
        }
        return setTimeout(callback, delay, ...args);
    };
    const context = vm.createContext({
        browser, fetch, URL, URLSearchParams, Math, ...(garminDB ? { indexedDB: garminDB } : {}),
        Date: clockNow == null ? Date : class extends Date { static now() { return clockNow; } },
        console, structuredClone, AbortController,
        TextEncoder, TextDecoder, atob, btoa, crypto: globalThis.crypto,
        setTimeout: workerSetTimeout, clearTimeout,
    });
    context.globalThis = context;
    context.self = context;
    vm.runInContext(workerBundle, context, { filename: 'dist/background.js' });
    const listener = required(runtimeMessage.listeners[0]);
    const rawSend = (message: Message, sender: Sender = {}) => new Promise<Reply>(resolve => { listener(message, { id: 'test', ...(sender.tab ? { frameId: 0 } : {}), ...sender }, resolve); });
    let trustedActionSequence = 0;
    const send = async (message: Message, sender: Sender = {}) => {
        const action = message?.type === 'GITHUB_BACKUP_ASCENT' && !message.auto
            ? 'ascent-backup'
            : message?.type === 'GITHUB_BACKUP_PROFILE_BATCH'
                ? 'profile-backup'
                : null;
        if (action && !message.grantToken) {
            const generation = `test-${action}-${++trustedActionSequence}`;
            const issued = await rawSend({
                type: 'TRUSTED_ACTION_ISSUE',
                action,
                generation,
            }, sender);
            if (issued?.ok) {
                const begun = await rawSend({
                    type: 'TRUSTED_ACTION_BEGIN',
                    action,
                    generation,
                    activationToken: issued.token,
                }, sender);
                if (begun?.ok) message = { ...message, generation, grantToken: begun.grantToken };
            }
        }
        return rawSend(message, sender);
    };
    return {
        send, rawSend, session, local, sync, alarms, githubCalls, transientBackoffs,
        syncReadCount: () => syncReadCount,
        fireStorageChange: (changes: Values, areaName: string) => storageChanged.listeners.forEach(l => l(changes, areaName)),
        fireAlarm: (name: string) => alarms.onAlarm.listeners.forEach(l => l({ name })),
    };
};

// A scripted GitHub Git Data backend that records the tree it is asked to write.
const gitDataBackend = () => {
    const state: {
        blobs: Record<string, string>;
        contents: Record<string, string>;
        tree: GitTreeWrite | null;
        n: number;
        commits: number;
    } = { blobs: {}, contents: {}, tree: null, n: 0, commits: 0 };
    const handler: GithubEndpoint = (method, path, body) => {
        if (method === 'GET' && path === '/repos/me/backup') return respond(200, { default_branch: 'main', archived: false, permissions: { push: true } });
        if (method === 'GET' && path === '/repos/me/backup/git/ref/heads/main') return respond(200, { object: { sha: 'C0' } });
        if (method === 'GET' && path === '/repos/me/backup/git/commits/C0') return respond(200, { sha: 'C0', tree: { sha: 'T0' } });
        if (method === 'GET' && path === '/repos/me/backup/git/trees/T0') return respond(200, { tree: [] });
        if (method === 'POST' && path === '/repos/me/backup/git/blobs') {
            assert.ok(body && typeof body === 'object' && 'content' in body && typeof body.content === 'string');
            const sha = `blob${++state.n}`;
            state.blobs[sha] = body.content;
            return respond(201, { sha });
        }
        if (method === 'POST' && path === '/repos/me/backup/git/trees') {
            assert.ok(body && typeof body === 'object' && 'tree' in body && Array.isArray(body.tree));
            const tree = body as GitTreeWrite;
            state.tree = tree;
            for (const entry of tree.tree) {
                if (typeof entry.content === 'string') state.contents[entry.path] = entry.content;
                else if (entry.sha && state.blobs[entry.sha]) state.contents[entry.path] = state.blobs[entry.sha];
            }
            return respond(201, { sha: 'T1' });
        }
        if (method === 'POST' && path === '/repos/me/backup/git/commits') {
            state.commits += 1;
            return respond(201, { sha: 'C1', html_url: 'https://github.com/me/backup/commit/C1' });
        }
        if (method === 'PATCH' && path === '/repos/me/backup/git/refs/heads/main') return respond(200, { object: { sha: 'C1' } });
        return null;
    };
    return { handler, state };
};

// A persistent root-file view: unlike the minimal ascent writer fixture, every
// later read sees previous commits and out-of-band changes from another device.
const rootDataBackend = () => {
    const backend = gitDataBackend();
    return { state: backend.state, handler(method: string, path: string, body?: unknown) {
        if (method === 'GET' && path.endsWith('/git/trees/T0')) return respond(200, { tree:
            Object.entries(backend.state.contents).map(([name, content]) => ({
                path: name, type: 'blob', sha: encodeURIComponent(name), size: Buffer.byteLength(content),
            })) });
        if (method === 'GET' && path.includes('/git/blobs/')) {
            const name = decodeURIComponent(path.split('/git/blobs/')[1]);
            const text = backend.state.contents[name];
            return respond(200, name === '.better-peakbagger.json'
                ? { encoding: 'base64', content: Buffer.from(text).toString('base64') } : text);
        }
        return backend.handler(method, path, body);
    } };
};

const AUTH = { token: 'gho_secret', repo: { owner: 'me', name: 'backup', branch: 'main', fullName: 'me/backup' }, account: { login: 'me' } };
// A successful ascentedit.aspx save navigates the originating tab to the saved
// ascent page. Keep that tab identity unless a test is explicitly exercising a
// different tab or cross-document fallback.
const PEAK_SENDER = { tab: { id: 4 }, url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=7654321' };
const EDIT_SENDER = { tab: { id: 4 }, url: 'https://www.peakbagger.com/climber/ascentedit.aspx?cid=900001&pid=2296' };
const LIST_SENDER = { tab: { id: 6 }, url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999' };
const EXTENSION_SENDER = { url: 'chrome-extension://test/options/options.html' };

const SUBMITTED_REPORT = '[b]Great climb[/b] under blue skies.';
type SnapshotAscent = NonNullable<AscentBackupSnapshot['ascent']> & { id: number | null };
const editSnapshot = () => ({
    attemptId: 'save-attempt-1',
    key: '900001|2296|2026-07-12',
    identity: { climberId: 900001, ascentId: null as number | null, peakId: 2296, date: '2026-07-12' },
    snapshot: {
        ascent: { id: null, date: '2026-07-12', suffix: '', gainFt: '9000', route: 'Disappointment Cleaver', gear: ['Ice Axe'] } as SnapshotAscent,
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: '**Great climb** under blue skies.' },
        backup: { extensionVersion: '2.2.0', syncedAt: null },
    },
});
const storedSnapshotKey = (snapshot = editSnapshot(), sender = EDIT_SENDER) => `${snapshot.key}|tab:${sender.tab.id}`;

test('the worker rejects manual backup mutations without consumed trusted-action grants', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const result = await worker.rawSend({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: {
            ascent: { id: 7654321, date: '2026-07-12' },
            peak: { id: 2296, name: 'Mount Rainier' },
        },
    }, PEAK_SENDER);

    assert.equal(result.ok, false);
    assert.equal(errorCode(result), 'activation-required');
    assert.equal(worker.githubCalls.length, 0);

    const profile = await worker.rawSend({
        type: 'GITHUB_BACKUP_PROFILE_BATCH',
        entries: [{
            aid: 7654321,
            snapshot: {
                ascent: { id: 7654321, date: '2026-07-12' },
                peak: { id: 2296, name: 'Mount Rainier' },
            },
            gpx: null,
        }],
    }, LIST_SENDER);
    assert.equal(profile.ok, false);
    assert.equal(errorCode(profile), 'activation-required');
    assert.equal(worker.githubCalls.length, 0);
});

test('a saved ascent is backed up: snapshot + page merge, one commit, snapshot consumed', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });

    // 1. The edit page stores the save-time snapshot.
    const stored = await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, EDIT_SENDER);
    assert.equal(stored.ok, true);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()]);

    // 2. The saved ascent page checks status.
    const status = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, PEAK_SENDER);
    assert.equal(status.enabled, true);
    assert.equal(status.connected, true);
    assert.equal(required(status.repo).fullName, 'me/backup');
    assert.equal('token' in status, false, 'status must never expose the token');

    // 3. The saved ascent page pushes the backup. The new aid (7654321) and the
    //    fuller peak metadata come from the page; the report from the snapshot.
    const result = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: {
            ascent: {
                id: 7654321,
                date: '2026-07-12',
                suffix: '',
                type: 'Successful Ascent (stood on the summit)',
                gainFt: '9000',
                route: 'Disappointment Cleaver',
                gear: ['Ice Axe'],
            },
            peak: { id: 2296, name: 'Mount Rainier', elevationFt: 14411, location: 'Washington, USA' },
            report: { submitted: SUBMITTED_REPORT, markdown: '' },
        },
        gpx: '<gpx><trk></trk></gpx>',
    }, PEAK_SENDER);

    assert.equal(result.ok, true);
    assert.equal(required(result.result).commitUrl, 'https://github.com/me/backup/commit/C1');
    assert.equal(required(result.result).isUpdate, false);
    assert.equal(required(result.result).folder, '2026-07-12-mount-rainier-a7654321');

    // The one tree carries the repository marker and all three ascent files.
    const paths = required(backend.state.tree).tree.map(e => e.path).sort();
    assert.deepEqual(paths, [
        '.better-peakbagger.json',
        '2026-07-12-mount-rainier-a7654321/ascent.json',
        '2026-07-12-mount-rainier-a7654321/report.md',
        '2026-07-12-mount-rainier-a7654321/track.gpx',
    ]);

    // ascent.json merges page peak metadata with the snapshot's entered fields.
    const jsonBlob = required(required(Object.entries(backend.state.contents).find(([path]) => path.endsWith('/ascent.json'))))[1];
    const json = JSON.parse(jsonBlob);
    assert.equal(json.ascent.id, 7654321);
    assert.equal(json.ascent.gainFt, 9000);
    assert.equal(json.peak.elevationFt, 14411);
    assert.equal(json.peak.location, 'Washington, USA');
    assert.equal(json.backup.extensionVersion, '2.2.0');
    assert.ok(json.backup.syncedAt, 'syncedAt is stamped at push time');

    // report.md carries the snapshot's resolved Markdown body.
    const mdBlob = required(required(Object.entries(backend.state.contents).find(([path]) => path.endsWith('/report.md'))))[1];
    assert.match(mdBlob, /\*\*Great climb\*\* under blue skies\./);

    // The snapshot has served its purpose and is dropped.
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()], undefined);
});

test('the worker compares a complete owner page with GitHub without writing', async () => {
    const backend = gitDataBackend();
    const writer = createWorker({ auth: AUTH, github: backend.handler });
    const page = {
        ascent: {
            id: 7654321,
            date: '2026-07-12',
            suffix: '',
            type: 'Successful Ascent (stood on the summit)',
            route: 'Disappointment Cleaver',
        },
        peak: { id: 2296, name: 'Mount Rainier', elevationFt: 14411, location: 'Washington, USA' },
        report: { submitted: SUBMITTED_REPORT, markdown: '**Great climb** under blue skies.' },
    };
    const gpx = '<gpx><metadata><author><name><![CDATA[Zihao Deng]]></name></author></metadata><trk></trk></gpx>';
    const pushed = await writer.send({
        type: 'GITHUB_BACKUP_ASCENT', pageComplete: true, page, gpx,
    }, PEAK_SENDER);
    assert.equal(pushed.ok, true);

    const folder = required(required(pushed.result).folder);
    const owned = Object.entries(backend.state.contents)
        .filter(([filePath]) => filePath.startsWith(`${folder}/`));
    let writes = 0;
    let holdComparison = false;
    let comparisonHeld = false;
    const releaseComparison = deferred();
    const reader = createWorker({ auth: AUTH, github: (method, requestPath) => {
        if (method !== 'GET') writes += 1;
        if (method === 'GET' && requestPath === '/repos/me/backup') {
            return respond(200, { default_branch: 'main', archived: false, permissions: { push: true } });
        }
        if (method === 'GET' && requestPath === '/repos/me/backup/git/ref/heads/main') {
            return respond(200, { object: { sha: 'C1' } });
        }
        if (method === 'GET' && requestPath === '/repos/me/backup/git/commits/C1') {
            return respond(200, { sha: 'C1', tree: { sha: 'TROOT' } });
        }
        if (method === 'GET' && requestPath === '/repos/me/backup/git/trees/TROOT') {
            return respond(200, { tree: [
                { path: '.better-peakbagger.json', type: 'blob', sha: 'marker' },
                { path: folder, type: 'tree', sha: 'TFOLDER' },
            ] });
        }
        if (method === 'GET' && requestPath === '/repos/me/backup/git/blobs/marker') {
            return respond(200, {
                encoding: 'base64',
                content: Buffer.from(backend.state.contents['.better-peakbagger.json']).toString('base64'),
            });
        }
        if (method === 'GET' && requestPath === '/repos/me/backup/git/trees/TFOLDER') {
            return respond(200, { tree: owned.map(([filePath], index) => ({
                path: filePath.slice(folder.length + 1),
                type: 'blob',
                sha: `owned${index}`,
            })) });
        }
        const blobMatch = requestPath.match(/\/git\/blobs\/owned(\d+)$/);
        if (method === 'GET' && blobMatch) {
            if (holdComparison) {
                holdComparison = false;
                comparisonHeld = true;
                return releaseComparison.promise.then(() => respond(200, {
                    encoding: 'base64', content: Buffer.from(owned[Number(blobMatch[1])][1]).toString('base64'),
                }));
            }
            return respond(200, {
                encoding: 'base64', content: Buffer.from(owned[Number(blobMatch[1])][1]).toString('base64'),
            });
        }
        return null;
    } });

    await reader.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, EDIT_SENDER);
    assert.ok(required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()]);

    const current = await reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page, gpx,
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(current), { ok: true, current: true });
    assert.ok(required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()],
        'an ordinary passive comparison must preserve the exact Markdown snapshot');

    const renamedAccount = await reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page,
        gpx: gpx.replace('Zihao Deng', 'Zihao D'),
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(renamedAccount), { ok: true, current: true },
        'a generated GPX author rename must not re-offer backup for an unchanged ascent');

    holdComparison = true;
    const olderComparison = reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page, gpx, reconcile: true,
    }, PEAK_SENDER);
    await waitFor(() => comparisonHeld);
    const previousGeneration = required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()].generation;
    await reader.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, EDIT_SENDER);
    const replacementGeneration = required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()].generation;
    assert.notEqual(replacementGeneration, previousGeneration);
    releaseComparison.resolve();
    assert.equal((await olderComparison).current, true);
    assert.equal(required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()].generation, replacementGeneration,
        'a comparison must not consume a snapshot captured while its read was pending');

    const reconciled = await reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page, gpx, reconcile: true,
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(reconciled), { ok: true, current: true });
    assert.equal(required(reader.session.bpbGithubSnapshots)[storedSnapshotKey()], undefined,
        'outcome reconciliation consumes a snapshot only after the complete remote payload matches');

    const changedPage = structuredClone(page);
    changedPage.ascent.route = 'Emmons Glacier';
    const changed = await reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page: changedPage, gpx,
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(changed), { ok: true, current: false });
    assert.equal(writes, 0, 'passive comparison must issue no GitHub mutations');

    const forbidden = await reader.send({
        type: 'GITHUB_CHECK_ASCENT_BACKUP', pageComplete: true, page, gpx,
    }, { tab: { id: 1 }, url: 'https://evil.example/ascent.aspx' });
    assert.equal(errorCode(forbidden), 'forbidden');
});

for (const change of ['repository', 'branch', 'authorization', 'missing'] as const) {
    test(`profile backup refuses to change destinations between batches (${change})`, async () => {
        const worker = createWorker({ auth: AUTH, github: gitDataBackend().handler });
        const shown = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, LIST_SENDER);
        const scope = change === 'missing' ? undefined : shown.scope;
        const entries = [{ aid: 1, snapshot: { ascent: { id: 1 }, peak: { id: 2, name: 'Peak' } } }];
        if (change !== 'missing') {
            const first = await worker.send({ type: 'GITHUB_BACKUP_PROFILE_BATCH', entries, scope }, LIST_SENDER);
            assert.equal(first.ok, true);
        }
        if (change === 'repository') worker.local.bpbGithubAuth = {
            ...AUTH, repo: { ...AUTH.repo, name: 'other', fullName: 'me/other' },
        };
        if (change === 'branch') worker.local.bpbGithubAuth = { ...AUTH, repo: { ...AUTH.repo, branch: 'other' } };
        if (change === 'authorization') worker.local.bpbGithubAuthEpoch = 1;
        const before = worker.githubCalls.length;
        const folders = await worker.send({ type: 'GITHUB_BACKUP_PROFILE_STATUS', scope }, LIST_SENDER);
        const batch = await worker.send({ type: 'GITHUB_BACKUP_PROFILE_BATCH', scope, entries }, LIST_SENDER);
        assert.equal(worker.githubCalls.length, before, 'no listing or uploading to a destination that was not reviewed');
        assert.equal(errorCode(folders), 'superseded');
        assert.equal(errorCode(batch), 'superseded');
    });
}

test('profile preflight lists repository folders without exposing the token', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const shown = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, LIST_SENDER);
    assert.equal(shown.scope, JSON.stringify([0, 'me', 'backup', 'main']));
    assert.equal('scope' in await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, PEAK_SENDER), false);
    const status = await worker.send({ type: 'GITHUB_BACKUP_PROFILE_STATUS', scope: shown.scope }, LIST_SENDER);
    assert.equal(status.ok, true);
    assert.deepEqual(Array.from(required(status.folders)), []);
    assert.equal('token' in status, false);

});

test('options summary reports only the marker-validated ascent count', async () => {
    const marker = `${JSON.stringify({
        schemaVersion: 1,
        type: 'better-peakbagger-backup',
        layout: 'repository-root',
    }, null, 2)}\n`;
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/backup') {
            return respond(200, { default_branch: 'main', archived: false, permissions: { push: true } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/ref/heads/main') {
            return respond(200, { object: { sha: 'C0' } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/commits/C0') {
            return respond(200, { tree: { sha: 'T0' } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/trees/T0') {
            return respond(200, { tree: [
                { path: '.better-peakbagger.json', type: 'blob', sha: 'marker' },
                { path: '2026-01-01-one-a1', type: 'tree', sha: 'F1' },
                { path: '2026-01-02-two-a2', type: 'tree', sha: 'F2' },
                { path: 'settings.json', type: 'blob', sha: 'settings' },
            ] });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/blobs/marker') {
            return respond(200, { encoding: 'base64', content: Buffer.from(marker).toString('base64') });
        }
        return null;
    };
    const worker = createWorker({ auth: AUTH, github });

    const summary = structuredClone(await worker.send({ type: 'GITHUB_ASCENT_BACKUP_SUMMARY' }, EXTENSION_SENDER));
    assert.deepEqual(summary, { ok: true, count: 2 });
    assert.equal('folders' in summary, false);
    assert.equal('token' in summary, false);

    const forbidden = await worker.send({ type: 'GITHUB_ASCENT_BACKUP_SUMMARY' }, PEAK_SENDER);
    assert.equal(forbidden.error, 'forbidden');
});

test('profile backfill validates and commits multiple ascents as one batch', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const entries = [7654321, 7654322].map((aid, index) => ({
        aid,
        snapshot: {
            ascent: { id: aid, date: `2026-07-${12 + index}`, suffix: '' },
            peak: { id: 2296 + index, name: `Peak ${index + 1}` },
            report: { submitted: SUBMITTED_REPORT, markdown: `Report ${index + 1}` },
            backup: { extensionVersion: '', syncedAt: null },
        },
        gpx: null,
    }));
    const { scope } = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, LIST_SENDER);
    const result = await worker.send({ type: 'GITHUB_BACKUP_PROFILE_BATCH', entries, scope }, LIST_SENDER);

    assert.equal(result.ok, true);
    assert.equal(required(result.result).count, 2);
    assert.equal(required(result.result).message, 'Back up 2 ascents and TRs');
    assert.equal(required(required(result.result).items).length, 2);
    assert.equal(required(backend.state.tree).tree.filter(entry => entry.path.endsWith('/ascent.json')).length, 2);
    assert.equal(required(backend.state.tree).tree.filter(entry => entry.path.endsWith('/report.md')).length, 2);
});

test('profile batches reject duplicate identities and more than ten entries before writing', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const entry = {
        aid: 7,
        snapshot: { ascent: { id: 7 }, peak: { id: 8, name: 'Peak' }, report: { submitted: SUBMITTED_REPORT, markdown: '' } },
    };
    const duplicate = await worker.send({
        type: 'GITHUB_BACKUP_PROFILE_BATCH', entries: [structuredClone(entry), structuredClone(entry)],
    }, LIST_SENDER);
    assert.equal(duplicate.ok, false);
    assert.equal(errorCode(duplicate), 'no-data');

    const oversized = await worker.send({
        type: 'GITHUB_BACKUP_PROFILE_BATCH',
        entries: Array.from({ length: 11 }, (_, index) => ({
            aid: index + 1,
            snapshot: { ascent: { id: index + 1 }, peak: { id: index + 20, name: 'Peak' } },
        })),
    }, LIST_SENDER);
    assert.equal(oversized.ok, false);
    assert.equal(errorCode(oversized), 'no-data');
    assert.equal(backend.state.tree, null);
});

test('the worker serializes competing profile batches before either reads the branch', async () => {
    let currentCommit = 'C0';
    let authReads = 0;
    const repoHeads: string[] = [];
    let treeNumber = 0;
    let commitNumber = 0;
    const firstTreeStarted = deferred<void>();
    const firstTreeGate = deferred<void>();
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/backup') {
            repoHeads.push(currentCommit);
            return respond(200, { default_branch: 'main', archived: false, permissions: { push: true } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/ref/heads/main') {
            return respond(200, { object: { sha: currentCommit } });
        }
        if (method === 'GET' && path.startsWith('/repos/me/backup/git/commits/C')) {
            const sha = required(path.split('/').at(-1));
            return respond(200, { sha, tree: { sha: `T${sha.slice(1)}` } });
        }
        if (method === 'GET' && path.startsWith('/repos/me/backup/git/trees/T')) return respond(200, { tree: [] });
        if (method === 'POST' && path === '/repos/me/backup/git/trees') {
            treeNumber += 1;
            if (treeNumber === 1) {
                firstTreeStarted.resolve();
                return firstTreeGate.promise.then(() => respond(201, { sha: 'T1' }));
            }
            return respond(201, { sha: `T${treeNumber}` });
        }
        if (method === 'POST' && path === '/repos/me/backup/git/commits') {
            commitNumber += 1;
            return respond(201, { sha: `C${commitNumber}`, html_url: `u${commitNumber}` });
        }
        if (method === 'PATCH' && path === '/repos/me/backup/git/refs/heads/main') {
            currentCommit = `C${commitNumber}`;
            return respond(200, { object: { sha: currentCommit } });
        }
        return null;
    };
    const worker = createWorker({ auth: AUTH, github,
        localGetHook: keys => { if ([keys].flat().includes('bpbGithubAuth')) authReads++; },
    });
    const { scope } = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, LIST_SENDER);
    const message = (aid: number) => ({
        type: 'GITHUB_BACKUP_PROFILE_BATCH', scope,
        entries: [{
            aid,
            snapshot: { ascent: { id: aid }, peak: { id: aid + 100, name: `Peak ${aid}` }, report: { submitted: SUBMITTED_REPORT, markdown: '' } },
        }],
    });

    const first = worker.send(message(1), LIST_SENDER);
    await firstTreeStarted.promise;
    const readsBeforeSecond = authReads;
    const second = worker.send(message(2), LIST_SENDER);
    try {
        await waitFor(() => authReads > readsBeforeSecond);
        assert.deepEqual(repoHeads, ['C0'], 'the authorized second writer must wait to resolve the repository');
    } finally {
        firstTreeGate.resolve();
    }
    const [firstResult, secondResult] = await Promise.all([first, second]);

    assert.equal(firstResult.ok, true);
    assert.equal(secondResult.ok, true);
    assert.deepEqual(repoHeads, ['C0', 'C1']);
    assert.equal(currentCommit, 'C2');
});

const favoriteFile = 'favorite-climbers.json';
const favorite = (cid: number, name = `Climber ${cid}`): FavoriteClimberEntry => ({ cid, name, addedAt: cid, source: 'manual' });
const favoriteBackup = (entries: FavoriteClimberEntry[]) =>
    Favorites.serializeBackup(Favorites.buildBackupPayload({ schemaVersion: 1, entries }, { exportedAt: '2026-10-23T12:00:00Z' }));
const favoritesAction = (action: string, options: Values = {}) => ({ type: 'GITHUB_CLIMBER_LISTS', list: 'favorites', action, ...options });
const listControls = (action: string) => ({ type: 'GITHUB_CLIMBER_LISTS', action });
const readFavoriteFile = (backend: ReturnType<typeof rootDataBackend>): FavoriteClimberEntry[] => {
    const parsed = Favorites.parseBackup(backend.state.contents[favoriteFile]);
    assert.ok(parsed.ok);
    return parsed.favorites.entries;
};

test('favorites backup and restore stay extension-only and independent of the ascent backup gate', async () => {
    const backend = rootDataBackend();
    const initial = [favorite(7)];
    const worker = createWorker({
        settings: { enableGithubBackup: false }, github: backend.handler,
        local: { bpbGithubAuth: structuredClone(AUTH), bpbFavoriteClimbers: { schemaVersion: 1, entries: initial } },
    });
    const backup = await worker.send(favoritesAction('backup'), EXTENSION_SENDER);
    assert.equal(backup.ok, true, JSON.stringify(backup));
    assert.deepEqual(readFavoriteFile(backend), initial);
    assert.deepEqual(worker.local.bpbFavoritesSyncState?.base, initial);
    assert.equal(backend.state.commits, 1);
    assert.ok(!JSON.stringify(backup).includes(AUTH.token));

    backend.state.contents[favoriteFile] = favoriteBackup([]);
    const restore = await worker.send(favoritesAction('restore'), EXTENSION_SENDER);
    assert.equal(restore.ok, true);
    assert.equal(restore.preview?.kind, 'restore');
    assert.equal(restore.preview?.githubCount, 0);
    assert.deepEqual(worker.local.bpbFavoriteClimbers?.entries, initial);
    assert.ok(!JSON.stringify(restore).includes(AUTH.token));

    const confirm = favoritesAction('confirm', { reviewId: required(restore.preview).id, mode: 'github' });
    assert.equal((await worker.send(confirm, PEAK_SENDER)).error, 'forbidden');
    assert.equal((await worker.send(confirm, EXTENSION_SENDER)).ok, true);
    assert.deepEqual(worker.local.bpbFavoriteClimbers?.entries, []);
    assert.equal(backend.state.commits, 1, 'restoring an empty backup writes only to this device');
});

test('upgrade preserves legacy favorites consent and ignored sync independently', async () => {
    for (const autoFavoritesBackup of [true, false]) {
        const backend = rootDataBackend();
        const ignored = { cid: 1, name: 'Ignored', addedAt: 1 };
        const entries = [{ ...favorite(3), source: 'buddy' as const }];
        const worker = createWorker({
            settings: { autoFavoritesBackup, enableGithubBackup: false }, migrateFavorites: true,
            local: {
                bpbGithubAuth: structuredClone(AUTH),
                [IGNORED_SYNC_KEY]: { ...required(readIgnoredSyncState(undefined)), enabled: !autoFavoritesBackup },
                [IGNORED_KEY]: { schemaVersion: 1, revision: 1, entries: [ignored] },
                bpbFavoriteClimbers: { schemaVersion: 1, entries },
            }, github: backend.handler,
        });
        const status = await worker.send(listControls('status'), EXTENSION_SENDER);
        assert.equal(status.favorites, autoFavoritesBackup);
        assert.equal(status.ignored, !autoFavoritesBackup);
        if (autoFavoritesBackup) {
            await waitFor(() => worker.local.bpbFavoritesSyncState?.phase === 'synced');
            assert.deepEqual(readFavoriteFile(backend), entries);
            assert.equal(backend.state.contents['ignored-climbers.json'], undefined);
        } else {
            await waitFor(() => worker.local[IGNORED_SYNC_KEY]?.phase === 'synced');
            assert.deepEqual(parseIgnoredBackup(backend.state.contents['ignored-climbers.json']), [ignored]);
            assert.equal(backend.state.contents[favoriteFile], undefined);
        }
    }
});

test('migration preserves post-backup removals only for the matching legacy file and connection', async () => {
    const remote = [favorite(11), favorite(3)];
    const retained = [favorite(11)];
    const signature = Favorites.backupSignature({ schemaVersion: 1, entries: remote });
    for (const [epoch, legacySignature, expectRemoval] of [
        [7, signature, true],
        [6, signature, false],
        [7, Favorites.backupSignature({ schemaVersion: 1, entries: retained }), false],
    ] as const) {
        const backend = rootDataBackend();
        backend.state.contents[favoriteFile] = favoriteBackup(remote);
        const worker = createWorker({
            settings: { autoFavoritesBackup: true }, migrateFavorites: true,
            local: {
                bpbGithubAuth: structuredClone(AUTH), bpbGithubAuthEpoch: 7,
                bpbFavoritesBackupState: { signature: legacySignature, scope: JSON.stringify([epoch, 'me', 'backup', 'main']) },
                bpbFavoriteClimbers: { schemaVersion: 1, entries: retained },
            }, github: backend.handler,
        });
        await waitFor(() => worker.local.bpbFavoritesSyncState?.phase === 'synced');
        const expectedIds = new Set(expectRemoval ? [11] : [3, 11]);
        assert.deepEqual(new Set(readFavoriteFile(backend).map(entry => entry.cid)), expectedIds);
        assert.deepEqual(new Set(worker.local.bpbFavoriteClimbers?.entries.map(entry => entry.cid)), expectedIds);
    }
});

test('favorites changes travel between devices through the change and periodic alarms', async () => {
    const backend = rootDataBackend();
    const first = createWorker({ auth: AUTH, github: backend.handler });
    const second = createWorker({ auth: AUTH, github: backend.handler });
    for (const worker of [first, second]) {
        const enabled = await worker.send(listControls('enable'), EXTENSION_SENDER);
        assert.equal(enabled.favorites, true);
        assert.equal(enabled.ignored, true);
        assert.equal((await worker.send(favoritesAction('sync'), EXTENSION_SENDER)).ok, true);
    }
    assert.deepEqual(readFavoriteFile(backend), [], 'an empty list can establish a common baseline');
    const edits = [favorite(8), favorite(9)];
    const mutate = async (worker: ReturnType<typeof createWorker>, mutation: Values) => {
        const result = await worker.send({ type: 'FAVORITES_MUTATE', mutation }, EXTENSION_SENDER);
        assert.ok(result.ok, JSON.stringify(result));
        const alarmCount = worker.alarms.created.length;
        worker.fireStorageChange({ bpbFavoriteClimbers: { newValue: worker.local.bpbFavoriteClimbers } }, 'local');
        await waitFor(() => worker.alarms.created.slice(alarmCount).some(alarm => alarm.name === 'bpb-favorites-sync-changes'));
        worker.fireAlarm('bpb-favorites-sync-changes');
        await waitFor(() => worker.local.bpbFavoritesSyncState?.phase === 'synced');
    };
    for (const entry of edits) await mutate(first, { kind: 'add', entry });
    second.fireAlarm('bpb-favorites-sync');
    await waitFor(() => second.local.bpbFavoriteClimbers?.entries.length === 2);
    await mutate(second, { kind: 'remove', cid: 8 });
    first.fireAlarm('bpb-favorites-sync');
    await waitFor(() => first.local.bpbFavoriteClimbers?.entries.length === 1);
    assert.deepEqual(first.local.bpbFavoriteClimbers?.entries, [favorite(9)]);
    assert.deepEqual(readFavoriteFile(backend), [favorite(9)]);

    const disabled = await second.send(listControls('disable'), EXTENSION_SENDER);
    assert.equal(disabled.favorites, false);
    assert.equal(disabled.ignored, false);
    backend.state.contents[favoriteFile] = favoriteBackup([]);
    const before = second.githubCalls.length;
    second.fireAlarm('bpb-favorites-backup');
    second.fireAlarm('bpb-favorites-sync');
    await settleQuietly();
    assert.equal(second.githubCalls.length, before, 'a disabled device ignores queued and retired alarms');
    assert.deepEqual(second.local.bpbFavoriteClimbers?.entries, [favorite(9)]);
});

test('revoked GitHub host access stops both list alarms and manual transfers but allows opt-out', async () => {
    let granted = true;
    const worker = createWorker({ auth: AUTH, github: rootDataBackend().handler, githubPermission: () => granted });
    assert.equal((await worker.send(listControls('enable'), EXTENSION_SENDER)).ok, true);
    granted = false;
    worker.fireAlarm('bpb-favorites-sync');
    worker.fireAlarm('bpb-ignored-sync');
    await settleQuietly();
    assert.equal(errorCode(await worker.send(favoritesAction('restore'), EXTENSION_SENDER)), 'not-connected');
    assert.equal(errorCode(await worker.send(favoritesAction('sync', { list: 'ignored' }), EXTENSION_SENDER)), 'not-connected');
    assert.equal((await worker.send(listControls('disable'), EXTENSION_SENDER)).ok, true);
    assert.equal(errorCode(await worker.send(listControls('enable'), EXTENSION_SENDER)), 'not-connected');
    assert.equal(worker.githubCalls.length, 0);
});

test('favorites restore reports a missing backup and requires a connected repository', async () => {
    const backend = rootDataBackend();
    const connected = createWorker({ auth: AUTH, settings: { enableGithubBackup: false }, github: backend.handler });
    assert.equal(errorCode(await connected.send(favoritesAction('restore'), EXTENSION_SENDER)), 'missing');
    assert.equal(backend.state.commits, 0);
    const disconnected = createWorker({ github: backend.handler });
    assert.equal(errorCode(await disconnected.send(favoritesAction('restore'), EXTENSION_SENDER)), 'not-connected');
    assert.equal(disconnected.githubCalls.length, 0);
});

test('the built worker keeps credentials out of manual settings files unless explicitly included', async () => {
    const garminDB = new IDBFactory();
    const garmin = createGarminStore(garminDB);
    await garmin.mutate(state => { state.connection = { key: 'fictional-personal-key-for-export', enabled: false } as GarminConnection; });
    await garmin.close();
    const worker = createWorker({
        garminDB,
        settings: { theme: 'dark', units: 'imperial' },
        local: {
            bpbImgbbAuth: { key: 'old-imgbb-key', savedAt: '2026-07-29T12:00:00.000Z' },
            bpbGithubAuth: structuredClone(AUTH),
        },
        github: gitDataBackend().handler,
    });

    const exported = await worker.send({ type: 'SETTINGS_FILE_EXPORT' }, EXTENSION_SENDER);
    assert.equal(exported.ok, true);
    const parsed = Transfer.parse(exported.content);
    assert.ok(parsed.ok);
    assert.equal(parsed.settings.theme, 'dark');
    // One opt-in covers all device-local credentials; without it the built
    // worker emits neither.
    assert.equal('apiKeys' in parsed, false);
    assert.equal('githubConnection' in parsed, false);

    const sensitive = await worker.send({
        type: 'SETTINGS_FILE_EXPORT', includeCredentials: true,
    }, EXTENSION_SENDER);
    assert.equal(sensitive.ok, true);
    const withCredentials = Transfer.parse(sensitive.content);
    assert.ok(withCredentials.ok);
    assert.deepEqual(withCredentials.apiKeys, {
        imgbb: 'old-imgbb-key', garmin: 'fictional-personal-key-for-export', openMeteo: null,
    });
    assert.deepEqual(withCredentials.githubConnection, {
        token: 'gho_secret',
        repository: { owner: 'me', name: 'backup' },
    });

    const replacement = Transfer.buildPayload({ theme: 'light', units: 'metric' }, {
        extensionVersion: '3.3.0',
        exportedAt: '2026-07-30T12:00:00.000Z',
        apiKeys: { imgbb: 'new-imgbb-key' },
    });
    const imported = await worker.send({
        type: 'SETTINGS_FILE_IMPORT',
        content: Transfer.serialize(replacement),
    }, EXTENSION_SENDER);
    assert.equal(imported.ok, true);
    assert.equal(worker.sync.bpbSettings.theme, 'light');
    assert.equal(worker.sync.bpbSettings.units, 'metric');
    assert.equal(required(worker.local.bpbImgbbAuth).key, 'new-imgbb-key');

    const forbidden = await worker.send({ type: 'SETTINGS_FILE_EXPORT' }, PEAK_SENDER);
    assert.equal(errorCode(forbidden), 'forbidden');
    assert.equal('content' in forbidden, false);
});

test('the built worker validates an imported GitHub token and repository before replacing local state', async () => {
    const backend = gitDataBackend();
    const github: GithubEndpoint = (method, path, body) => {
        if (method === 'GET' && path === '/user') return respond(200, { login: 'me', id: 9 });
        if (method === 'GET' && path === '/user/installations') {
            return respond(200, {
                installations: [{ id: 7, app_slug: 'better-peakbagger-backup' }],
            });
        }
        if (method === 'GET' && path === '/user/installations/7/repositories') {
            return respond(200, {
                repositories: [{
                    id: 123,
                    name: 'backup',
                    full_name: 'me/backup',
                    default_branch: 'main',
                    owner: { login: 'me' },
                }],
            });
        }
        return backend.handler(method, path, body);
    };
    const worker = createWorker({
        settings: { theme: 'dark' },
        local: {
            bpbGithubAuth: {
                token: 'ghu_old_token',
                repo: { owner: 'old', name: 'backup', branch: 'main' },
            },
        },
        github,
    });
    const payload = Transfer.buildPayload({ theme: 'light' }, {
        extensionVersion: '3.3.0',
        exportedAt: '2026-07-31T12:00:00.000Z',
        githubConnection: {
            token: 'ghu_imported_token',
            repository: { owner: 'me', name: 'backup', id: 123 },
        },
    });
    const imported = await worker.send({
        type: 'SETTINGS_FILE_IMPORT', content: Transfer.serialize(payload),
    }, EXTENSION_SENDER);

    assert.equal(imported.ok, true);
    assert.equal(imported.githubConnectionImported, true);
    assert.equal(worker.sync.bpbSettings.theme, 'light');
    assert.equal(required(worker.local.bpbGithubAuth).token, 'ghu_imported_token');
    assert.deepEqual(structuredClone(required(worker.local.bpbGithubAuth).account), { login: 'me', id: 9 });
    assert.deepEqual(structuredClone(required(worker.local.bpbGithubAuth).repo), {
        owner: 'me', name: 'backup', branch: 'main', id: 123, fullName: 'me/backup',
    });
    assert.equal(required(worker.local.bpbGithubAuth).installationId, 7);
    assert.ok(worker.githubCalls.some(call => call.url === 'https://api.github.com/user'));
    assert.ok(worker.githubCalls.some(call => call.url.includes('/user/installations')));
    assert.ok(worker.githubCalls.some(call => call.url === 'https://api.github.com/repos/me/backup'));
});

test('settings backup and restore stay extension-only and ignore the ascent-backup gate', async () => {
    const backend = gitDataBackend();
    const restorePayload = Transfer.buildPayload({ theme: 'light', units: 'metric', showSunMoon: false, showWeather: false }, {
        extensionVersion: '2.1.0',
        exportedAt: '2026-07-21T12:00:00.000Z',
    });
    const restoreContent = Transfer.serialize(restorePayload);
    const github: GithubEndpoint = (method, path, body) => {
        if (method === 'GET' && path === '/repos/me/backup/contents/settings.json') {
            return respond(200, {
                type: 'file', encoding: 'base64', content: Buffer.from(restoreContent).toString('base64'),
            });
        }
        return backend.handler(method, path, body);
    };
    const worker = createWorker({
        settings: { enableGithubBackup: false, theme: 'dark', showSunMoon: false, showWeather: false },
        local: {
            bpbGithubAuth: structuredClone(AUTH),
            bpbImgbbAuth: { key: 'must-not-reach-github' },
        },
        github,
    });

    const backup = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.equal(backup.ok, true);
    assert.equal(required(backup.result).path, 'settings.json');
    assert.equal(required(backup.result).repo, 'me/backup');
    assert.equal(required(backup.result).signature, Transfer.signature(worker.sync.bpbSettings));
    const committed = JSON.parse(backend.state.contents['settings.json']);
    assert.equal(committed.kind, Transfer.KIND);
    assert.equal(committed.extensionVersion, '2.2.0');
    assert.equal(committed.settings.theme, 'dark');
    assert.equal(committed.settings.showSunMoon, false);
    assert.equal(committed.settings.showWeather, false);
    assert.deepEqual(Object.keys(committed.settings), Schema.PORTABLE_KEYS);
    assert.equal('apiKeys' in committed, false,
        'GitHub settings backup must remain credential-free even when a local API key exists');
    assert.equal('githubConnection' in committed, false,
        'GitHub settings backup must never write its own bearer token into the repository');
    assert.equal(required(worker.local.bpbSettingsBackupState).signature,
        Transfer.signature(Schema.clean({ enableGithubBackup: false, theme: 'dark', showSunMoon: false, showWeather: false })));
    assert.equal('token' in backup, false);

    const restore = await worker.send({ type: 'GITHUB_SETTINGS_RESTORE' }, EXTENSION_SENDER);
    assert.equal(restore.ok, true);
    assert.equal(restore.content, restoreContent);
    const restored = Transfer.parse(restore.content);
    assert.ok(restored.ok);
    assert.equal(restored.settings.showSunMoon, false);
    assert.equal(restored.settings.showWeather, false);
    assert.equal('token' in restore, false);

    const forbidden = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, PEAK_SENDER);
    assert.equal(forbidden.error, 'forbidden');
});

test('custom source and opacity edits trigger settings backups and remote layer differences require review', async () => {
    const backend = rootDataBackend();
    const source = { id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Topo', kind: 'raster',
        source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png?key=public'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };
    const worker = createWorker({ settings: { autoSettingsBackup: true }, local: { bpbGithubAuth: structuredClone(AUTH),
        bpbCustomMapOverlaysV1: { schemaVersion: 1, revision: 1, sources: [source] }, bpbCustomMapOverlayPreferencesV1: { [source.id]: 35 } }, github: backend.handler });
    worker.fireAlarm('bpb-settings-backup'); await waitFor(() => worker.local.bpbSettingsBackupState?.syncedAt);
    const payload = JSON.parse(backend.state.contents['settings.json']);
    assert.equal(payload.customLayers.sources[0].source.tiles[0], source.source.tiles[0]);
    assert.equal(payload.customLayers.preferences[source.id], 35);
    const signature = required(worker.local.bpbSettingsBackupState).signature, previousAlarms = worker.alarms.created.length;
    required(worker.local.bpbCustomMapOverlayPreferencesV1)[source.id] = 70;
    worker.fireStorageChange({ bpbCustomMapOverlayPreferencesV1: { newValue: { [source.id]: 70 } } }, 'local');
    await waitFor(() => worker.alarms.created.slice(previousAlarms).some(alarm => alarm.name === 'bpb-settings-backup'));
    worker.fireAlarm('bpb-settings-backup'); await waitFor(() => required(worker.local.bpbSettingsBackupState).signature !== signature);
    assert.equal(JSON.parse(backend.state.contents['settings.json']).customLayers.preferences[source.id], 70);
    const different = JSON.parse(backend.state.contents['settings.json']); different.customLayers.sources[0].name = 'Remote replacement';
    backend.state.contents['settings.json'] = JSON.stringify(different);
    const result = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.equal(errorCode(result), 'backup-review'); assert.equal(JSON.parse(backend.state.contents['settings.json']).customLayers.sources[0].name, 'Remote replacement');
});

test('manual settings backup preserves the remote file on read failure and retries authoritative settings', async () => {
    const backend = gitDataBackend();
    const previousRemote = '{"kind":"previous-settings-backup","theme":"light"}\n';
    backend.state.contents[Transfer.BACKUP_PATH] = previousRemote;
    const worker = createWorker({
        settings: { theme: 'dark' },
        auth: AUTH,
        github: backend.handler,
        syncReadFailures: [new Error('SYNC_MANUAL_SETTINGS_SENTINEL')],
    });

    const failed = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.deepEqual(structuredClone(failed), {
        ok: false,
        error: {
            code: 'settings-unavailable',
            message: 'Settings could not be read, so no backup was changed.',
        },
    });
    assert.equal(backend.state.commits, 0);
    assert.equal(backend.state.contents[Transfer.BACKUP_PATH], previousRemote,
        'the last known-good remote backup must remain byte-for-byte unchanged');
    assert.equal(worker.local.bpbSettingsBackupState, undefined);

    const retried = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.equal(retried.ok, true);
    assert.equal(backend.state.commits, 1);
    const payload = JSON.parse(backend.state.contents[Transfer.BACKUP_PATH]);
    assert.equal(payload.settings.theme, 'dark',
        'the retry must serialize the authoritative settings rather than fail-soft defaults');
    assert.equal(worker.syncReadCount(), 2);
});

test('settings auto backup preserves the remote file when its gate-read succeeds but build-read fails', async () => {
    const backend = gitDataBackend();
    const previousRemote = '{"kind":"previous-settings-backup","theme":"light"}\n';
    backend.state.contents[Transfer.BACKUP_PATH] = previousRemote;
    const worker = createWorker({
        settings: { autoSettingsBackup: true, theme: 'dark' },
        auth: AUTH,
        github: backend.handler,
        syncReadFailures: [null, new Error('SYNC_AUTO_SETTINGS_SENTINEL')],
    });

    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.attempts === 1);

    assert.equal(worker.syncReadCount(), 2,
        'the enabled gate must succeed before the authoritative backup read fails');
    assert.equal(backend.state.commits, 0);
    assert.equal(backend.state.contents[Transfer.BACKUP_PATH], previousRemote,
        'the automatic path must preserve the last known-good remote backup');
    assert.deepEqual(structuredClone(
        worker.alarms.created.filter(alarm => alarm.name === 'bpb-settings-backup' && alarm.info?.delayInMinutes === 10)
    ), [
        { name: 'bpb-settings-backup', info: { delayInMinutes: 10, periodInMinutes: 30 } },
    ]);
});

test('automatic settings backup starts without a page notification and recovers changed settings after a restart', async () => {
    const backend = rootDataBackend();
    const worker = createWorker({ settings: { autoSettingsBackup: true }, auth: AUTH, github: backend.handler });
    await waitFor(() => worker.alarms.created.some(alarm => alarm.name === 'bpb-settings-backup'));
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.syncedAt);
    assert.ok(backend.state.contents['settings.json']);
    const restarted = createWorker({ settings: { autoSettingsBackup: true, theme: 'dark' }, local: worker.local, github: backend.handler });
    await waitFor(() => restarted.alarms.created.some(alarm => alarm.name === 'bpb-settings-backup'));
    restarted.fireAlarm('bpb-settings-backup');
    await waitFor(() => JSON.parse(backend.state.contents['settings.json']).settings.theme === 'dark');
    const commits = backend.state.commits;
    restarted.fireAlarm('bpb-settings-backup');
    await settleQuietly();
    assert.equal(backend.state.commits, commits, 'an unchanged periodic scan creates no commit');
});

test('settings auto backup fails closed on an unreadable gate and retries with explicit consent', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ settings: { autoSettingsBackup: true }, auth: AUTH, github: backend.handler,
        syncReadFailures: [new Error('settings unavailable')] });
    worker.fireAlarm('bpb-settings-backup');
    await settleQuietly();
    assert.equal(backend.state.commits, 0);
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.syncedAt);
    assert.equal(backend.state.commits, 1);
});

test('settings auto backup debounces changes, commits once, and skips an equal signature', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({
        settings: { enableGithubBackup: false, autoSettingsBackup: true, theme: 'dark', showSunMoon: false, showWeather: false },
        auth: AUTH,
        github: backend.handler,
    });

    worker.fireStorageChange({
        bpbSettings: { newValue: structuredClone(worker.sync.bpbSettings) },
    }, 'sync');
    await waitFor(() => worker.alarms.created.some(alarm => alarm.name === 'bpb-settings-backup'));
    assert.deepEqual(structuredClone(worker.alarms.created.find(alarm => alarm.name === 'bpb-settings-backup')), {
        name: 'bpb-settings-backup', info: { delayInMinutes: 1, periodInMinutes: 30 },
    });

    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.syncedAt);
    assert.equal(backend.state.commits, 1);
    const payload = JSON.parse(backend.state.contents['settings.json']);
    assert.equal(payload.settings.theme, 'dark');
    assert.equal(payload.settings.autoSettingsBackup, undefined);
    assert.equal(payload.settings.showSunMoon, false);
    assert.equal(payload.settings.showWeather, false);

    worker.fireAlarm('bpb-settings-backup');
    await settleQuietly();
    assert.equal(backend.state.commits, 1, 'an unchanged signature must not create another commit');
});

test('concurrent settings backup and favorites sync keep both root files', async () => {
    const backend = rootDataBackend();
    const entries = [favorite(7)];
    const worker = createWorker({ settings: { autoSettingsBackup: true, theme: 'dark' }, github: backend.handler,
        local: { bpbGithubAuth: structuredClone(AUTH), bpbFavoriteClimbers: { schemaVersion: 1, entries } } });
    const enabled = await worker.send(listControls('enable'), EXTENSION_SENDER);
    assert.equal(enabled.favorites, true);
    worker.fireAlarm('bpb-settings-backup');
    worker.fireAlarm('bpb-favorites-sync');
    await waitFor(() => worker.local.bpbSettingsBackupState?.syncedAt && worker.local.bpbFavoritesSyncState?.phase === 'synced');
    assert.equal(JSON.parse(backend.state.contents['settings.json']).settings.theme, 'dark');
    assert.deepEqual(readFavoriteFile(backend), entries);
    assert.deepEqual(worker.local.bpbFavoritesSyncState?.base, entries);
    const commits = backend.state.commits;
    worker.fireAlarm('bpb-settings-backup');
    assert.equal((await worker.send(favoritesAction('sync'), EXTENSION_SENDER)).ok, true);
    await settleQuietly();
    assert.equal(backend.state.commits, commits, 'unchanged files must not generate another commit');
});

test('a manual backup that overtakes a queued one still reports the repository state', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({
        settings: { enableGithubBackup: false, theme: 'dark' }, auth: AUTH, github: backend.handler,
    });

    // Two clicks inside the collecting window write the same path twice.
    const [first, second] = await Promise.all([
        worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER),
        worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER),
    ]);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(backend.state.commits, 1, 'a repeated write to one path squashes into one commit');
    assert.equal(required(first.result).sha, required(second.result).sha);
    assert.equal(required(first.result).superseded, true);
    assert.equal(required(second.result).superseded, false);
    assert.equal(required(second.result).signature, Transfer.signature(worker.sync.bpbSettings));
    assert.equal(required(first.result).path, 'settings.json');
    assert.equal(JSON.parse(backend.state.contents['settings.json']).settings.theme, 'dark');
    assert.equal(required(worker.local.bpbSettingsBackupState).signature,
        Transfer.signature(Schema.clean(structuredClone(worker.sync.bpbSettings))));
});

test('settings auto backup stays inert while off and retries failures only twice', async () => {
    const off = createWorker({
        settings: { autoSettingsBackup: false }, auth: AUTH, github: gitDataBackend().handler,
    });
    off.fireStorageChange({ bpbSettings: { newValue: { autoSettingsBackup: false } } }, 'sync');
    await settleQuietly();
    off.fireAlarm('bpb-settings-backup');
    await settleQuietly();
    assert.equal(off.local.bpbSettingsBackupState, undefined, 'a saved opt-out prevents watchdog writes');

    const failing: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/backup') return respond(500, { message: 'Nope' });
        return null;
    };
    const worker = createWorker({ settings: { autoSettingsBackup: true }, auth: AUTH, github: failing });
    for (let attempts = 1; attempts <= 3; attempts++) {
        worker.fireAlarm('bpb-settings-backup');
        await waitFor(() => worker.local.bpbSettingsBackupState?.attempts === attempts);
    }
    const retries = worker.alarms.created.filter(alarm => alarm.name === 'bpb-settings-backup' && alarm.info?.delayInMinutes === 10);
    assert.deepEqual(structuredClone(retries), [
        { name: 'bpb-settings-backup', info: { delayInMinutes: 10, periodInMinutes: 30 } },
        { name: 'bpb-settings-backup', info: { delayInMinutes: 10, periodInMinutes: 30 } },
    ]);
});

test('settings backup reports disconnected and missing-repository states', async () => {
    const github = gitDataBackend().handler;
    const disconnected = createWorker({ auth: null, github });
    assert.equal(errorCode(await disconnected.send({
        type: 'GITHUB_SETTINGS_BACKUP',
    }, EXTENSION_SENDER)), 'not-connected');

    const missingRepo = createWorker({ auth: { token: 'gho_secret' }, github });
    assert.equal(errorCode(await missingRepo.send({
        type: 'GITHUB_SETTINGS_RESTORE',
    }, EXTENSION_SENDER)), 'no-repo');
});

test('profile messages require ClimbListC and matching ascent identity', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const snapshot = { ascent: { id: 7 }, peak: { id: 8, name: 'Peak' }, report: { submitted: SUBMITTED_REPORT, markdown: '' } };
    const wrongSurface = await worker.send({
        type: 'GITHUB_BACKUP_PROFILE_BATCH', entries: [{ aid: 7, snapshot }],
    }, PEAK_SENDER);
    assert.equal(errorCode(wrongSurface), 'forbidden');
    const mismatched = await worker.send({
        type: 'GITHUB_BACKUP_PROFILE_BATCH', entries: [{ aid: 9, snapshot }],
    }, LIST_SENDER);
    assert.equal(errorCode(mismatched), 'no-data');
});

test('My Ascents is extension-only and unavailable browser verification never falls back to worker cookies', async () => {
    const worker = createWorker({ auth: AUTH, github: gitDataBackend().handler });
    const result = await worker.send({ type: 'PEAKBAGGER_MY_ASCENTS' }, EXTENSION_SENDER);
    assert.equal(result.ok, false, 'this transaction harness deliberately has no page-session browser APIs');
    assert.equal(errorCode(result), 'peakbagger-tab-access-failed');
    const forbidden = await worker.send({ type: 'PEAKBAGGER_MY_ASCENTS' }, PEAK_SENDER);
    assert.equal(forbidden.error, 'forbidden');
});

test('backup fails closed when the feature is off, disconnected, or the sender is not Peakbagger', async () => {
    const backend = gitDataBackend();
    const push = (sender: Sender) => createWorker({ auth: AUTH, github: backend.handler }).send({
        type: 'GITHUB_BACKUP_ASCENT',
        page: { ascent: { id: 1 }, peak: { id: 2, name: 'X' } },
    }, sender);

    // A non-Peakbagger sender is refused.
    assert.equal(errorCode(await push({ tab: { id: 1 }, url: 'https://evil.example/' })), 'forbidden');

    // Disconnected (no token).
    const noAuth = await createWorker({ auth: null, github: backend.handler }).send({
        type: 'GITHUB_BACKUP_ASCENT', page: { ascent: { id: 1 }, peak: { id: 2, name: 'X' } },
    }, PEAK_SENDER);
    assert.equal(errorCode(noAuth), 'disabled');

    // Feature disabled.
    const off = await createWorker({ settings: { enableGithubBackup: false }, auth: AUTH, github: backend.handler }).send({
        type: 'GITHUB_BACKUP_ASCENT', page: { ascent: { id: 1 }, peak: { id: 2, name: 'X' } },
    }, PEAK_SENDER);
    assert.equal(errorCode(off), 'disabled');
});

test('ascent deletion requires intent plus authenticated complete-list absence before removing owned GitHub files', async () => {
    const aid = 7654321;
    const tabId = 61;
    const folder = `2026-07-12-mount-rainier-a${aid}`;
    const marker = `${JSON.stringify({
        schemaVersion: 1,
        type: 'better-peakbagger-backup',
        layout: 'repository-root',
    }, null, 2)}\n`;
    const writes: { tree?: GitTreeWrite; ref?: unknown } = {};
    const github: GithubEndpoint = (method, path, body) => {
        if (method === 'GET' && path === '/repos/me/backup') {
            return respond(200, { default_branch: 'main', archived: false, permissions: { push: true } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/ref/heads/main') {
            return respond(200, { object: { sha: 'C0' } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/commits/C0') {
            return respond(200, { tree: { sha: 'T0' } });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/trees/T0') {
            return respond(200, { tree: [
                { path: '.better-peakbagger.json', type: 'blob', sha: 'marker' },
                { path: folder, type: 'tree', sha: 'F0' },
                { path: 'README.md', type: 'blob', sha: 'readme' },
            ] });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/blobs/marker') {
            return respond(200, { encoding: 'base64', content: Buffer.from(marker).toString('base64') });
        }
        if (method === 'GET' && path === '/repos/me/backup/git/trees/F0') {
            return respond(200, { tree: [
                { path: 'report.md', type: 'blob', sha: 'r' },
                { path: 'ascent.json', type: 'blob', sha: 'a' },
                { path: 'track.gpx', type: 'blob', sha: 'g' },
                { path: 'notes.md', type: 'blob', sha: 'user' },
            ] });
        }
        if (method === 'POST' && path === '/repos/me/backup/git/trees') {
            assert.ok(body && typeof body === 'object' && 'tree' in body && Array.isArray(body.tree));
            writes.tree = body as GitTreeWrite;
            return respond(201, { sha: 'T1' });
        }
        if (method === 'POST' && path === '/repos/me/backup/git/commits') {
            return respond(201, { sha: 'D1', html_url: 'https://github.com/me/backup/commit/D1' });
        }
        if (method === 'PATCH' && path === '/repos/me/backup/git/refs/heads/main') {
            writes.ref = body;
            return respond(200, { object: { sha: 'D1' } });
        }
        return null;
    };
    const worker = createWorker({
        settings: { enableGithubBackup: true, removeGithubBackupOnDelete: true },
        auth: AUTH,
        github,
    });
    const editSender = {
        tab: { id: tabId },
        url: `https://www.peakbagger.com/climber/ascentedit.aspx?aid=${aid}&cid=900001`,
    };
    const listSender = {
        tab: { id: tabId },
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999',
    };

    assert.deepEqual(structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_INTENT', aid,
    }, editSender)), { ok: true });
    assert.deepEqual(structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_PENDING',
    }, listSender)), { ok: true, aids: [aid] });
    assert.equal(worker.githubCalls.length, 0, 'intent and pending status must not touch GitHub');

    const deleted = structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_CONFIRM',
        aid,
        climberId: 900001,
        allAscentIds: [111, 222],
        pageComplete: true,
    }, listSender));

    assert.equal(deleted.ok, true);
    assert.equal(deleted.confirmed, true);
    assert.equal(required(deleted.result).removedFileCount, 3);
    assert.equal(required(deleted.result).commitUrl, 'https://github.com/me/backup/commit/D1');
    assert.deepEqual(required(writes.tree).tree, [
        { path: `${folder}/report.md`, mode: '100644', type: 'blob', sha: null },
        { path: `${folder}/ascent.json`, mode: '100644', type: 'blob', sha: null },
        { path: `${folder}/track.gpx`, mode: '100644', type: 'blob', sha: null },
    ]);
    assert.ok(!required(writes.tree).tree.some(entry => /notes\.md|README\.md/.test(entry.path)),
        'user-added folder and root files must survive');
    assert.deepEqual(writes.ref, { sha: 'D1', force: false });
    assert.equal(required(worker.session.bpbGithubAscentDeleteIntents)[String(aid)].state, 'completed');
    assert.deepEqual(structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_PENDING',
    }, listSender)), { ok: true, aids: [] });
});

test('deletion intent is strict, same-tab scoped, and cancelled when the ascent still exists', async () => {
    const aid = 7654321;
    const worker = createWorker({
        settings: { enableGithubBackup: true, removeGithubBackupOnDelete: true },
        auth: AUTH,
        github: () => { throw new Error('GitHub must not be contacted'); },
    });
    const editSender = {
        tab: { id: 71 },
        url: `https://www.peakbagger.com/climber/ascentedit.aspx?aid=${aid}`,
    };
    const listSender = {
        tab: { id: 71 },
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999',
    };

    const wrongPath = await worker.send({ type: 'GITHUB_ASCENT_DELETE_INTENT', aid }, {
        tab: { id: 71 },
        url: `https://www.peakbagger.com/climber/ascent.aspx?aid=${aid}`,
    });
    assert.equal(errorCode(wrongPath), 'forbidden');
    const mismatched = await worker.send({ type: 'GITHUB_ASCENT_DELETE_INTENT', aid }, {
        tab: { id: 71 },
        url: 'https://www.peakbagger.com/climber/ascentedit.aspx?aid=7654322',
    });
    assert.equal(errorCode(mismatched), 'forbidden');

    await worker.send({ type: 'GITHUB_ASCENT_DELETE_INTENT', aid }, editSender);
    assert.deepEqual(structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_PENDING',
    }, { ...listSender, tab: { id: 72 } })), { ok: true, aids: [] });

    const retained = structuredClone(await worker.send({
        type: 'GITHUB_ASCENT_DELETE_CONFIRM',
        aid,
        climberId: 900001,
        allAscentIds: [aid, 123],
        pageComplete: true,
    }, listSender));
    assert.deepEqual(retained, { ok: true, confirmed: false, reason: 'still-present' });
    assert.equal(required(worker.session.bpbGithubAscentDeleteIntents)[String(aid)], undefined);
    assert.equal(worker.githubCalls.length, 0);
});

for (const change of ['repository', 'epoch', 'disabled', 'replaced', 'legacy']) {
    test(`a deletion intent cannot authorize cleanup after the destination or consent changed (${change})`, async () => {
        const aid = 7654321;
        const edit = { ...LIST_SENDER, url: 'https://www.peakbagger.com/climber/ascentedit.aspx?aid=' + aid };
        const reached = deferred<void>(), resume = deferred<void>();
        let hold = false;
        const worker = createWorker({
            auth: AUTH, settings: { enableGithubBackup: true, removeGithubBackupOnDelete: true },
            github: () => respond(500, {}),
            localGetHook: async keys => {
                if (hold && [keys].flat().includes('bpbGithubAuth')) {
                    hold = false;
                    reached.resolve();
                    await resume.promise;
                }
            },
        });
        const intent = { type: 'GITHUB_ASCENT_DELETE_INTENT', aid };
        assert.equal((await worker.send(intent, edit)).ok, true);
        if (change === 'repository') worker.local.bpbGithubAuth = {
            ...AUTH, repo: { ...AUTH.repo, name: 'other', fullName: 'me/other' },
        };
        if (change === 'epoch') worker.local.bpbGithubAuthEpoch = 1;
        if (change === 'legacy') Reflect.deleteProperty(required(worker.session.bpbGithubAscentDeleteIntents)[aid], 'scope');
        const duringCheck = change === 'disabled' || change === 'replaced';
        hold = duringCheck;
        const confirming = worker.send({
            type: 'GITHUB_ASCENT_DELETE_CONFIRM', aid, pageComplete: true, climberId: 900001, allAscentIds: [],
        }, LIST_SENDER);
        if (duringCheck) {
            await reached.promise;
            try {
                if (change === 'disabled') worker.sync.bpbSettings.removeGithubBackupOnDelete = false;
                else assert.equal((await worker.send(intent, edit)).ok, true);
            } finally { resume.resolve(); }
        }
        const reply = await confirming;
        assert.equal(worker.githubCalls.length, 0, 'the original intent cannot authorize this request');
        assert.equal(reply.ok, false);
        assert.equal(required(worker.session.bpbGithubAscentDeleteIntents)[aid].state, 'pending');
    });
}

test('every deletion phase preserves intent when authoritative settings are unreadable', async () => {
    const aid = 7654321;
    const tabId = 73;
    const editSender = {
        tab: { id: tabId },
        url: `https://www.peakbagger.com/climber/ascentedit.aspx?aid=${aid}`,
    };
    const listSender = {
        tab: { id: tabId },
        url: 'https://www.peakbagger.com/climber/ClimbListC.aspx?cid=900001&j=-1&y=9999',
    };
    const pendingSession = () => ({
        bpbGithubAscentDeleteIntents: {
            [aid]: {
                aid,
                generation: 'test-generation',
                scope: JSON.stringify([0, 'me', 'backup', 'main']),
                sourceTabId: tabId,
                state: 'pending',
                createdAt: Date.now(),
                expiresAt: Date.now() + 30 * 60 * 1000,
            },
        },
    });
    const settings = { enableGithubBackup: true, removeGithubBackupOnDelete: true };
    const noGithub = () => { throw new Error('GitHub must not be contacted'); };

    const intentWorker = createWorker({
        settings,
        auth: AUTH,
        github: noGithub,
        syncReadFailures: [new Error('intent settings read failed')],
    });
    const intentFailure = structuredClone(await intentWorker.send({
        type: 'GITHUB_ASCENT_DELETE_INTENT', aid,
    }, editSender));
    assert.equal(errorCode(intentFailure), 'settings-unavailable');
    assert.equal(intentWorker.session.bpbGithubAscentDeleteIntents, undefined,
        'an unreadable gate must not fabricate a deletion intent');

    const pendingWorker = createWorker({
        settings,
        auth: AUTH,
        github: noGithub,
        session: pendingSession(),
        syncReadFailures: [new Error('pending settings read failed')],
    });
    const pendingFailure = structuredClone(await pendingWorker.send({
        type: 'GITHUB_ASCENT_DELETE_PENDING',
    }, listSender));
    assert.equal(errorCode(pendingFailure), 'settings-unavailable');
    assert.equal(required(pendingWorker.session.bpbGithubAscentDeleteIntents)[aid].state, 'pending');

    const confirmWorker = createWorker({
        settings,
        auth: AUTH,
        github: noGithub,
        session: pendingSession(),
        syncReadFailures: [new Error('confirm settings read failed')],
    });
    const confirmFailure = structuredClone(await confirmWorker.send({
        type: 'GITHUB_ASCENT_DELETE_CONFIRM',
        aid,
        climberId: 900001,
        allAscentIds: [],
        pageComplete: true,
    }, listSender));
    assert.equal(errorCode(confirmFailure), 'settings-unavailable');
    assert.equal(required(confirmWorker.session.bpbGithubAscentDeleteIntents)[aid].state, 'pending');

    const queuedWorker = createWorker({
        settings,
        auth: AUTH,
        github: noGithub,
        session: pendingSession(),
        syncReadFailures: [null, null, new Error('queued settings read failed')],
    });
    const queuedFailure = structuredClone(await queuedWorker.send({
        type: 'GITHUB_ASCENT_DELETE_CONFIRM',
        aid,
        climberId: 900001,
        allAscentIds: [],
        pageComplete: true,
    }, listSender));
    assert.equal(errorCode(queuedFailure), 'settings-unavailable');
    assert.equal(required(queuedWorker.session.bpbGithubAscentDeleteIntents)[aid].state, 'pending');
    assert.equal(queuedWorker.githubCalls.length, 0);
});

test('a deletion tombstone clears pending save data and prevents backup resurrection', async () => {
    const aid = 7654321;
    const tabId = 81;
    const worker = createWorker({
        settings: {
            enableGithubBackup: true,
            autoGithubBackup: true,
            removeGithubBackupOnDelete: true,
        },
        auth: AUTH,
        github: () => { throw new Error('GitHub must not be contacted'); },
    });
    const pending = editSnapshot();
    pending.identity.ascentId = aid;
    pending.snapshot.ascent.id = aid;
    const editSender = {
        tab: { id: tabId },
        url: `https://www.peakbagger.com/climber/ascentedit.aspx?aid=${aid}&cid=900001`,
    };
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, editSender);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(pending, editSender)]);

    await worker.send({ type: 'GITHUB_ASCENT_DELETE_INTENT', aid }, editSender);
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(pending, editSender)], undefined);

    const blocked = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: pending.snapshot,
        gpx: null,
    }, {
        tab: { id: tabId },
        url: `https://www.peakbagger.com/climber/ascent.aspx?aid=${aid}`,
    });
    assert.equal(errorCode(blocked), 'ascent-delete-pending');

    const { scope } = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, LIST_SENDER);
    const batch = await worker.send({
        type: 'GITHUB_BACKUP_PROFILE_BATCH', scope,
        entries: [{ aid, snapshot: pending.snapshot, gpx: null }],
    }, LIST_SENDER);
    assert.equal(errorCode(batch), 'ascent-delete-pending');
    assert.equal(worker.githubCalls.length, 0);
});

test('automatic backup declines on a revisit with no fresh snapshot, but pushes when one exists', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ settings: { enableGithubBackup: true, autoGithubBackup: true }, auth: AUTH, github: backend.handler });
    const page = {
        ascent: { id: 7654321, date: '2026-07-12' },
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: '' },
    };

    // No snapshot stored yet: preflight identifies a revisit, and a defensive
    // auto push still declines quietly if a stale surface attempts one.
    const revisitStatus = await worker.send({
        type: 'GITHUB_ASCENT_BACKUP_PREFLIGHT', page, pageComplete: true,
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(revisitStatus), { ok: true, fresh: false });
    const revisit = await worker.send({ type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true }, PEAK_SENDER);
    assert.equal(revisit.ok, false);
    assert.equal(errorCode(revisit), 'no-fresh-save');

    // After a save-time snapshot, the same auto push commits.
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, EDIT_SENDER);
    const freshStatus = await worker.send({
        type: 'GITHUB_ASCENT_BACKUP_PREFLIGHT', page, pageComplete: true,
    }, PEAK_SENDER);
    assert.deepEqual(structuredClone(freshStatus), { ok: true, fresh: true });
    const pushed = await worker.send({ type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true }, PEAK_SENDER);
    assert.equal(pushed.ok, true);
    assert.equal(required(pushed.result).commitUrl, 'https://github.com/me/backup/commit/C1');

    // The status query reports the auto preference to the surface.
    const status = await worker.send({ type: 'GITHUB_BACKUP_STATUS' }, EDIT_SENDER);
    assert.equal(status.auto, true);
});

test('an individual ascent and TR backup has an overall deadline and retains its snapshot on timeout', async () => {
    const worker = createWorker({
        settings: { enableGithubBackup: true, autoGithubBackup: true },
        auth: AUTH,
        fastAscentOperationTimeout: true,
        github: () => new Promise(() => {}),
    });
    const pending = editSnapshot();
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, EDIT_SENDER);

    const result = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        auto: true,
        pageComplete: true,
        page: {
            ascent: { id: 7654321, date: '2026-07-12' },
            peak: { id: 2296, name: 'Mount Rainier' },
            report: { submitted: SUBMITTED_REPORT, markdown: '**Great climb** under blue skies.' },
        },
        gpx: null,
    }, PEAK_SENDER);

    assert.equal(result.ok, false);
    assert.equal(errorCode(result), 'timeout');
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(pending)],
        'an outcome-unknown timeout must retain the save-time snapshot for reconciliation');
});

test('a queued ascent write is superseded by repository replacement before it starts', async () => {
    const backend = gitDataBackend();
    const held = deferred<GithubFetchResponse | null | undefined>();
    const firstRequest: { value?: { method: string; normalized: string; body: unknown } } = {};
    let authReads = 0;
    const github: GithubEndpoint = (method, path, body) => {
        const normalized = path.replace('/repos/me/replacement', '/repos/me/backup');
        if (!firstRequest.value) {
            firstRequest.value = { method, normalized, body };
            return held.promise;
        }
        return backend.handler(method, normalized, body);
    };
    const worker = createWorker({
        settings: { enableGithubBackup: true },
        auth: AUTH,
        github,
        localGetHook: keys => {
            const requested = Array.isArray(keys) ? keys : [keys];
            if (requested.includes('bpbGithubAuth')) authReads += 1;
        },
    });

    const blocker = worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    await waitFor(() => firstRequest.value != null);
    const readsBeforeQueuedAction = authReads;
    const queued = worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: {
            ascent: { id: 7654321, date: '2026-07-12' },
            peak: { id: 2296, name: 'Mount Rainier' },
            report: { submitted: SUBMITTED_REPORT, markdown: 'Queued report.' },
        },
    }, PEAK_SENDER);
    await waitFor(() => authReads > readsBeforeQueuedAction);

    worker.local.bpbGithubAuth = {
        ...AUTH,
        repo: {
            owner: 'me',
            name: 'replacement',
            branch: 'main',
            fullName: 'me/replacement',
        },
    };
    worker.local.bpbGithubAuthEpoch = 1;
    const request = required(firstRequest.value);
    held.resolve(backend.handler(request.method, request.normalized, request.body));
    assert.equal(errorCode(await blocker), 'superseded', 'root writes also recheck connection before committing');

    const stale = await queued;
    assert.equal(stale.ok, false);
    assert.equal(errorCode(stale), 'superseded');
    assert.equal(worker.githubCalls.some(call => call.url.includes('/repos/me/replacement')), false,
        'the delayed action must not switch repositories behind the user');

    const retried = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: {
            ascent: { id: 7654321, date: '2026-07-12' },
            peak: { id: 2296, name: 'Mount Rainier' },
            report: { submitted: SUBMITTED_REPORT, markdown: 'Explicit retry.' },
        },
    }, PEAK_SENDER);
    assert.equal(retried.ok, true);
    assert.equal(worker.githubCalls.some(call => call.url.includes('/repos/me/replacement')), true,
        'a later explicit action uses only the replacement repository');
});

test('an edited ascent matches its save snapshot by aid after peak and date changes', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ settings: { enableGithubBackup: true, autoGithubBackup: true }, auth: AUTH, github: backend.handler });
    const pending = editSnapshot();
    pending.key = '900001|875|2026-07-13';
    pending.identity = { climberId: 900001, ascentId: 7654321, peakId: 875, date: '2026-07-13' };
    pending.snapshot.ascent = {
        id: 7654321,
        date: '2026-07-13',
        suffix: 'b',
        type: 'Successful Ascent (stood on the summit)',
        gainFt: '4200',
    };
    pending.snapshot.peak = { id: 875, name: 'Mount Garibaldi' };
    pending.snapshot.report = { submitted: SUBMITTED_REPORT, markdown: 'Exact **edited** Markdown.' };

    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, {
        tab: { id: 4 },
        url: 'https://www.peakbagger.com/climber/ascentedit.aspx?cid=900001&aid=7654321',
    });
    const result = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        auto: true,
        pageComplete: true,
        page: {
            ascent: {
                id: 7654321,
                date: '2026-07-13',
                suffix: 'b',
                type: 'Successful Ascent (stood on the summit)',
                gainFt: '4200',
            },
            peak: { id: 875, name: 'Mount Garibaldi', elevationFt: 8786 },
            report: { submitted: SUBMITTED_REPORT, markdown: 'Converted edited Markdown.' },
        },
    }, PEAK_SENDER);

    assert.equal(result.ok, true);
    assert.equal(required(result.result).folder, '2026-07-13-mount-garibaldi-a7654321');
    const report = required(required(Object.entries(backend.state.contents).find(([path]) => path.endsWith('/report.md'))))[1];
    assert.match(report, /Exact \*\*edited\*\* Markdown\./,
        'the aid match preserves the save-time exact Markdown sidecar');
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(pending)], undefined,
        'the edited-ascent snapshot is consumed after the push');
});

test('identical new ascents in separate tabs retain and consume their own save snapshots', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ settings: { enableGithubBackup: true, autoGithubBackup: true }, auth: AUTH, github: backend.handler });
    const firstSender = { tab: { id: 41 }, url: EDIT_SENDER.url };
    const secondSender = { tab: { id: 42 }, url: EDIT_SENDER.url };
    const first = editSnapshot();
    first.snapshot.report.markdown = 'First tab report.';
    first.snapshot.ascent.gainFt = '4100';
    const second = editSnapshot();
    second.snapshot.report.markdown = 'Second tab report.';
    second.snapshot.ascent.gainFt = '4200';

    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...first }, firstSender);
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...second }, secondSender);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(first, firstSender)]);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(second, secondSender)]);

    const page = (aid: number) => ({
        ascent: { id: aid, date: '2026-07-12' },
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: 'Persisted fallback.' },
    });
    const savedSender = (tabId: number, aid: number) => ({
        tab: { id: tabId },
        url: `https://www.peakbagger.com/climber/ascent.aspx?aid=${aid}`,
    });

    const unrelated = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        page: page(7000003),
        pageComplete: true,
        auto: true,
    }, savedSender(43, 7000003));
    assert.equal(unrelated.ok, false);
    assert.equal(errorCode(unrelated), 'no-fresh-save');
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(first, firstSender)]);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(second, secondSender)],
        'an unrelated tab must consume neither pre-id snapshot');

    const firstPush = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        page: page(7000001),
        pageComplete: true,
        auto: true,
    }, savedSender(41, 7000001));
    assert.equal(firstPush.ok, true);
    let report = required(required(Object.entries(backend.state.contents).find(([path]) => path.includes('a7000001/') && path.endsWith('/report.md'))))[1];
    assert.match(report, /First tab report/);
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(first, firstSender)], undefined);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(second, secondSender)],
        'consuming the first tab must leave the second tab pending');

    const secondPush = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        page: page(7000002),
        pageComplete: true,
        auto: true,
    }, savedSender(42, 7000002));
    assert.equal(secondPush.ok, true);
    report = required(required(Object.entries(backend.state.contents).find(([path]) => path.includes('a7000002/') && path.endsWith('/report.md'))))[1];
    assert.match(report, /Second tab report/);
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(second, secondSender)], undefined);
});

test('cross-tab snapshot lookup requires one unique positive ascent id', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({
        settings: { enableGithubBackup: true, autoGithubBackup: true },
        auth: AUTH,
        github: backend.handler,
    });
    const first = editSnapshot();
    first.identity.ascentId = 7654321;
    first.snapshot.ascent.id = 7654321;
    first.snapshot.report.markdown = 'Unique id report.';
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...first }, EDIT_SENDER);

    const page = {
        ascent: { id: 7654321, date: '2026-07-12' },
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: 'Persisted report.' },
    };
    const crossTabSender = { ...PEAK_SENDER, tab: { id: 5 } };
    const unique = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true,
    }, crossTabSender);
    assert.equal(unique.ok, true);
    assert.match(required(required(Object.entries(backend.state.contents).find(([path]) => path.endsWith('/report.md'))))[1], /Unique id report/);

    const secondWorker = createWorker({
        settings: { enableGithubBackup: true, autoGithubBackup: true },
        auth: AUTH,
        github: gitDataBackend().handler,
    });
    const otherSender = { ...EDIT_SENDER, tab: { id: 44 } };
    await secondWorker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...first }, EDIT_SENDER);
    await secondWorker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...first }, otherSender);
    const ambiguous = await secondWorker.send({
        type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true,
    }, crossTabSender);
    assert.equal(ambiguous.ok, false);
    assert.equal(errorCode(ambiguous), 'no-fresh-save');
    assert.equal(Object.keys(required(secondWorker.session.bpbGithubSnapshots)).length, 2);
});

test('individual backup never uses a different same-peak snapshot or accepts a sparse fallback', async () => {
    const backend = gitDataBackend();
    const worker = createWorker({ settings: { enableGithubBackup: true, autoGithubBackup: true }, auth: AUTH, github: backend.handler });
    const pageWithoutDate = {
        ascent: { id: 7654321 },
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: '' },
    };

    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, EDIT_SENDER);
    const automatic = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT', page: pageWithoutDate, auto: true,
    }, PEAK_SENDER);
    assert.equal(automatic.ok, false);
    assert.equal(errorCode(automatic), 'no-fresh-save',
        'auto mode must not merge a different same-peak ascent when the page date is unavailable');

    const sparseManual = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT', page: pageWithoutDate,
    }, PEAK_SENDER);
    assert.equal(sparseManual.ok, false);
    assert.equal(errorCode(sparseManual), 'no-data');

    const persistedPage = {
        ascent: {
            id: 7654321,
            date: '2022-06-04',
            suffix: '',
            type: 'Successful Ascent (stood on the summit)',
            nightsOut: '0',
            pointFt: '4425',
            quality: '0',
        },
        peak: { id: 2296, name: 'Mount Rainier' },
        report: { submitted: SUBMITTED_REPORT, markdown: '' },
    };
    const manual = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT', page: persistedPage, pageComplete: true,
    }, PEAK_SENDER);
    assert.equal(manual.ok, true);
    assert.equal(required(manual.result).folder, '2022-06-04-mount-rainier-a7654321');
    const jsonBlob = required(Object.entries(backend.state.contents).find(([path]) => path.endsWith('/ascent.json')))[1];
    const json = JSON.parse(jsonBlob);
    assert.equal(json.ascent.date, '2022-06-04');
    assert.equal(json.ascent.type, 'Successful Ascent (stood on the summit)');
    assert.equal(json.ascent.nightsOut, 0);
    assert.equal(json.ascent.pointFt, 4425);
    assert.equal(json.ascent.quality, 0);
    assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()],
        'the unrelated same-peak snapshot was not consumed');
});

test('a GitHub failure surfaces its typed code without throwing', async () => {
    const failing: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/backup') return respond(401, { message: 'Bad credentials' });
        return null;
    };
    const worker = createWorker({ auth: AUTH, github: failing });
    const result = await worker.send({
        type: 'GITHUB_BACKUP_ASCENT',
        pageComplete: true,
        page: { ascent: { id: 7654321 }, peak: { id: 2296, name: 'Mount Rainier' } },
    }, PEAK_SENDER);
    assert.equal(result.ok, false);
    assert.equal(errorCode(result), 'auth');
});

test('the snapshot store rejects a non-Peakbagger sender', async () => {
    const worker = createWorker({ auth: AUTH, github: gitDataBackend().handler });
    const res = await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...editSnapshot() }, { tab: { id: 1 }, url: 'https://evil.example/' });
    assert.equal(res.ok, false);
    // Nothing was stored (the cleanup pass may have initialised an empty map).
    assert.equal(Object.keys(worker.session.bpbGithubSnapshots || {}).length, 0);
});

test('disconnect returns a known cleared state without a fallible credential re-read', async () => {
    const worker = createWorker({
        auth: AUTH,
        github: () => null,
        failLocalGetAfterClear: true,
    });

    const result = await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);

    assert.equal(result.connected, false);
    assert.equal(result.hasToken, false);
    assert.equal(result.account, null);
    assert.equal(result.repo, null);
    assert.equal(worker.local.bpbGithubAuth, null);
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
});

test('disconnect invalidates an authorized device poll before it can restore credentials', async t => {
    const extensionSender = { url: 'chrome-extension://test/options/options.html' };
    const tokenRequest = deferred<void>();
    const tokenResponse = deferred<GithubFetchResponse>();
    t.after(() => tokenResponse.resolve(respond(200, { error: 'access_denied' })));
    const github: GithubEndpoint = (method, path) => {
        if (method === 'POST' && path === 'https://github.com/login/device/code') return respond(200, {
            device_code: 'DC', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device',
            expires_in: 900, interval: 5,
        });
        if (method === 'POST' && path === 'https://github.com/login/oauth/access_token') {
            tokenRequest.resolve();
            return tokenResponse.promise;
        }
        if (method === 'GET' && path === '/user') return respond(200, { login: 'ada', id: 7 });
        if (method === 'GET' && path === '/user/installations') return respond(200, { installations: [] });
        return null;
    };
    const worker = createWorker({ github });

    const began = await worker.send({ type: 'GITHUB_AUTH_BEGIN' }, extensionSender);
    assert.equal(began.phase, 'polling');
    required(worker.session.bpbGithubAuthPending).nextPollAt = 0;
    const polling = worker.send({ type: 'GITHUB_AUTH_STATE' }, extensionSender);
    await tokenRequest.promise;

    const disconnected = await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, extensionSender);
    assert.equal(disconnected.connected, false);
    tokenResponse.resolve(respond(200, { access_token: 'gho_too_late', token_type: 'bearer', scope: '' }));
    const result = await polling;

    assert.equal(result.phase, 'idle');
    assert.equal(worker.local.bpbGithubAuth, null);
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
    assert.equal(worker.session.bpbGithubAuthPending, undefined);
});

test('repository selection inspects populated content before storing the choice', async () => {
    const extensionSender = { url: 'chrome-extension://test/options/options.html' };
    const repo = { owner: 'me', name: 'project', fullName: 'me/project', defaultBranch: 'main', installationId: 7 };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/project') return respond(200, {
            default_branch: 'main', archived: false, size: 1, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/me/project/git/ref/heads/main') return respond(200, { object: { sha: 'C0' } });
        if (method === 'GET' && path === '/repos/me/project/git/commits/C0') return respond(200, { tree: { sha: 'T0' } });
        if (method === 'GET' && path === '/repos/me/project/git/trees/T0') return respond(200, {
            tree: [{ path: 'README.md', type: 'blob', sha: 'r' }],
        });
        return null;
    };
    const worker = createWorker({ auth: { token: 'gho_secret', account: { login: 'me' } }, github });

    const first = await worker.send({ type: 'GITHUB_AUTH_SELECT_REPO', repo }, extensionSender);
    assert.equal(first.needsConfirmation, true);
    assert.equal(first.inspection?.kind, 'existing');
    assert.equal(required(worker.local.bpbGithubAuth).repo, undefined, 'inspection must not persist an unconfirmed repository');

    const confirmed = await worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo,
        confirmExisting: true,
        authorizationEpoch: first.authorizationEpoch,
    }, extensionSender);
    assert.equal(confirmed.connected, true);
    assert.equal(required(required(worker.local.bpbGithubAuth).repo).fullName, 'me/project');
    assert.equal(required(worker.local.bpbGithubAuth).installationId, 7);
});

test('an existing-repository confirmation is generation-bound and survives worker restart', async () => {
    const repo = { owner: 'me', name: 'project', fullName: 'me/project', installationId: 7 };
    const local: LocalValues = { bpbGithubAuth: { token: 'gho_secret', account: { login: 'me' } } };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/project') return respond(200, {
            default_branch: 'main', archived: false, size: 1, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/me/project/git/ref/heads/main') {
            return respond(200, { object: { sha: 'C0' } });
        }
        if (method === 'GET' && path === '/repos/me/project/git/commits/C0') {
            return respond(200, { tree: { sha: 'T0' } });
        }
        if (method === 'GET' && path === '/repos/me/project/git/trees/T0') {
            return respond(200, { tree: [{ path: 'README.md', type: 'blob', sha: 'r' }] });
        }
        return null;
    };
    const firstWorker = createWorker({ local, github });
    const reviewed = await firstWorker.send({ type: 'GITHUB_AUTH_SELECT_REPO', repo }, EXTENSION_SENDER);
    assert.equal(reviewed.needsConfirmation, true);
    assert.equal(reviewed.authorizationEpoch, 0);

    const restartedWorker = createWorker({ local, github });
    const confirmed = await restartedWorker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo,
        confirmExisting: true,
        authorizationEpoch: reviewed.authorizationEpoch,
    }, EXTENSION_SENDER);

    assert.equal(confirmed.connected, true);
    assert.equal(required(required(local.bpbGithubAuth).repo).fullName, 'me/project');
    assert.equal(local.bpbGithubAuthEpoch, 1);
    assert.doesNotMatch(JSON.stringify(reviewed), /gho_secret/);
    assert.doesNotMatch(JSON.stringify(confirmed), /gho_secret/);
});

test('an existing-repository confirmation becomes superseded after disconnect', async () => {
    const repo = { owner: 'me', name: 'project', fullName: 'me/project' };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/project') return respond(200, {
            default_branch: 'main', archived: false, size: 1, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/me/project/git/ref/heads/main') {
            return respond(200, { object: { sha: 'C0' } });
        }
        if (method === 'GET' && path === '/repos/me/project/git/commits/C0') {
            return respond(200, { tree: { sha: 'T0' } });
        }
        if (method === 'GET' && path === '/repos/me/project/git/trees/T0') {
            return respond(200, { tree: [{ path: 'README.md', type: 'blob', sha: 'r' }] });
        }
        return null;
    };
    const worker = createWorker({
        auth: { token: 'gho_secret', account: { login: 'me' } }, github,
    });
    const reviewed = await worker.send({ type: 'GITHUB_AUTH_SELECT_REPO', repo }, EXTENSION_SENDER);
    await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);
    const stale = await worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo,
        confirmExisting: true,
        authorizationEpoch: reviewed.authorizationEpoch,
    }, EXTENSION_SENDER);

    assert.equal(stale.code, 'superseded');
    assert.equal(worker.local.bpbGithubAuth, null);
    assert.doesNotMatch(JSON.stringify(stale), /gho_secret/);
});

test('repository selection accepts GitHub\'s 409 response for an empty repository', async () => {
    const extensionSender = { url: 'chrome-extension://test/options/options.html' };
    const repo = { owner: 'me', name: 'backup', fullName: 'me/backup', defaultBranch: 'main', installationId: 7 };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/backup') return respond(200, {
            default_branch: 'main', archived: false, size: 0, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/me/backup/git/ref/heads/main') {
            return respond(409, { message: 'Git Repository is empty.' });
        }
        return null;
    };
    const worker = createWorker({ auth: { token: 'gho_secret', account: { login: 'me' } }, github });

    const result = await worker.send({ type: 'GITHUB_AUTH_SELECT_REPO', repo }, extensionSender);
    assert.equal(result.connected, true);
    assert.equal(result.inspection?.kind, 'empty');
    assert.equal(required(required(worker.local.bpbGithubAuth).repo).fullName, 'me/backup');
    assert.equal(required(worker.local.bpbGithubAuth).installationId, 7);
});

test('a delayed repository selection is superseded by disconnect', async t => {
    const started = deferred();
    const release = deferred<GithubFetchResponse | null | undefined>();
    t.after(() => release.resolve(respond(503, { message: 'test teardown' })));
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/ada/stale') {
            started.resolve();
            return release.promise;
        }
        if (method === 'GET' && path === '/repos/ada/stale/git/ref/heads/main') {
            return respond(409, { message: 'Git Repository is empty.' });
        }
        return null;
    };
    const worker = createWorker({
        auth: { token: 'gho_old_secret', account: { login: 'ada' } },
        github,
    });
    const selecting = worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo: { owner: 'ada', name: 'stale', fullName: 'ada/stale' },
    }, EXTENSION_SENDER);
    await started.promise;

    const disconnected = await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);
    release.resolve(respond(200, {
        default_branch: 'main', archived: false, size: 0, permissions: { push: true },
    }));
    const result = await selecting;

    assert.equal(disconnected.connected, false);
    assert.equal(result.phase, 'error');
    assert.equal(result.code, 'superseded');
    assert.equal(worker.local.bpbGithubAuth, null);
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
    assert.doesNotMatch(JSON.stringify(result), /gho_old_secret/);
});

for (const account of ['ada', 'grace']) {
    test(`a delayed selection cannot cross disconnect and reconnect to ${account === 'ada' ? 'the same' : 'another'} account`, async t => {
        const started = deferred();
        const release = deferred<GithubFetchResponse | null | undefined>();
        t.after(() => release.resolve(respond(503, { message: 'test teardown' })));
        const newToken = `gho_${account}_new_secret`;
        const github: GithubEndpoint = (method, path) => {
            if (method === 'GET' && path === '/repos/ada/stale') {
                started.resolve();
                return release.promise;
            }
            if (method === 'GET' && path === '/repos/ada/stale/git/ref/heads/main') {
                return respond(409, { message: 'Git Repository is empty.' });
            }
            if (method === 'POST' && path === 'https://github.com/login/device/code') return respond(200, {
                device_code: 'NEW-DEVICE', user_code: 'ABCD-1234',
                verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5,
            });
            if (method === 'POST' && path === 'https://github.com/login/oauth/access_token') {
                return respond(200, { access_token: newToken, token_type: 'bearer', scope: '' });
            }
            if (method === 'GET' && path === '/user') return respond(200, { login: account, id: 8 });
            if (method === 'GET' && path === '/user/installations') {
                return respond(200, { installations: [] });
            }
            return null;
        };
        const worker = createWorker({
            auth: { token: 'gho_old_secret', account: { login: 'ada' } },
            github,
        });
        const selecting = worker.send({
            type: 'GITHUB_AUTH_SELECT_REPO',
            repo: { owner: 'ada', name: 'stale', fullName: 'ada/stale' },
        }, EXTENSION_SENDER);
        await started.promise;
        await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);
        await worker.send({ type: 'GITHUB_AUTH_BEGIN' }, EXTENSION_SENDER);
        required(worker.session.bpbGithubAuthPending).nextPollAt = 0;
        const authorized = await worker.send({ type: 'GITHUB_AUTH_STATE' }, EXTENSION_SENDER);

        release.resolve(respond(200, {
            default_branch: 'main', archived: false, size: 0, permissions: { push: true },
        }));
        const stale = await selecting;

        assert.equal(authorized.phase, 'authorized');
        assert.equal(stale.code, 'superseded');
        assert.equal(required(worker.local.bpbGithubAuth).token, newToken);
        assert.equal(required(required(worker.local.bpbGithubAuth).account).login, account);
        assert.equal(required(worker.local.bpbGithubAuth).repo, null);
        assert.equal(worker.local.bpbGithubAuthEpoch, 2);
        assert.doesNotMatch(JSON.stringify(authorized), new RegExp(newToken));
        assert.doesNotMatch(JSON.stringify(stale), /gho_old_secret/);
    });
}

test('a verified credential import supersedes an older repository inspection', async t => {
    const started = deferred();
    const release = deferred<GithubFetchResponse | null | undefined>();
    t.after(() => release.resolve(respond(503, { message: 'test teardown' })));
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/ada/stale') {
            started.resolve();
            return release.promise;
        }
        if (method === 'GET' && path === '/repos/ada/stale/git/ref/heads/main') {
            return respond(409, { message: 'Git Repository is empty.' });
        }
        if (method === 'GET' && path === '/user') return respond(200, { login: 'grace', id: 9 });
        if (method === 'GET' && path === '/user/installations') return respond(200, {
            installations: [{ id: 44, app_slug: 'better-peakbagger-backup' }],
        });
        if (method === 'GET' && path === '/user/installations/44/repositories') return respond(200, {
            repositories: [{
                id: 88, name: 'backup', full_name: 'grace/backup', default_branch: 'main',
                owner: { login: 'grace' },
            }],
        });
        if (method === 'GET' && path === '/repos/grace/backup') return respond(200, {
            default_branch: 'main', archived: false, size: 0, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/grace/backup/git/ref/heads/main') {
            return respond(409, { message: 'Git Repository is empty.' });
        }
        return null;
    };
    const worker = createWorker({
        auth: { token: 'gho_old_secret', account: { login: 'ada' } },
        github,
    });
    const selecting = worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo: { owner: 'ada', name: 'stale', fullName: 'ada/stale' },
    }, EXTENSION_SENDER);
    await started.promise;
    const payload = Transfer.buildPayload({ theme: 'dark' }, {
        extensionVersion: '3.5.0',
        exportedAt: '2026-08-09T12:00:00.000Z',
        githubConnection: {
            token: 'ghu_imported_secret',
            repository: { owner: 'grace', name: 'backup', id: 88 },
        },
    });
    const imported = await worker.send({
        type: 'SETTINGS_FILE_IMPORT', content: Transfer.serialize(payload),
    }, EXTENSION_SENDER);
    release.resolve(respond(200, {
        default_branch: 'main', archived: false, size: 0, permissions: { push: true },
    }));
    const stale = await selecting;

    assert.equal(imported.ok, true);
    assert.equal(stale.code, 'superseded');
    assert.equal(required(worker.local.bpbGithubAuth).token, 'ghu_imported_secret');
    assert.equal(required(required(worker.local.bpbGithubAuth).repo).fullName, 'grace/backup');
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
    assert.doesNotMatch(JSON.stringify(imported), /ghu_imported_secret/);
    assert.doesNotMatch(JSON.stringify(stale), /gho_old_secret/);
});

test('the second repository selection supersedes the first delayed inspection', async t => {
    const started = deferred();
    const release = deferred<GithubFetchResponse | null | undefined>();
    t.after(() => release.resolve(respond(503, { message: 'test teardown' })));
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/ada/first') {
            started.resolve();
            return release.promise;
        }
        if (method === 'GET' && path === '/repos/ada/second') return respond(200, {
            default_branch: 'main', archived: false, size: 0, permissions: { push: true },
        });
        if (method === 'GET' && /\/repos\/ada\/(first|second)\/git\/ref\/heads\/main/.test(path)) {
            return respond(409, { message: 'Git Repository is empty.' });
        }
        return null;
    };
    const worker = createWorker({
        auth: { token: 'gho_secret', account: { login: 'ada' } }, github,
    });
    const first = worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO', repo: { owner: 'ada', name: 'first' },
    }, EXTENSION_SENDER);
    await started.promise;
    const second = await worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO', repo: { owner: 'ada', name: 'second' },
    }, EXTENSION_SENDER);
    release.resolve(respond(200, {
        default_branch: 'main', archived: false, size: 0, permissions: { push: true },
    }));
    const stale = await first;

    assert.equal(second.connected, true);
    assert.equal(stale.code, 'superseded');
    assert.equal(required(required(worker.local.bpbGithubAuth).repo).name, 'second');
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
    assert.doesNotMatch(JSON.stringify(second), /gho_secret/);
});

test('repository discovery cannot reconcile a selection after disconnect', async t => {
    const started = deferred();
    const release = deferred<GithubFetchResponse | null | undefined>();
    t.after(() => release.resolve(respond(503, { message: 'test teardown' })));
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/user/installations') {
            started.resolve();
            return release.promise;
        }
        return null;
    };
    const worker = createWorker({
        auth: {
            token: 'gho_secret',
            account: { login: 'ada' },
            repo: { owner: 'ada', name: 'old', branch: 'main' },
            installationId: 7,
        },
        github,
    });
    const discovery = worker.send({ type: 'GITHUB_AUTH_DISCOVER' }, EXTENSION_SENDER);
    await started.promise;
    await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);
    release.resolve(respond(200, { installations: [] }));
    const stale = await discovery;

    assert.equal(stale.code, 'superseded');
    assert.equal(worker.local.bpbGithubAuth, null);
    assert.equal(worker.local.bpbGithubAuthEpoch, 1);
    assert.doesNotMatch(JSON.stringify(stale), /gho_secret/);
});

test('repository selection storage failure preserves the prior authorization generation', async () => {
    const initial = { token: 'gho_secret', account: { login: 'ada' } };
    const worker = createWorker({
        auth: initial,
        github: (method, path) => {
            if (method === 'GET' && path === '/repos/ada/backup') return respond(200, {
                default_branch: 'main', archived: false, size: 0, permissions: { push: true },
            });
            if (method === 'GET' && path === '/repos/ada/backup/git/ref/heads/main') {
                return respond(409, { message: 'Git Repository is empty.' });
            }
            return null;
        },
        localSetHook: patch => {
            if (patch.bpbGithubAuth?.repo) throw new Error('selection storage failed');
        },
    });

    const result = await worker.send({
        type: 'GITHUB_AUTH_SELECT_REPO',
        repo: { owner: 'ada', name: 'backup', installationId: 7 },
    }, EXTENSION_SENDER);

    assert.equal(result.phase, 'error');
    assert.deepEqual(structuredClone(worker.local.bpbGithubAuth), initial);
    assert.equal(worker.local.bpbGithubAuthEpoch, undefined);
    assert.doesNotMatch(JSON.stringify(result), /gho_secret/);
});

test('repository reconciliation storage failure preserves repo and installation together', async () => {
    const initial = {
        token: 'gho_secret',
        account: { login: 'ada' },
        repo: { owner: 'ada', name: 'revoked', branch: 'main' },
        installationId: 7,
    };
    const worker = createWorker({
        auth: initial,
        github: (method, path) => {
            if (method === 'GET' && path === '/user/installations') {
                return respond(200, { installations: [] });
            }
            return null;
        },
        localSetHook: patch => {
            if (patch.bpbGithubAuth?.repo === null) throw new Error('reconciliation storage failed');
        },
    });

    const result = await worker.send({ type: 'GITHUB_AUTH_DISCOVER' }, EXTENSION_SENDER);

    assert.equal(result.phase, 'error');
    assert.deepEqual(structuredClone(worker.local.bpbGithubAuth), initial);
    assert.equal(worker.local.bpbGithubAuthEpoch, undefined);
    assert.doesNotMatch(JSON.stringify(result), /gho_secret/);
});

test('disconnect storage failure keeps the complete connected authorization', async () => {
    const initial = {
        token: 'gho_secret',
        account: { login: 'ada' },
        repo: { owner: 'ada', name: 'backup', branch: 'main' },
        installationId: 7,
    };
    const worker = createWorker({
        auth: initial,
        github: () => null,
        localSetHook: patch => {
            if (patch.bpbGithubAuth === null) throw new Error('disconnect storage failed');
        },
    });

    const result = await worker.send({ type: 'GITHUB_AUTH_DISCONNECT' }, EXTENSION_SENDER);

    assert.equal(result.phase, 'error');
    assert.deepEqual(structuredClone(worker.local.bpbGithubAuth), initial);
    assert.equal(worker.local.bpbGithubAuthEpoch, undefined);
    assert.doesNotMatch(JSON.stringify(result), /gho_secret/);
});

test('repository selection rejects ambiguous root backup folders', async () => {
    const extensionSender = { url: 'chrome-extension://test/options/options.html' };
    const repo = { owner: 'me', name: 'project', fullName: 'me/project', defaultBranch: 'main' };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'GET' && path === '/repos/me/project') return respond(200, {
            default_branch: 'main', archived: false, size: 1, permissions: { push: true },
        });
        if (method === 'GET' && path === '/repos/me/project/git/ref/heads/main') return respond(200, { object: { sha: 'C0' } });
        if (method === 'GET' && path === '/repos/me/project/git/commits/C0') return respond(200, { tree: { sha: 'T0' } });
        if (method === 'GET' && path === '/repos/me/project/git/trees/T0') return respond(200, {
            tree: [{ path: '2026-07-12-some-peak-a123', type: 'tree', sha: 'F0' }],
        });
        return null;
    };
    const worker = createWorker({ auth: { token: 'gho_secret', account: { login: 'me' } }, github });
    const result = await worker.send({ type: 'GITHUB_AUTH_SELECT_REPO', repo }, extensionSender);
    assert.equal(result.connected, false);
    assert.equal(errorCode(result), 'repo-conflict');
    assert.equal(required(worker.local.bpbGithubAuth).repo, undefined);
});

test('a restarted worker resumes a pending device flow from session storage', async () => {
    const session: SessionValues = {};
    const local: LocalValues = { bpbGithubAuth: {
        token: 'gho_old',
        repo: { owner: 'old-account', name: 'old-repo', branch: 'main' },
        installationId: 99,
    } };
    const extensionSender = { url: 'chrome-extension://test/options/options.html' };
    const github: GithubEndpoint = (method, path) => {
        if (method === 'POST' && path === 'https://github.com/login/device/code') return respond(200, {
            device_code: 'DC', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device',
            expires_in: 900, interval: 5,
        });
        if (method === 'POST' && path === 'https://github.com/login/oauth/access_token') {
            return respond(200, { access_token: 'gho_resumed', token_type: 'bearer', scope: '' });
        }
        if (method === 'GET' && path === '/user') return respond(200, { login: 'ada', id: 7 });
        if (method === 'GET' && path === '/user/installations') return respond(200, { installations: [] });
        return null;
    };

    const firstWorker = createWorker({ github, session, local });
    const began = await firstWorker.send({ type: 'GITHUB_AUTH_BEGIN' }, extensionSender);
    assert.equal(began.phase, 'polling');
    assert.equal(required(session.bpbGithubAuthPending).deviceCode, 'DC');

    // Simulate the service worker being torn down and later woken by the next
    // options-page status message after the server interval has elapsed.
    required(session.bpbGithubAuthPending).nextPollAt = 0;
    const restartedWorker = createWorker({ github, session, local });
    const resumed = await restartedWorker.send({ type: 'GITHUB_AUTH_STATE' }, extensionSender);
    assert.equal(resumed.phase, 'authorized');
    assert.equal(required(local.bpbGithubAuth).token, 'gho_resumed');
    assert.equal(required(local.bpbGithubAuth).repo, null, 'a new authorization must require a fresh inspected repository choice');
    assert.equal(required(local.bpbGithubAuth).installationId, null);
    assert.equal(session.bpbGithubAuthPending, undefined);
});


test('rejected saves and changed or cleared persisted reports never publish an unconfirmed sidecar', async () => {
    for (const persisted of ['Saved server report', '', 'Changed later']) {
        const backend = gitDataBackend();
        const worker = createWorker({ settings: { enableGithubBackup: true, autoGithubBackup: true }, auth: AUTH, github: backend.handler });
        const pending = editSnapshot();
        pending.identity.ascentId = 7654321;
        pending.snapshot.report = { markdown: 'UNSAVED attempted report', submitted: 'UNSAVED attempted report' };
        await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, EDIT_SENDER);
        const page = { ascent: { id: 7654321, date: '2026-07-12' }, peak: { id: 2296, name: 'Mount Rainier' },
            report: { markdown: persisted, submitted: persisted } };
        const preflight = await worker.send({ type: 'GITHUB_ASCENT_BACKUP_PREFLIGHT', page, pageComplete: true }, PEAK_SENDER);
        assert.equal(preflight.fresh, false);
        const automatic = await worker.send({ type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true }, PEAK_SENDER);
        assert.equal(errorCode(automatic), 'no-fresh-save');
        assert.equal(worker.githubCalls.length, 0);
        const manual = await worker.send({ type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true }, PEAK_SENDER);
        assert.equal(manual.ok, true);
        assert.doesNotMatch(JSON.stringify(backend.state.contents), /UNSAVED attempted report/);
        assert.ok(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey(pending)], 'unconfirmed attempt remains recoverable');
    }
});

test('legacy snapshots without submission proof are not fresh saves', async () => {
    const worker = createWorker({ auth: AUTH, github: () => { throw new Error('must not write'); } });
    const pending: Omit<ReturnType<typeof editSnapshot>, 'attemptId'> & { attemptId?: string } = editSnapshot();
    delete pending.attemptId;
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, EDIT_SENDER);
    const result = await worker.send({ type: 'GITHUB_ASCENT_BACKUP_PREFLIGHT', page: {
        ...pending.snapshot, ascent: { ...pending.snapshot.ascent, id: 7654321 },
    }, pageComplete: true }, PEAK_SENDER);
    assert.equal(result.fresh, false);
});


test('an older successful write preserves a same-key replacement made in the same clock tick', async () => {
    const backend = gitDataBackend();
    const release = deferred<GithubFetchResponse | null | undefined>();
    let writing = false;
    const worker = createWorker({ auth: AUTH, clockNow: Date.now(), github: (method, path, body) => {
        if (method === 'PATCH') { writing = true; return release.promise; }
        return backend.handler(method, path, body);
    } });
    const pending = editSnapshot();
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...pending }, EDIT_SENDER);
    const original = structuredClone(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()]);
    const page = { ...pending.snapshot, ascent: { ...pending.snapshot.ascent, id: 7654321 } };
    const write = worker.send({ type: 'GITHUB_BACKUP_ASCENT', page, pageComplete: true, auto: true }, PEAK_SENDER);
    await waitFor(() => writing);
    const newer = editSnapshot();
    newer.snapshot.report = { markdown: 'NEWER SAVE', submitted: 'NEWER SAVE' };
    await worker.send({ type: 'GITHUB_BACKUP_SNAPSHOT', ...newer }, EDIT_SENDER);
    const replacement = required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()];
    assert.equal(replacement.savedAt, original.savedAt);
    assert.notEqual(replacement.generation, original.generation);
    release.resolve(respond(200, { object: { sha: 'C1' } }));
    assert.equal((await write).ok, true);
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()].generation, replacement.generation);
    assert.equal(required(worker.session.bpbGithubSnapshots)[storedSnapshotKey()].snapshot.report.markdown, 'NEWER SAVE');
});


test('settings backup cannot switch repositories while its root-file batch waits', async () => {
    const backend = gitDataBackend();
    let reads = 0;
    const worker = createWorker({ auth: AUTH, github: backend.handler,
        localGetHook: keys => { if ([keys].flat().includes('bpbGithubAuth')) reads++; } });
    const pending = worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    await waitFor(() => reads >= 1);
    worker.local.bpbGithubAuth = { ...AUTH, repo: { ...AUTH.repo, name: 'replacement' } };
    worker.local.bpbGithubAuthEpoch = 1;
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(errorCode(result), 'superseded');
    assert.equal(worker.githubCalls.length, 0, 'no root-file write may be rebound to the new connection');
});


test('settings success signatures are scoped to the repository and authorization lifetime', async () => {
    const backend = gitDataBackend();
    const settings = { autoSettingsBackup: true };
    const worker = createWorker({ settings, auth: AUTH, github: (method, path, body) =>
        backend.handler(method, path.replace('/repos/me/replacement', '/repos/me/backup'), body) });
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.scope);
    const firstScope = required(worker.local.bpbSettingsBackupState?.scope);
    assert.equal(backend.state.commits, 1);
    worker.local.bpbGithubAuth = { ...AUTH, repo: { ...AUTH.repo, name: 'replacement' } };
    worker.local.bpbGithubAuthEpoch = 1;
    worker.fireStorageChange({ bpbGithubAuth: { newValue: worker.local.bpbGithubAuth } }, 'local');
    await waitFor(() => worker.alarms.created.some(entry => entry.name === 'bpb-settings-backup'));
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.scope && worker.local.bpbSettingsBackupState?.scope !== firstScope);
    assert.equal(backend.state.commits, 2, 'unchanged content must reach a newly selected repository');
    const replacementScope = required(worker.local.bpbSettingsBackupState?.scope);
    worker.local.bpbGithubAuthEpoch = 2;
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.scope && worker.local.bpbSettingsBackupState?.scope !== replacementScope);
    assert.equal(backend.state.commits, 3, 'reconnecting creates a new authorization lifetime');
    worker.fireAlarm('bpb-settings-backup');
    await settleQuietly();
    assert.equal(backend.state.commits, 3, 'unchanged content in the same destination still skips');
});

test('an old in-flight root backup cannot stamp success for a replacement connection', async () => {
    const backend = gitDataBackend();
    const held = deferred<GithubFetchResponse | null | undefined>();
    let patchStarted = false;
    const worker = createWorker({ settings: { autoSettingsBackup: true }, auth: AUTH,
        github: (method, path, body) => {
            if (method === 'PATCH') { patchStarted = true; return held.promise; }
            return backend.handler(method, path, body);
        } });
    const writing = worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    await waitFor(() => patchStarted);
    worker.local.bpbGithubAuth = { ...AUTH, repo: { ...AUTH.repo, name: 'replacement' } };
    worker.local.bpbGithubAuthEpoch = 1;
    held.resolve(respond(200, { object: { sha: 'C1' } }));
    assert.equal((await writing).ok, true);
    assert.equal(worker.local.bpbSettingsBackupState, undefined);
});


test('a fresh profile cannot replace an existing settings backup without review', async () => {
    const backend = rootDataBackend();
    const original = Transfer.serialize(Transfer.buildPayload({ theme: 'dark' }));
    backend.state.contents['settings.json'] = original;
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const result = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.equal(errorCode(result), 'backup-review');
    assert.equal(backend.state.contents['settings.json'], original);
    assert.equal(backend.state.commits, 0);
    const confirmed = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP', review: result.review }, EXTENSION_SENDER);
    assert.equal(confirmed.ok, true);
    assert.equal(backend.state.commits, 1);
});

test('a manual favorites backup reviews a pre-existing remote and refuses a stale confirmation', async () => {
    const backend = rootDataBackend();
    const original = favoriteBackup([favorite(1)]);
    backend.state.contents[favoriteFile] = original;
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const review = await worker.send(favoritesAction('backup'), EXTENSION_SENDER);
    assert.ok(review.ok && review.needsReview);
    assert.deepEqual(structuredClone(review.preview?.remote), [favorite(1)]);
    assert.equal(backend.state.contents[favoriteFile], original);
    const newer = favoriteBackup([favorite(2)]);
    backend.state.contents[favoriteFile] = newer;
    const confirm = (preview: Reply) => worker.send(favoritesAction('confirm', {
        reviewId: required(preview.preview).id, mode: 'device',
    }), EXTENSION_SENDER);
    assert.equal(errorCode(await confirm(review)), 'stale');
    assert.equal(backend.state.contents[favoriteFile], newer);
    assert.equal(backend.state.commits, 0);
    assert.equal((await confirm(await worker.send(favoritesAction('backup'), EXTENSION_SENDER))).ok, true);
    assert.deepEqual(readFavoriteFile(backend), []);
    assert.equal(backend.state.commits, 1);
});

test('automatic backup preserves another device and stale replacement reviews cannot overwrite newer content', async () => {
    const backend = rootDataBackend();
    const original = Transfer.serialize(Transfer.buildPayload({ theme: 'dark' }));
    backend.state.contents['settings.json'] = original;
    const worker = createWorker({ settings: { autoSettingsBackup: true }, auth: AUTH, github: backend.handler });
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.needsReview);
    assert.equal(backend.state.commits, 0);
    const review = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    const newer = Transfer.serialize(Transfer.buildPayload({ theme: 'light', units: 'metric' }));
    backend.state.contents['settings.json'] = newer;
    const stale = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP', review: review.review }, EXTENSION_SENDER);
    assert.equal(errorCode(stale), 'backup-review');
    assert.equal(backend.state.contents['settings.json'], newer);
    assert.equal(backend.state.commits, 0);
    assert.equal((await worker.send({ type: 'GITHUB_SETTINGS_BACKUP', review: stale.review }, EXTENSION_SENDER)).ok, true);
    backend.state.contents['settings.json'] = original;
    worker.sync.bpbSettings.theme = 'light';
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.needsReview);
    assert.equal(backend.state.contents['settings.json'], original);
    assert.equal(backend.state.commits, 1, 'an established device also preserves subsequent remote edits');
});

// Serves restore reads (the contents API) from the persistent root-file view.
const servingContents = (backend: ReturnType<typeof rootDataBackend>): GithubEndpoint => (method, path, body) => {
    const match = method === 'GET' ? /^\/repos\/me\/[^/]+\/contents\/([^?]+)/.exec(path) : null;
    if (!match) return backend.handler(method, path, body);
    const text = backend.state.contents[decodeURIComponent(match[1]!)];
    return text === undefined ? respond(404, { message: 'Not Found' })
        : respond(200, { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') });
};

test('restoring the GitHub settings backup adopts it, so the next backup needs no review', async () => {
    const backend = rootDataBackend();
    // An older or partial backup: restoring it cannot make every local value
    // match, so the restored device's copy still differs from GitHub's.
    const remote = Transfer.serialize(Transfer.buildPayload({ theme: 'light' }));
    backend.state.contents['settings.json'] = remote;
    const worker = createWorker({ settings: { autoSettingsBackup: true, theme: 'dark', units: 'metric' },
        auth: AUTH, github: servingContents(backend) });
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.needsReview);

    const restore = await worker.send({ type: 'GITHUB_SETTINGS_RESTORE' }, EXTENSION_SENDER);
    assert.equal(restore.content, remote);
    assert.equal(typeof restore.scope, 'string');
    // The options page applied the restored file it read from GitHub.
    worker.sync.bpbSettings.theme = 'light';
    const restored = { type: 'GITHUB_SETTINGS_RESTORED', content: restore.content, scope: restore.scope };
    assert.equal((await worker.send(restored, PEAK_SENDER)).error, 'forbidden');
    assert.equal(worker.local.bpbSettingsBackupState?.needsReview, true);
    assert.equal(errorCode(await worker.send({ ...restored, scope: undefined }, EXTENSION_SENDER)), 'connection-changed');
    assert.equal(worker.local.bpbSettingsBackupState?.needsReview, true);
    assert.equal((await worker.send(restored, EXTENSION_SENDER)).ok, true);
    assert.equal(worker.local.bpbSettingsBackupState?.needsReview, undefined,
        'the restored device must stop reporting that GitHub has a different backup');

    const backup = await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER);
    assert.equal(backup.ok, true, 'backing up right after a restore must not ask to replace what was restored');
    assert.equal(backend.state.commits, 1);
    assert.equal(JSON.parse(backend.state.contents['settings.json']).settings.units, 'metric');
});

test('a restore adopted from a stale read still protects a newer GitHub backup', async () => {
    const backend = rootDataBackend();
    const remote = Transfer.serialize(Transfer.buildPayload({ theme: 'light' }));
    backend.state.contents['settings.json'] = remote;
    const worker = createWorker({ settings: { theme: 'dark' }, auth: AUTH, github: servingContents(backend) });
    const restore = await worker.send({ type: 'GITHUB_SETTINGS_RESTORE' }, EXTENSION_SENDER);
    const newer = Transfer.serialize(Transfer.buildPayload({ theme: 'light', units: 'metric' }));
    backend.state.contents['settings.json'] = newer;
    assert.equal((await worker.send({ type: 'GITHUB_SETTINGS_RESTORED', content: restore.content, scope: restore.scope },
        EXTENSION_SENDER)).ok, true);
    assert.equal(errorCode(await worker.send({ type: 'GITHUB_SETTINGS_BACKUP' }, EXTENSION_SENDER)), 'backup-review');
    assert.equal(backend.state.contents['settings.json'], newer);
    assert.equal(errorCode(await worker.send({ type: 'GITHUB_SETTINGS_RESTORED', content: '{}', scope: restore.scope },
        EXTENSION_SENDER)), 'backup-invalid');
});

test('a settings restore read from another repository cannot vouch for the current one', async () => {
    const backend = rootDataBackend();
    const remote = Transfer.serialize(Transfer.buildPayload({ theme: 'light' }));
    backend.state.contents['settings.json'] = remote;
    const worker = createWorker({ settings: { autoSettingsBackup: true, theme: 'dark' }, auth: AUTH,
        github: servingContents(backend) });
    worker.fireAlarm('bpb-settings-backup');
    await waitFor(() => worker.local.bpbSettingsBackupState?.needsReview);
    const restore = await worker.send({ type: 'GITHUB_SETTINGS_RESTORE' }, EXTENSION_SENDER);
    const restored = { type: 'GITHUB_SETTINGS_RESTORED', content: restore.content, scope: restore.scope };
    // A reconnect to the same repository while the confirmation was open.
    worker.local.bpbGithubAuthEpoch = 1;
    assert.equal(errorCode(await worker.send(restored, EXTENSION_SENDER)), 'connection-changed');
    assert.equal(worker.local.bpbSettingsBackupState?.needsReview, true);
    // The user switched repositories while the restore confirmation was open.
    worker.local.bpbGithubAuth = { ...AUTH, repo: { ...AUTH.repo, name: 'replacement' } };
    worker.local.bpbGithubAuthEpoch = 2;
    assert.equal(errorCode(await worker.send(restored, EXTENSION_SENDER)), 'connection-changed');
    assert.equal(worker.local.bpbSettingsBackupState?.needsReview, true,
        'another repository must keep reporting its different backup');
});

test('recording a restored settings baseline answers storage failures in the route contract', async () => {
    const backend = rootDataBackend();
    backend.state.contents['settings.json'] = Transfer.serialize(Transfer.buildPayload({ theme: 'light' }));
    let failWrites = false;
    const worker = createWorker({ settings: { theme: 'dark' }, auth: AUTH, github: servingContents(backend),
        localSetHook: async patch => {
            if (failWrites && 'bpbSettingsBackupState' in patch) throw new Error('quota exceeded');
        } });
    const restore = await worker.send({ type: 'GITHUB_SETTINGS_RESTORE' }, EXTENSION_SENDER);
    failWrites = true;
    const adopted = await worker.send({ type: 'GITHUB_SETTINGS_RESTORED', content: restore.content, scope: restore.scope },
        EXTENSION_SENDER);
    assert.equal(adopted.ok, false, 'a storage failure answers { ok: false } instead of rejecting the route');
    assert.equal(typeof errorCode(adopted), 'string');
    assert.equal(worker.local.bpbSettingsBackupState, undefined, 'no baseline was recorded');
});

test('a favorites restore cannot cross connections or overwrite a concurrent local edit', async () => {
    const backend = rootDataBackend();
    backend.state.contents[favoriteFile] = favoriteBackup([favorite(7)]);
    const worker = createWorker({ auth: AUTH, github: backend.handler });
    const prepare = () => worker.send(favoritesAction('restore'), EXTENSION_SENDER);
    const confirm = (review: Reply) => worker.send(favoritesAction('confirm', {
        reviewId: required(review.preview).id, mode: 'github',
    }), EXTENSION_SENDER);
    const first = await prepare();
    worker.local.bpbGithubAuthEpoch = 1;
    assert.equal(errorCode(await confirm(first)), 'superseded');

    const next = await prepare();
    const local = { schemaVersion: 1 as const, entries: [favorite(9)] };
    worker.local.bpbFavoriteClimbers = structuredClone(local);
    assert.equal(errorCode(await confirm(next)), 'stale');
    assert.deepEqual(worker.local.bpbFavoriteClimbers, local);
    assert.equal((await confirm(await prepare())).ok, true);
    assert.deepEqual(worker.local.bpbFavoriteClimbers?.entries, [favorite(7)]);
    assert.equal(backend.state.commits, 0);
});
