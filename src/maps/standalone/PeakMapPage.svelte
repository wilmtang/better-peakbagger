<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { units } from '../../ui/units.ts';
    import CoordinateSearch from '../CoordinateSearch.svelte';
    import MapViewport from './MapViewport.svelte';
    import PeakList from './PeakList.svelte';
    import PointReadout from './PointReadout.svelte';
    import PeakDetails from './PeakDetails.svelte';
    import PeakPlanning from './PeakPlanning.svelte';
    import WeatherCard from './WeatherCard.svelte';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import { MAX_VIEW_PEAKS } from './peak-catalog.ts';
    import type { PeakMapState } from './peak-map-state.ts';
    import type { MapPoint } from './peak-map-renderer.ts';

    interface Props {
        readonly model: PeakMapState;
        readonly cards: PeakMapCards;
        readonly onForecastHere: () => void;
        readonly onCloseForecast: () => void;
        readonly onHost: (host: HTMLElement) => void;
        readonly onLoad: (event: MouseEvent) => void;
        readonly onRetryMap: (event: MouseEvent) => void;
        readonly onRetryPeaks: () => void;
        readonly onZoom: (delta: number) => void;
        readonly onZoomToPeaks: () => void;
        readonly onQuery: (query: string) => void;
        readonly onGo: (point: MapPoint) => void;
        readonly onClear: () => void;
        readonly onInspectMode: () => void;
        readonly onClosePoint: () => void;
        readonly onSelectPeak: (id: number) => void;
        readonly onBack: () => void;
    }
    const { model, cards, onForecastHere, onCloseForecast, onHost, onLoad, onRetryMap, onRetryPeaks, onZoom, onZoomToPeaks,
        onQuery, onGo, onClear, onInspectMode, onClosePoint, onSelectPeak, onBack }: Props = $props();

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
    const temporarilyCovered = $derived(narrow && (model.inspection !== null || model.choices.length > 0));
    const count = $derived(model.total > MAX_VIEW_PEAKS ? `Showing ${MAX_VIEW_PEAKS} mapped peaks. Zoom in for more.`
        : model.total === 1 ? '1 mapped peak' : `${model.total} mapped peaks`);
    const status = $derived(model.status === 'regional' ? 'Zoom in to see mapped peaks.'
        : model.status === 'loading' ? 'Loading peak catalog…' : model.status === 'moving' ? 'Updating peaks in view…'
        : model.status === 'unavailable' ? 'Peak catalog unavailable.' : model.total ? count : 'No mapped peaks in this view.');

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
            panel.style.maxHeight = `${Math.max(0, rect.height - 16)}px`;
            panel.style.left = `${Math.max(8, Math.min(x - rect.left + 10, rect.width - panel.offsetWidth - 8))}px`;
            panel.style.top = `${Math.max(8, Math.min(y - rect.top + 10, rect.height - panel.offsetHeight - 8))}px`;
        };
        place();
        const observer = new ResizeObserver(place);
        observer.observe(viewport); observer.observe(panel);
        return () => observer.disconnect();
    });
</script>

<svelte:window onkeydown={event => {
    if (event.key === 'Escape' && (model.inspection || model.inspecting || model.choices.length)) {
        event.preventDefault();
        onClosePoint();
    }
}} />

<header class="map-header">
    <div class="map-brand">
        <img src="../icons/icon-48.png" alt="" width="36" height="36">
        <div><h1>Peak map</h1><p>Better Peakbagger</p></div>
    </div>
    <div class="map-tools">
        <CoordinateSearch showLabel query={model.query} pinned={model.pin}
            summary={model.pin ? 'Pin placed on the map' : null} notice={model.searchNotice}
            placeholder="46.8517, −121.7603" mapReady {onQuery} onSubmit={onGo} {onClear} />
        <button type="button" class="map-button inspect-mode" aria-label="Inspect point"
            aria-disabled={!model.authorized || model.basemap?.kind === 'unsupported'} aria-pressed={model.inspecting} onclick={onInspectMode}>
            <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
                <circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>
            </svg>
            Inspect<span> point</span>
        </button>
    </div>
</header>

<main bind:this={workspace} class="map-workspace" class:map-cold={!model.authorized} class:map-inspecting={temporarilyCovered}>
    <MapViewport state={model} {onHost} {onLoad} onRetry={onRetryMap} {onZoom}>
        {#if model.inspecting}
            <p class="inspect-instruction" role="status">Select a point on the map or press Enter.</p>
        {/if}
    </MapViewport>
    {#if model.authorized}
        <aside class="peak-rail" aria-label="Peaks and planning" bind:this={rail} hidden={temporarilyCovered}>
            <div hidden={forecastOpen}>
            {#if model.selected}
                <PeakDetails peak={model.selected} {system} onBack={() => {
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
                            <PeakPlanning peak={model.selected} preferences={model.settings} {cards}
                                active={!temporarilyCovered && !forecastOpen} showingPoint={forecastOpen} />
                        {/key}
                    {/if}
                </PeakDetails>
            {:else}
                <button type="button" class="map-button rail-disclosure" aria-expanded={showList} aria-controls="peak-browser"
                    bind:this={mobileList} onclick={() => { showList = !showList; }}>Peaks in view</button>
                {#if narrow && !showList}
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
                    <h2 id="peaks-in-view-heading" tabindex="-1">Peaks in view</h2>
                    <p class="peak-result-status" role="status">{status}</p>
                    {#if model.status === 'regional'}
                        <button type="button" class="panel-button primary" onclick={onZoomToPeaks}>Zoom to peaks</button>
                    {:else if model.status === 'unavailable'}
                        <button type="button" class="map-button" onclick={onRetryPeaks}>Retry peaks</button>
                    {:else if model.peaks.length}
                        <PeakList peaks={model.peaks} label="Peaks in view" inactive={model.status !== 'ready'} onSelect={onSelectPeak} />
                    {/if}
                </div>
            {/if}
            </div>
            {#if model.weatherPoint && model.settings?.showWeather}
                <button type="button" class="back-button" onclick={returnFromForecast}><span aria-hidden="true">‹</span>
                    {model.selected ? 'Back to summit' : 'Peaks in view'}
                </button>
                {#key forecastKey}
                <WeatherCard {cards} location={{ kind: 'point', subject: { name: 'Selected location', latitude: model.weatherPoint.latitude,
                    longitude: model.weatherPoint.longitude, elevation: null } }} active={!temporarilyCovered} />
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
