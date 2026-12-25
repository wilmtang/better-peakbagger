<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, type Snippet } from 'svelte';
    import { coordinateLabel, type PeakMapState, type MapControlActions } from './peak-map-state.ts';
    import { PEAK_BASEMAPS, startingPeakBasemap } from './peak-map-basemaps.ts';
    import { normalizeLongitude } from './peak-catalog.ts';
    import MapControls from './MapControls.svelte';
    import { focusTargets } from './peak-map-focus.ts';

    interface Props {
        readonly state: PeakMapState;
        readonly actions: MapControlActions;
        readonly onHost: (host: HTMLElement) => void;
        readonly onLoad: (event: MouseEvent) => void;
        readonly onUseLocation: (event: MouseEvent) => void;
        readonly onRetry: (event: MouseEvent) => void;
        readonly onRetryGraphics: (event: MouseEvent) => void;
        readonly tools?: Snippet;
    }

    const { state: model, actions, onHost, onLoad, onUseLocation, onRetry, onRetryGraphics, tools }: Props = $props();
    const focus = focusTargets();
    // Name the searched place only when the map will open on it; a
    // details-only place beyond map coverage keeps the previous start.
    const chosenName = $derived.by(() => {
        const place = model.place, peak = model.selected;
        if (!place || model.startSource !== 'custom') return null;
        const lat = peak?.latitude ?? place.point.lat, lon = normalizeLongitude(peak?.longitude ?? place.point.lon);
        return model.start.lat === lat && normalizeLongitude(model.start.lon) === lon ? peak?.name ?? place.name : null;
    });
    const initialBase = $derived(model.basemap?.selected ?? startingPeakBasemap(model.settings));
    const loadBlocked = $derived(model.settingsPending || model.webgl === 'starting');
    const locateMessage: Record<PeakMapState['location'], string> = {
        unsupported: '', idle: '', locating: 'Finding your location…', located: 'Map centred near your location',
        denied: 'Location is blocked for this page', refused: 'Location wasn’t allowed', failed: 'Couldn’t get your location',
    };
    const locationMessage: Record<PeakMapState['location'], string> = {
        unsupported: '', idle: '', locating: 'Finding your location…', located: 'Starting near your location',
        denied: 'Location is blocked for this page', refused: 'Location wasn’t allowed', failed: 'Couldn’t get your location',
    };
    const loadingGraphics = $derived(model.webgl === 'starting' || model.graphicsRetrying);
    const graphicsError = $derived(model.webgl === 'lost' ? 'The map lost its WebGL connection. Retry to reopen it.'
        : model.webgl === 'unavailable' ? 'This map requires WebGL 2. Check that graphics acceleration is enabled in your browser.'
            : model.webgl === 'error' ? 'The map couldn’t start. Retry to reopen it.' : null);
    let host: HTMLElement;
    let now = $state(Date.now());
    const retryAt = $derived(model.basemap?.retryAt ?? 0);
    const retryBlocked = $derived(retryAt > now);
    const terrainBlocked = $derived(model.terrainRetryAt > now);
    const terrainVisible = $derived(model.webgl === 'ready' && model.terrain === 'terrain');
    let hintSeen = false;
    let showHint = $state(false);
    $effect(() => {
        const deadlines = [retryAt, model.terrainRetryAt].filter(value => value > now);
        if (!deadlines.length) return;
        const timer = setTimeout(() => { now = Date.now(); }, Math.max(0, Math.min(...deadlines) - Date.now() + 1));
        return () => clearTimeout(timer);
    });
    $effect(() => {
        if (!terrainVisible || hintSeen) return;
        hintSeen = true; showHint = true;
        const dismiss = () => { showHint = false; };
        const timer = setTimeout(dismiss, 8000);
        host.addEventListener('pointerdown', dismiss, { once: true });
        host.addEventListener('wheel', dismiss, { once: true, passive: true });
        host.addEventListener('keydown', dismiss, { once: true });
        return () => {
            clearTimeout(timer); dismiss();
            host.removeEventListener('pointerdown', dismiss); host.removeEventListener('wheel', dismiss); host.removeEventListener('keydown', dismiss);
        };
    });
    onMount(() => { onHost(host); });
</script>

<div id="bpb-map-viewport" class="map-viewport" {@attach focus.register('viewport')} data-terrain={model.terrain} data-basemap={model.basemap?.active?.id}>
    <div class="map-canvas" bind:this={host} inert={model.webgl !== 'ready'}></div>
    {#if model.webgl === 'idle' || model.webgl === 'starting'}
        <div class="map-start">
            <div class="map-start-card">
                <h2>{model.opening ? 'Opening near you' : chosenName ? 'Start at ' + chosenName : model.startSource === 'custom' ? 'Custom starting point' : model.startName}</h2>
                {#if model.startSource === 'custom'}<p>{coordinateLabel(model.start.lat, model.start.lon)}</p>{/if}
                <p>
                    <span class="map-start-source">
                        {#each PEAK_BASEMAPS as base (base.id)}
                            <span aria-hidden="true">Map from {base.provider}.</span>
                        {/each}
                        <span role="status">{model.settingsPending ? 'Checking map settings…' : 'Map from ' + initialBase.provider + '.'}</span>
                    </span>
                    When zoomed in, Peakbagger receives the visible area to find more peaks using your existing browser session.
                </p>
                <button type="button" class="panel-button primary" {@attach focus.register('loadMap')} aria-disabled={loadBlocked}
                    aria-busy={loadBlocked} onclick={onLoad}>Load map</button>
                <!-- Below Load map, so nothing that changes here can move it. The area
                     keeps its height when the button goes; its one status region
                     persists, so screen readers announce every change. -->
                {#if model.location !== 'unsupported'}
                    <div class="map-start-location">
                        {#if !model.authorized && !model.opening && model.location !== 'located' && model.location !== 'denied'}
                            <button type="button" class="panel-button" {@attach focus.register('useLocation')}
                                aria-disabled={model.location === 'locating'} onclick={onUseLocation}>Use my location</button>
                        {/if}
                        <p class="map-start-status" role="status">{loadingGraphics ? 'Starting map graphics…' : locationMessage[model.location]}</p>
                    </div>
                {/if}
            </div>
        </div>
    {:else if graphicsError}
        <div class="map-start">
            <div class="map-start-card">
                <h2>Map unavailable</h2>
                <div class="map-graphics-status">
                    {#if loadingGraphics}<p aria-hidden="true" class="map-graphics-measure">{graphicsError}</p>{/if}
                    <p role="status">{loadingGraphics ? 'Starting map graphics…' : graphicsError}</p>
                </div>
                <button class="panel-button map-graphics-retry" type="button" {@attach focus.register('graphicsRetry')} aria-disabled={loadingGraphics} onclick={onRetryGraphics}>Retry map</button>
            </div>
        </div>
    {/if}

    <MapControls state={model} {actions} {tools} {terrainBlocked} />
    {#if model.webgl === 'ready'}
        <div class="map-feedback">
            <!-- Always present, so screen readers announce each locate result; empty, it takes no space. -->
            <p class="map-notice map-locate-status" role="status">{model.locateNotice ? locateMessage[model.location] : ''}</p>
            {#if model.terrain === 'loading' || model.terrain === 'unavailable'}
                <p class="map-notice" role="status">{model.terrain === 'loading' ? 'Loading 3D terrain…' : terrainBlocked ? 'Terrain service is busy. Try again later.' : '3D terrain unavailable.'}</p>
            {/if}
            {#if model.inspecting}
                <p class="map-notice inspect-instruction" role="status">Select a point on the map or press Enter.</p>
            {/if}
            {#if showHint && !model.inspecting}<p class="map-notice map-gesture-hint">Drag to pan · scroll to zoom · right-drag to tilt</p>{/if}
            {#if model.basemap?.kind !== 'ready'}
                <div class="map-notice" class:map-base-recovery={model.basemap?.kind === 'unavailable' || model.recovering}>
                    <p role="status">{model.basemap?.kind === 'unavailable' ? retryBlocked ? 'Map service is busy.'
                        : model.basemap.selected.name + ' unavailable.' : 'Loading base map…'}</p>
                    {#if model.basemap?.kind === 'unavailable' || model.recovering}
                        <button class="map-button map-basemap-retry" type="button" {@attach focus.register('basemapRetry')} aria-disabled={retryBlocked || model.basemap?.kind === 'loading'} onclick={onRetry}>Retry map</button>
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
</div>
