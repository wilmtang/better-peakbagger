<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { units } from '../../ui/units.ts';
    import CoordinateSearch from '../CoordinateSearch.svelte';
    import { describeOffset, summitOffset } from '../coordinate-parse.ts';
    import MapViewport from './MapViewport.svelte';
    import TerrainConsent from './TerrainConsent.svelte';
    import PeakList from './PeakList.svelte';
    import PointReadout from './PointReadout.svelte';
    import PeakDetails from './PeakDetails.svelte';
    import LivePeakStatus from './LivePeakStatus.svelte';
    import PeakPlanning from './PeakPlanning.svelte';
    import WeatherCard from './WeatherCard.svelte';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import { MAX_VIEW_PEAKS } from './peak-catalog.ts';
    import type { MapControlActions, PeakMapState } from './peak-map-state.ts';
    import type { MapPoint } from './peak-map-renderer.ts';

    interface Props {
        readonly model: PeakMapState;
        readonly cards: PeakMapCards;
        readonly onForecastHere: () => void;
        readonly onCloseForecast: () => void;
        readonly onHost: (host: HTMLElement) => void;
        readonly controls: MapControlActions;
        readonly onLoad: (event: MouseEvent) => void;
        readonly onRetryMap: (event: MouseEvent) => void;
        readonly onRetryGraphics: (event: MouseEvent) => void;
        readonly onRetryPeaks: () => void;
        readonly onRetryLive: (event: MouseEvent) => void;
        readonly onZoomToPeaks: () => void;
        readonly onQuery: (query: string) => void;
        readonly onGo: (point: MapPoint) => void;
        readonly onClear: () => void;
        readonly onInspectMode: () => void;
        readonly onClosePoint: () => void;
        readonly onSelectPeak: (id: number) => void;
        readonly onBack: () => void;
        readonly onToggleRail: () => void;
        readonly onRevealSnow: () => void;
    }
    const { model, cards, onForecastHere, onCloseForecast, onHost, controls, onLoad, onRetryMap, onRetryGraphics, onRetryPeaks, onRetryLive, onZoomToPeaks,
        onQuery, onGo, onClear, onInspectMode, onClosePoint, onSelectPeak, onBack, onToggleRail, onRevealSnow }: Props = $props();

    let narrow = $state(false);
    let showList = $state(false);
    let rail = $state<HTMLElement>();
    let pointPanel = $state<HTMLElement>();
    let workspace = $state<HTMLElement>();
    let mobileList = $state<HTMLButtonElement>();
    let detailsScroll = 0;
    let listScroll = 0;
    const selectedId = $derived(model.selected?.id);
    $effect.pre(() => {
        if (selectedId && rail?.querySelector('#peak-browser')) listScroll = rail.scrollTop;
    });
    $effect(() => {
        if (selectedId) void tick().then(() => {
            if (!rail || !selectedId) return;
            rail.scrollTop = 0;
            rail.querySelector<HTMLElement>('.summit-name')?.focus({ preventScroll: true });
        });
    });
    const forecastKey = $derived(model.weatherPoint ? `${model.weatherPoint.latitude}/${model.weatherPoint.longitude}` : null);
    const forecastOpen = $derived(forecastKey !== null);
    $effect.pre(() => {
        if (forecastOpen && rail) detailsScroll = rail.scrollTop;
    });
    $effect(() => {
        if (forecastKey) void tick().then(() => {
            if (!forecastOpen || !rail) return;
            rail.scrollTop = 0;
            rail.querySelector<HTMLElement>('.location-weather-heading')?.focus({ preventScroll: true });
        });
    });
    function returnFromForecast() {
        const scroll = detailsScroll;
        onCloseForecast();
        void tick().then(() => { if (rail) rail.scrollTop = scroll; });
    }

    const system = $derived(units.resolveUnits(model.settings, null, 'elevation'));
    const ready = $derived(model.webgl === 'ready');
    const graphicsUnavailable = $derived(model.authorized && !ready && model.webgl !== 'starting');
    const listHeading = $derived(graphicsUnavailable ? 'Peaks near this location' : 'Peaks in view');
    const pinSummary = $derived(ready && model.pin ? model.selected
        ? describeOffset(summitOffset({ lat: model.selected.latitude, lon: model.selected.longitude }, model.pin), units.resolveUnits(model.settings, null, 'distance'))
        : 'Pin placed on the map' : null);
    const temporarilyCovered = $derived(narrow && (model.inspection !== null || model.choices.length > 0));
    const count = $derived(model.total > MAX_VIEW_PEAKS ? `Showing ${MAX_VIEW_PEAKS} mapped peaks. Zoom in for more.`
        : model.total === 1 ? '1 mapped peak' : `${model.total} mapped peaks`);
    const status = $derived(model.status === 'regional' ? 'Zoom in to see mapped peaks.'
        : model.status === 'loading' ? 'Loading peak catalog…' : model.status === 'moving' ? 'Updating peaks in view…'
        : model.status === 'unavailable' ? 'Peak catalog unavailable.' : model.total ? count : graphicsUnavailable ? 'No mapped peaks near this location.' : 'No mapped peaks in this view.');

    onMount(() => {
        const query = matchMedia('(width < 760px)');
        const update = () => {
            const focus = document.activeElement;
            narrow = query.matches;
            if (narrow && !showList && !model.selected && rail?.contains(focus)) {
                void tick().then(() => mobileList?.focus({ preventScroll: true }));
            }
        };
        update();
        query.addEventListener('change', update);
        return () => query.removeEventListener('change', update);
    });

    const inspectorId = $derived(model.inspection?.id ?? (model.choices.length ? -1 : 0));
    const pointX = $derived(model.pointAnchor?.x ?? 24);
    const pointY = $derived(model.pointAnchor?.y ?? 120);
    $effect(() => {
        if (inspectorId) void tick().then(() => pointPanel?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true }));
    });
    $effect(() => {
        const x = pointX, y = pointY;
        if (!inspectorId || !pointPanel) return;
        if (narrow) { pointPanel.style.maxHeight = ''; return; }
        const panel = pointPanel;
        const viewport = workspace?.querySelector('.map-canvas');
        if (!viewport) return;
        const place = () => {
            const rect = viewport.getBoundingClientRect();
            const chrome = viewport.parentElement!;
            const top = Math.max(8, (chrome.querySelector('.map-top-controls')?.getBoundingClientRect().bottom ?? rect.top) - rect.top + 8);
            const bottom = Math.min(rect.height, (chrome.querySelector('.map-attribution')?.getBoundingClientRect().top ?? rect.bottom) - rect.top) - 8;
            const navigation = chrome.querySelector('.map-navigation')?.getBoundingClientRect();
            const right = Math.min(rect.width, (navigation?.left ?? rect.right) - rect.left - (model.terrain === 'terrain' ? 48 : 0)) - 8;
            panel.style.maxHeight = `${Math.max(0, bottom - top)}px`;
            panel.style.left = `${Math.max(8, Math.min(x - rect.left + 10, right - panel.offsetWidth))}px`;
            panel.style.top = `${Math.max(top, Math.min(y - rect.top + 10, bottom - panel.offsetHeight))}px`;
        };
        place();
        const observer = new ResizeObserver(place);
        observer.observe(viewport); observer.observe(panel);
        for (const control of viewport.parentElement!.querySelectorAll('.map-top-controls, .map-navigation, .map-attribution')) observer.observe(control);
        return () => observer.disconnect();
    });
</script>

<svelte:window onkeydown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || model.terrainConsent || event.target instanceof HTMLSelectElement) return;
    if (model.inspection || model.inspecting || model.choices.length) {
        event.preventDefault();
        onClosePoint();
    } else if (model.terrain === 'loading' || model.terrain === 'terrain') {
        event.preventDefault();
        controls.exitTerrain();
    }
}} />

<header class="map-header">
    <div class="map-brand">
        <img src="../icons/icon-48.png" alt="" width="36" height="36">
        <div><h1>Peak map</h1><p>Better Peakbagger</p></div>
    </div>
    {#if ready}
        <button type="button" class="map-button icon-button map-rail-toggle" aria-controls="map-peak-rail" aria-expanded={!model.mapOnly}
            aria-label={model.mapOnly ? 'Show peaks and planning' : 'Hide peaks and planning'} title={model.mapOnly ? 'Show peaks and planning' : 'Hide peaks and planning'} onclick={onToggleRail}>
            <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
                <rect x="3" y="5" width="18" height="14" rx="2"/><path d="M14 5v14M17 9h1M17 12h1"/>
            </svg>
        </button>
    {/if}
</header>

{#snippet liveStatus()}
    {#if model.liveVisible}
        <LivePeakStatus status={model.liveState} pending={model.livePending} limited={model.liveLimited} onRetry={onRetryLive} />
    {/if}
{/snippet}

<main bind:this={workspace} class="map-workspace" class:map-cold={!model.authorized} class:map-only={model.mapOnly && !temporarilyCovered}>
    <MapViewport state={model} actions={controls} {onHost} {onLoad} onRetry={onRetryMap} {onRetryGraphics}>
        {#snippet tools()}
            <CoordinateSearch query={model.query} pinned={ready && !!model.pin}
                summary={pinSummary} notice={model.searchNotice} placeholder="46.8517, −121.7603"
                mapReady={model.webgl !== 'starting'} closeOnSubmit={ready} {onQuery} onSubmit={onGo} {onClear} />
            <button type="button" class="map-button icon-button inspect-mode" aria-label="Inspect point"
                title="Inspect point" hidden={!ready} aria-pressed={model.inspecting} onclick={onInspectMode}>
                <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
                    <circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>
                </svg>
            </button>
        {/snippet}
    </MapViewport>
    {#if model.authorized}
        <aside id="map-peak-rail" class="peak-rail" aria-label="Peaks and planning" bind:this={rail} hidden={temporarilyCovered || model.mapOnly}>
            <div hidden={forecastOpen}>
            {#if model.selected}
                <PeakDetails peak={model.selected} {system} backLabel={listHeading} onBack={() => {
                    const previous = model.selected?.id;
                    showList = true; onBack();
                    void tick().then(() => {
                        if (!rail) return;
                        rail.scrollTop = listScroll;
                        (rail.querySelector<HTMLElement>(`[data-peak-id="${previous}"]`)
                            ?? rail.querySelector<HTMLElement>('#peaks-in-view-heading'))?.focus({ preventScroll: true });
                    });
                }}>
                    {#if model.settings}
                        {#key model.selected.id}
                            <PeakPlanning peak={model.selected} preferences={model.settings} {cards} {onRevealSnow}
                                active={!model.mapOnly && !temporarilyCovered && !forecastOpen} showingPoint={forecastOpen} />
                        {/key}
                    {/if}
                </PeakDetails>
            {:else}
                <button type="button" class="map-button rail-disclosure" aria-expanded={showList} aria-controls="peak-browser"
                    bind:this={mobileList} onclick={() => { showList = !showList; }}>{listHeading}</button>
                {#if narrow && !showList}
                    {@render liveStatus()}
                    <div class="rail-compact">
                        <p role="status">{status}</p>
                        {#if model.status === 'regional'}
                            <button type="button" class="map-button" onclick={onZoomToPeaks}>Zoom to peaks</button>
                        {:else if model.status === 'unavailable'}
                            <button type="button" class="map-button" onclick={onRetryPeaks}>Retry peaks</button>
                        {/if}
                    </div>
                {/if}
                <div id="peak-browser" hidden={narrow && !showList}>
                    <h2 id="peaks-in-view-heading" tabindex="-1">{listHeading}</h2>
                    {#if !narrow || showList}{@render liveStatus()}{/if}
                    <p class="peak-result-status" role="status">{status}</p>
                    {#if model.status === 'regional'}
                        <button type="button" class="panel-button primary" onclick={onZoomToPeaks}>Zoom to peaks</button>
                    {:else if model.status === 'unavailable'}
                        <button type="button" class="map-button" onclick={onRetryPeaks}>Retry peaks</button>
                    {:else if model.peaks.length}
                        <PeakList peaks={model.peaks} label={listHeading} inactive={model.status !== 'ready'} onSelect={onSelectPeak} />
                    {/if}
                </div>
            {/if}
            </div>
            {#if model.weatherPoint && model.settings?.showWeather}
                <button type="button" class="back-button" onclick={returnFromForecast}><span aria-hidden="true">‹</span>
                    {model.selected ? 'Back to summit' : listHeading}
                </button>
                {#key forecastKey}
                <WeatherCard {cards} location={{ kind: 'point', subject: { name: 'Selected location', latitude: model.weatherPoint.latitude,
                    longitude: model.weatherPoint.longitude, elevation: null } }} active={!model.mapOnly && !temporarilyCovered} />
                {/key}
            {/if}
            {#if model.catalogDate}
                <p class="catalog-source"><a href="https://www.wikidata.org/wiki/Property:P3109" target="_blank" rel="noopener noreferrer">Wikidata peaks linked to Peakbagger</a><br>Coverage varies · {model.catalogDate}</p>
            {/if}
        </aside>
    {/if}
    {#if model.inspection || model.choices.length}
        <div class="point-panel" role="dialog" aria-label={model.inspection ? 'Map location' : 'Peaks at this point'}
            bind:this={pointPanel}>
            {#if model.inspection}
                <PointReadout inspection={model.inspection} {system} onClose={onClosePoint}
                    forecast={model.settings?.showWeather ? onForecastHere : undefined} forecastBlocked={model.weatherLimited} />
            {:else}
                <header class="point-heading"><h2 tabindex="-1">Peaks at this point</h2>
                    <button type="button" class="map-button icon-button" aria-label="Close peak chooser" onclick={onClosePoint}>×</button></header>
                <div class="point-body"><PeakList peaks={model.choices} label="Peaks at this point" onSelect={onSelectPeak} /></div>
            {/if}
        </div>
    {/if}
</main>

{#if model.terrainConsent}
    <TerrainConsent pending={model.terrainSaving} failed={model.terrainError} onEnable={controls.consentTerrain} onDismiss={controls.dismissTerrainConsent} />
{/if}
