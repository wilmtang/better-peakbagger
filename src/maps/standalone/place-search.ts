// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createRetryCooldown } from '../../ui/retry-cooldown.ts';
import type { PeakBounds } from './peak-catalog.ts';
import {
    PLACE_QUERY_LIMIT, PLACE_SEARCH_LIMIT, classifyPlaceQuery, normalizePlaceLocality, normalizePlaceQuery, placeText, rankPlaces, searchBounds,
    type NamedPlace, type PlaceHit, type PlacePoint, type createSummitSearch, type readPlaceReply,
} from './place-search-model.ts';
import { requestPlaces, type createPlaceSearchQuota, type PlaceRequest } from './place-search-online.ts';

type OnlineStatus = 'idle' | 'pending' | 'ready' | 'failed' | 'limited' | 'retired';
interface Options {
    endpoint: string | null;
    // Canonical names answer first; the alias and locality index replaces
    // them when it arrives, and a failed alias read retries on the next open.
    loadSummits: () => Promise<ReturnType<typeof createSummitSearch> | null>;
    loadAliases?: () => Promise<ReturnType<typeof createSummitSearch> | null>;
    bias: () => PlacePoint | null;
    quota: ReturnType<typeof createPlaceSearchQuota>;
    fetcher?: typeof fetch;
}

export interface PlaceSearchState {
    text: string;
    hits: PlaceHit[];
    guidance: string | null;
    localState: 'loading' | 'ready' | 'failed';
    online: OnlineStatus;
    consent: boolean;
    offerOnline: boolean;
    available: boolean;
    scoped: boolean;
    truncated: boolean;
    canRetry: boolean;
}

const CACHE_TTL = 120_000, CACHE_LIMIT = 24;
type RemoteResults = NonNullable<ReturnType<typeof readPlaceReply>>;

export function createPlaceSearch({ endpoint, loadSummits, loadAliases, bias, quota, fetcher = fetch }: Options) {
    let active = false, paused = false, disposed = false, consent = false, frozen = false, blocked = false;
    let phase: OnlineStatus = 'idle', localState: PlaceSearchState['localState'] = 'loading';
    let text = '', input = classifyPlaceQuery(''), area: PeakBounds | null = null, near: PlacePoint | null = null;
    let localIndex: Awaited<ReturnType<typeof loadSummits>> = null, indexing: Promise<void> | null = null;
    let aliased = !loadAliases, aliasing: Promise<void> | null = null;
    let remote: RemoteResults | null = null, dataset: string | null = null;
    let local: NamedPlace[] = [], hits: PlaceHit[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null, pending: AbortController | null = null;
    const cache = new Map<string, { until: number; value: RemoteResults }>();
    const listeners = new Set<(state: PlaceSearchState) => void>();

    function payload(): PlaceRequest | null {
        if (input.kind !== 'name' || text.trim().length > PLACE_QUERY_LIMIT) return null;
        const { name, type, locality } = input.query;
        if ((!normalizePlaceQuery(name) && (name || !type || !area && !locality))
            || name && !placeText(name, PLACE_QUERY_LIMIT) || locality && !placeText(locality, PLACE_QUERY_LIMIT)) return null;
        return { version: 1, ...input.query, ...(area ? { bounds: area } : {}) };
    }

    const snapshot = (): PlaceSearchState => ({
        text, hits, online: phase, consent, available: !!endpoint && phase !== 'retired',
        // Canonical hits are usable immediately. An empty name search can
        // still match an alternate spelling in the second packaged index.
        localState: aliasing && input.kind === 'name' && !hits.length ? 'loading' : localState,
        scoped: area !== null, truncated: remote?.truncated ?? false,
        offerOnline: phase !== 'retired' && !!endpoint && !consent && !!payload(),
        canRetry: consent && !!payload() && !blocked && (phase === 'failed' || phase === 'limited'),
        guidance: queryGuidance(),
    });
    const publish = () => { for (const listener of listeners) listener(snapshot()); };

    function queryGuidance() {
        if (input.kind === 'local') return input.guidance;
        if (input.kind !== 'name') return null;
        if (text.trim().length > PLACE_QUERY_LIMIT) return 'Use a shorter place name.';
        if ((!endpoint || phase === 'retired') && input.query.type && input.query.type !== 'mountain') return 'Only summits and coordinates are searchable here.';
        if (input.query.type && !input.query.name && !payload()) return 'Choose Search this area or add a region.';
        return null;
    }

    function updateHits() {
        if (input.kind === 'coordinate') { hits = [input.hit]; return; }
        const preserved = new Set(frozen ? hits.map(hit => hit.key) : []);
        const selectedRemoteIds = new Set((remote?.rows ?? []).flatMap(hit =>
            preserved.has(hit.key) && hit.source.kind === 'geonames' ? [hit.source.peakbaggerId] : []));
        const localRows = local.filter(({ source }) => source.kind !== 'wikidata' || !selectedRemoteIds.has(source.peak.id));
        const ids = new Set(localRows.flatMap(hit => hit.source.kind === 'wikidata' ? [hit.source.peak.id] : []));
        const additions = (remote?.rows ?? []).filter(({ source }) =>
            source.kind !== 'geonames' || source.peakbaggerId === null || !ids.has(source.peakbaggerId));
        const ranked = rankPlaces([...localRows, ...additions], near);
        if (!frozen) { hits = ranked.slice(0, PLACE_SEARCH_LIMIT); return; }
        const remaining = new Map(ranked.map(hit => [hit.key, hit]));
        const current = hits.flatMap(hit => {
            const next = remaining.get(hit.key);
            remaining.delete(hit.key);
            return next ? [next] : [];
        });
        hits = [...current, ...remaining.values()].slice(0, PLACE_SEARCH_LIMIT);
    }

    function updateLocal() {
        const query = input.kind === 'name' ? input.query : input.kind === 'local' ? { name: input.name } : null;
        local = query && localIndex ? localIndex(query, area, near) : [];
        updateHits();
        publish();
    }

    function indexSummits() {
        if (localIndex) { indexAliases(); return; }
        if (indexing) return;
        localState = 'loading';
        indexing = loadSummits().catch(() => null).then(index => {
            indexing = null;
            if (disposed || localIndex) return;
            localIndex = index;
            localState = index ? 'ready' : 'failed';
            if (active && !paused) indexAliases();
            updateLocal();
        });
    }

    function indexAliases() {
        if (aliased || aliasing || !loadAliases) return;
        aliasing = loadAliases().catch(() => null).then(index => {
            aliasing = null;
            if (disposed) return;
            if (!index) { publish(); return; }
            aliased = true; localIndex = index; localState = 'ready';
            updateLocal();
        });
    }

    function cancel() {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        pending?.abort();
        pending = null;
        if (phase === 'pending') phase = 'idle';
    }

    const cooldown = createRetryCooldown(isBlocked => {
        blocked = isBlocked;
        if (isBlocked) {
            cancel();
            if (consent && payload()) phase = 'limited';
        }
        publish();
    });
    const unsubscribe = quota.subscribe(retryAt => { cooldown.set(retryAt); });

    function cacheKey(query: PlaceRequest, version: string) {
        return JSON.stringify([version, normalizePlaceQuery(query.name), query.type ?? '',
            query.locality?.split(',').map(normalizePlaceLocality) ?? [], query.bounds ?? null]);
    }

    async function searchRemote(query: PlaceRequest, refresh: boolean) {
        if (!endpoint) return;
        const owner = new AbortController();
        pending = owner;
        const retryAt = await quota.current();
        if (pending !== owner) return;
        if (retryAt > Date.now()) {
            pending = null; phase = 'limited';
            cooldown.set(retryAt);
            return;
        }
        const saved = !refresh && dataset ? cache.get(cacheKey(query, dataset)) : null;
        const reply = saved && saved.until > Date.now() ? { kind: 'ready' as const, value: saved.value }
            : await requestPlaces(endpoint, query, owner.signal, fetcher);
        if (reply.kind === 'limited') {
            const current = pending === owner;
            if (current) { pending = null; phase = 'limited'; }
            // A received 429 belongs to every map tab, including when
            // its original query changed before the response was handled.
            void quota.retain(reply.retryAt);
            // A deadline that already expired produces no quota notification.
            if (current && !blocked) publish();
            return;
        }
        if (pending !== owner) return;
        pending = null;
        if (reply.kind === 'ready') {
            if (dataset !== reply.value.date) { dataset = reply.value.date; cache.clear(); }
            remote = reply.value; phase = 'ready';
            if (!saved || saved.until <= Date.now()) {
                cache.set(cacheKey(query, dataset), { until: Date.now() + CACHE_TTL, value: reply.value });
                if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
            }
        } else if (reply.kind === 'retired') {
            phase = 'retired'; consent = false; remote = null; cache.clear(); dataset = null;
        } else if (reply.kind !== 'cancelled') phase = 'failed';
        updateHits();
        publish();
    }

    function schedule({ immediate = false, refresh = false } = {}) {
        const query = payload();
        if (!active || paused || !endpoint || !consent || !query || pending || timer !== null) return;
        if (blocked) { phase = 'limited'; publish(); return; }
        if (!immediate && query.name && [...normalizePlaceQuery(query.name)].length < 3) return;
        phase = 'pending';
        publish();
        if (immediate) void searchRemote(query, refresh);
        else timer = setTimeout(() => { timer = null; void searchRemote(query, refresh); }, 250);
    }

    function replaceQuery() {
        cancel();
        frozen = false;
        near = bias();
        remote = null;
        if (phase !== 'retired') phase = 'idle';
        updateLocal();
        schedule();
    }

    return {
        subscribe(listener: (state: PlaceSearchState) => void) {
            listeners.add(listener); listener(snapshot());
            return () => { listeners.delete(listener); };
        },
        open() {
            active = true;
            indexSummits();
            if (phase === 'idle') schedule();
            publish();
        },
        close() { active = false; cancel(); publish(); },
        composition() { cancel(); publish(); },
        query(value: string) {
            const next = value.slice(0, 2048);
            if (next === text) { if (phase === 'idle') schedule(); return; }
            text = next; input = classifyPlaceQuery(text); replaceQuery();
        },
        scope(bounds: PeakBounds | null) {
            const next = bounds ? searchBounds(bounds) : null;
            if (bounds && !next) return;
            area = next; replaceQuery();
        },
        freezeOrder() { frozen = true; },
        enable() {
            if (!active || consent || !endpoint || phase === 'retired' || !payload()) return;
            consent = true; schedule({ immediate: true }); publish();
        },
        disable() {
            cancel(); consent = false; remote = null; dataset = null; cache.clear();
            if (phase !== 'retired') phase = 'idle';
            updateHits(); publish();
        },
        submitShort() {
            const query = payload();
            if (phase === 'idle' && query?.name && [...normalizePlaceQuery(query.name)].length < 3) schedule({ immediate: true });
        },
        retry() { if (snapshot().canRetry) schedule({ immediate: true, refresh: true }); },
        suspend() { paused = true; cancel(); cooldown.suspend(); publish(); },
        resume() {
            paused = false; cooldown.resume();
            if (active) { indexSummits(); publish(); }
            if (phase === 'idle') schedule();
        },
        dispose() { disposed = true; cancel(); unsubscribe(); quota.dispose(); cooldown.dispose(); listeners.clear(); },
    };
}

export type PlaceSearchController = ReturnType<typeof createPlaceSearch>;
