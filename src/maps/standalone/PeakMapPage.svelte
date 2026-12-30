<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, tick, untrack } from 'svelte';
    import { units } from '../../ui/units.ts';
    import { describeOffset, summitOffset } from '../coordinate-parse.ts';
    import MapViewport from './MapViewport.svelte';
    import TerrainConsent from './TerrainConsent.svelte';
    import PeakList from './PeakList.svelte';
    import PointReadout from './PointReadout.svelte';
    import PeakDetails from './PeakDetails.svelte';
    import PlaceDetails from './PlaceDetails.svelte';
    import PlaceSearch from './PlaceSearch.svelte';
    import LivePeakStatus from './LivePeakStatus.svelte';
    import PeakPlanning from './PeakPlanning.svelte';
    import WeatherCard from './WeatherCard.svelte';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import { MAX_VIEW_PEAKS, type MapPeak } from './peak-catalog.ts';
    import { NARROW_LAYOUT, type MapControlActions, type PeakMapState } from './peak-map-state.ts';
    import type { PlaceHit } from './place-search-model.ts';
    import type { PlaceSearchController } from './place-search.ts';
    import { provideFocusTargets, type FocusTargets } from './peak-map-focus.ts';
    import { settingsSchema as Schema } from '../../settings/settings-schema.ts';
    import { createExperimentalLabel, mountExperimentalInfo } from '../../ui/experimental-mark.ts';
    import { createSplitter } from '../../ui/splitter.ts';

    interface Props {
        readonly model: PeakMapState;
        readonly cards: PeakMapCards;
        readonly search: PlaceSearchController;
        readonly focus: FocusTargets;
        readonly onForecastHere: () => void;
        readonly onPlaceForecast: (event: MouseEvent) => void;
        readonly onCloseForecast: () => void;
        readonly onHost: (host: HTMLElement) => void;
        readonly controls: MapControlActions;
        readonly onLoad: (event: MouseEvent) => void;
        readonly onUseLocation: (event: MouseEvent) => void;
        readonly onRetryMap: (event: MouseEvent) => void;
        readonly onRetryGraphics: (event: MouseEvent) => void;
        readonly onRetryPeaks: () => void;
        readonly onRetryLive: (event: MouseEvent) => void;
        readonly onZoomToPeaks: () => void;
        readonly onSearchHit: (hit: PlaceHit) => void;
        readonly onSearchScope: (useArea: boolean) => void;
        readonly onInspectPlace: (event: MouseEvent) => void;
        readonly onNearbySummit: (peak: MapPeak) => void;
        readonly onClear: () => void;
        readonly onInspectMode: () => void;
        readonly onClosePoint: () => void;
        readonly onStats: (keyboard: boolean) => void;
        readonly onStatsEscape: (event: KeyboardEvent) => boolean;
        readonly onPanelsMoved: () => void;
        readonly onSelectPeak: (id: number) => void;
        readonly onBack: () => void;
        readonly onToggleRail: () => void;
        readonly onPanelWidth: (width: number | null) => Promise<unknown>;
        readonly onRevealSnow: () => void;
    }
    const { model, cards, search, focus: targets, onForecastHere, onPlaceForecast, onCloseForecast, onHost, controls, onLoad, onUseLocation, onRetryMap, onRetryGraphics,
        onRetryPeaks, onRetryLive, onZoomToPeaks, onSearchHit, onSearchScope, onInspectPlace, onNearbySummit, onClear, onInspectMode,
        onClosePoint, onStats, onStatsEscape, onPanelsMoved, onSelectPeak, onBack, onToggleRail, onPanelWidth, onRevealSnow }: Props = $props();

    // The controller creates the registry once; components read it from context.
    provideFocusTargets(untrack(() => targets));
    let narrow = $state(false);
    let showList = $state(false);
    let searchOpen = $state(false);
    let searchMapHeight = $state<number>();
    let rail = $state<HTMLElement>();
    let pointPanel = $state<HTMLElement>();
    let workspace = $state<HTMLElement>();
    let mobileList = $state<HTMLButtonElement>();
    let searchTrigger: HTMLButtonElement;
    let detailsScroll = 0;
    let listScroll = 0;
    const selectedId = $derived(model.selected?.id);
    const placeKey = $derived(model.place?.key);
    $effect.pre(() => {
        if (selectedId && rail?.querySelector('#peak-browser')) listScroll = rail.scrollTop;
    });
    $effect(() => {
        if (selectedId || placeKey) void tick().then(() => {
            if (!rail || searchOpen || !selectedId && !placeKey) return;
            rail.scrollTop = 0;
            if (narrow) rail.scrollIntoView({ block: 'nearest' });
            rail.querySelector<HTMLElement>(selectedId ? '.summit-name' : '#named-place-heading')?.focus({ preventScroll: true });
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
            targets.focus('locationWeather');
        });
    });
    function returnFromForecast() {
        const scroll = detailsScroll;
        onCloseForecast();
        void tick().then(() => { if (rail) rail.scrollTop = scroll; });
    }

    function markPage(node: HTMLElement) {
        node.append(createExperimentalLabel(node.ownerDocument, 'peakMap'));
        const showInfo = mountExperimentalInfo(node, ['peakMap']);
        $effect(() => showInfo(!!model.settings?.developmentInstall));
        return () => node.replaceChildren();
    }

    const system = $derived(units.resolveUnits(model.settings, null, 'elevation'));
    const ready = $derived(model.webgl === 'ready');
    const graphicsUnavailable = $derived(model.authorized && !ready && model.webgl !== 'starting');
    // Revealing the rail narrows the start card's column. Keep it in place
    // until the first graphics attempt resolves or the user opens a place.
    const railAvailable = $derived(!!model.place || model.authorized && model.webgl !== 'starting');
    const listHeading = $derived(graphicsUnavailable ? 'Peaks near this location' : 'Peaks in view');
    const pinSummary = $derived(ready && model.pin ? model.selected
        ? describeOffset(summitOffset({ lat: model.selected.latitude, lon: model.selected.longitude }, model.pin), units.resolveUnits(model.settings, null, 'distance'))
        : 'Pin placed on the map' : null);
    const temporarilyCovered = $derived(narrow && (searchOpen || model.inspection !== null || model.choices.length > 0));
    const count = $derived(model.total > MAX_VIEW_PEAKS ? `Showing ${MAX_VIEW_PEAKS} mapped peaks. Zoom in for more.`
        : model.total === 1 ? '1 mapped peak' : `${model.total} mapped peaks`);
    const status = $derived(model.status === 'regional' ? 'Zoom in to see mapped peaks.'
        : model.status === 'loading' ? 'Loading peak catalog…' : model.status === 'moving' ? 'Updating peaks in view…'
        : model.status === 'unavailable' ? 'Peak catalog unavailable.' : model.total ? count : graphicsUnavailable ? 'No mapped peaks near this location.' : 'No mapped peaks in this view.');

    // The side panel's width. The stored choice follows this device; CSS keeps
    // at least MAP_MIN px of map however the window changes afterwards.
    const PANEL_MIN = Schema.BOUNDS.peakMapPanelWidth.min, MAP_MIN = 320;
    // A choice shows at once and gives way to settings once its own write lands.
    let draft = $state<number | null>();
    let resizing = $state(false);
    let saveTimer: number | undefined;
    const storedWidth = $derived(model.settings?.peakMapPanelWidth ?? null);
    const panelWidth = $derived(draft !== undefined ? draft : storedWidth);
    const panelShown = $derived(!narrow && railAvailable && !model.mapOnly && !temporarilyCovered);
    function savePanel() {
        clearTimeout(saveTimer); saveTimer = undefined;
        const sent = draft;
        if (sent === undefined) return;
        void onPanelWidth(sent).then(() => { if (draft === sent && saveTimer === undefined) draft = undefined; }, () => {});
    }
    function panelResize(handle: HTMLElement) {
        const space = workspace!, panel = rail!;
        const width = () => Math.round(panel.getBoundingClientRect().width);
        let before: number | null | undefined;
        const splitter = createSplitter({
            handle,
            value: width(),
            bounds: () => ({ min: PANEL_MIN, max: Math.max(PANEL_MIN, Math.min(Schema.BOUNDS.peakMapPanelWidth.max, space.clientWidth - MAP_MIN)) }),
            // The panel is on the right, so dragging right narrows it.
            perPixel: () => -1,
            apply(value) { draft = Math.round(value); },
            begin() { before = draft; },
            restore() { draft = before; },
            commit(value, source) {
                draft = value === null ? null : Math.round(value);
                clearTimeout(saveTimer); saveTimer = undefined;
                if (source === 'key') saveTimer = window.setTimeout(savePanel, 400); else savePanel();
            },
            reset() { draft = null; return untrack(() => width()); },
            step: 16, bigStep: 64,
            valueText: value => `${Math.round(value)} pixels wide`,
            menu: { label: 'Panel width', reset: 'Automatic width', actions: [
                { label: 'Wider map', delta: -64 }, { label: 'Wider peaks panel', delta: 64 },
            ] },
            resizingClass: 'map-resizing', resizingTarget: space,
        });
        // Follow layout: window resizes, the automatic width, another tab's choice.
        const observer = new ResizeObserver(() => splitter.set(width()));
        observer.observe(panel); observer.observe(space);
        const watch = new MutationObserver(() => { resizing = space.classList.contains('map-resizing'); });
        watch.observe(space, { attributes: true, attributeFilter: ['class'] });
        return () => {
            observer.disconnect(); watch.disconnect(); splitter.dispose(); resizing = false;
            if (document.activeElement === handle || document.activeElement === document.body) targets.focus('panelToggle');
        };
    }

    onMount(() => {
        const query = matchMedia(NARROW_LAYOUT);
        const update = () => {
            const focus = document.activeElement;
            narrow = query.matches;
            if (narrow && !showList && !model.selected && rail?.contains(focus)) {
                void tick().then(() => mobileList?.focus({ preventScroll: true }));
            }
        };
        update();
        query.addEventListener('change', update);
        const outsideSearch = (event: PointerEvent) => {
            if (searchOpen && !targets.contains('searchTrigger', event.target) && !targets.contains('searchPanel', event.target)) {
                closeSearch(false);
            }
        };
        const openOtherPanel = (event: Event) => {
            if ((event as CustomEvent).detail !== 'search') closeSearch(false);
        };
        const hideSearch = () => closeSearch(false);
        document.addEventListener('pointerdown', outsideSearch, true);
        document.addEventListener('bpb-map-panel-open', openOtherPanel);
        window.addEventListener('pagehide', hideSearch);
        return () => {
            if (saveTimer !== undefined) savePanel();
            query.removeEventListener('change', update);
            document.removeEventListener('pointerdown', outsideSearch, true);
            document.removeEventListener('bpb-map-panel-open', openOtherPanel);
            window.removeEventListener('pagehide', hideSearch);
        };
    });

    // Zoom to peaks and Retry peaks leave once the status changes. Keep a
    // keyboard user's focus on the list heading instead of the document body.
    function holdListFocus(node: HTMLElement) {
        let focused = false;
        const focus = () => { focused = true; };
        // Removal blurs without a related target, but so does a click on a
        // non-focusable area; only the latter leaves the button connected.
        const blur = (event: FocusEvent) => {
            if (event.relatedTarget) focused = false;
            else queueMicrotask(() => { if (node.isConnected) focused = false; });
        };
        node.addEventListener('focus', focus);
        node.addEventListener('blur', blur);
        return () => {
            node.removeEventListener('focus', focus);
            node.removeEventListener('blur', blur);
            if (!focused && document.activeElement !== node) return;
            void tick().then(() => {
                if (document.activeElement && document.activeElement !== document.body) return;
                const heading = rail?.querySelector<HTMLElement>('#peak-browser:not([hidden]) #peaks-in-view-heading');
                (heading ?? mobileList)?.focus({ preventScroll: true });
            });
        };
    }

    function openSearch() {
        if (searchOpen) return;
        // Search this area uses the canvas bounds, even under the full sheet.
        searchMapHeight = targets.get('viewport')?.getBoundingClientRect().height;
        searchOpen = true;
        search.open();
        document.dispatchEvent(new CustomEvent('bpb-map-panel-open', { detail: 'search' }));
    }

    function closeSearch(restore: boolean) {
        if (!searchOpen) return;
        searchOpen = false; search.close();
        // In a very short window the trigger is hidden until the sheet closes.
        if (restore) void tick().then(() => {
            const active = document.activeElement;
            if (!searchOpen && (!active || active === document.body || targets.contains('searchPanel', active))) {
                searchTrigger.focus({ preventScroll: true });
            }
        });
    }

    function selectSearchHit(hit: PlaceHit) {
        closeSearch(hit.kind === 'coordinate');
        onSearchHit(hit);
        if (hit.kind !== 'coordinate') void tick().then(() => {
            // In short windows the map and details share a scrolling workspace.
            if (narrow) rail?.scrollIntoView({ block: 'nearest' });
            rail?.querySelector<HTMLElement>('.summit-name, #named-place-heading')?.focus({ preventScroll: true });
        });
    }

    const inspectorId = $derived(model.inspection?.id ?? (model.choices.length ? -1 : 0));
    const pointX = $derived(model.pointAnchor?.x ?? 24);
    const pointY = $derived(model.pointAnchor?.y ?? 120);
    $effect(() => {
        if (inspectorId) void tick().then(() => {
            if (narrow) pointPanel?.scrollIntoView({ block: 'nearest' });
            pointPanel?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
        });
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
            onPanelsMoved();
        };
        place();
        const observer = new ResizeObserver(place);
        observer.observe(viewport); observer.observe(panel);
        for (const control of viewport.parentElement!.querySelectorAll('.map-top-controls, .map-navigation, .map-attribution')) observer.observe(control);
        return () => observer.disconnect();
    });
    // Stats keeps clear of whatever just opened, and returns when it closes.
    $effect(() => {
        void [searchOpen, narrow, model.inspection, model.choices, model.basemap, model.terrain, model.locateNotice];
        onPanelsMoved();
    });
</script>

<svelte:window onkeydown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || model.terrainConsent || event.target instanceof HTMLSelectElement) return;
    if (searchOpen) { event.preventDefault(); closeSearch(true); return; }
    if (model.inspection || model.inspecting || model.choices.length) {
        event.preventDefault();
        onClosePoint();
    } else if ((event.target === document.body || targets.contains('viewport', event.target)) && onStatsEscape(event)) {
        // Stats is nearer than 3D, so this press stops there.
    } else if (model.terrain === 'loading' || model.terrain === 'terrain') {
        event.preventDefault();
        controls.exitTerrain();
    }
}} />

<header class="map-header">
    <div class="map-brand">
        <h1>Peak map</h1><span class="map-experimental" {@attach markPage}></span><p>Better Peakbagger</p>
    </div>
    {#if ready}
        <button type="button" class="map-button icon-button map-rail-toggle" aria-controls="map-peak-rail" aria-expanded={!model.mapOnly}
            aria-label={model.mapOnly ? 'Show peaks and planning' : 'Hide peaks and planning'} title={model.mapOnly ? 'Show peaks and planning' : 'Hide peaks and planning'} onclick={onToggleRail}
            {@attach targets.register('panelToggle')}>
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

<main bind:this={workspace} class="map-workspace" class:map-cold={!railAvailable}
    class:map-only={model.mapOnly && !temporarilyCovered} class:map-search-open={searchOpen} class:map-resizing={resizing}
    style:--search-map-height={searchOpen && searchMapHeight ? `${searchMapHeight}px` : null}
    style:--panel-width={panelWidth === null ? null : `clamp(${PANEL_MIN}px, ${panelWidth}px, calc(100% - ${MAP_MIN}px))`}>
    <MapViewport state={model} actions={controls} {onHost} {onLoad} {onUseLocation} onRetry={onRetryMap} {onRetryGraphics}>
        {#snippet tools()}
            <button type="button" class="map-button icon-button map-search-trigger" data-bpb-search-trigger
                aria-label="Search places or coordinates" aria-expanded={searchOpen} aria-controls="place-search-panel"
                title="Search places or coordinates" bind:this={searchTrigger} {@attach targets.register('searchTrigger')} onclick={() => searchOpen ? closeSearch(true) : openSearch()}>
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
                    <circle cx="8.5" cy="8.5" r="5.25"/><path d="m12.5 12.5 4.5 4.5" stroke-linecap="round"/>
                </svg>
            </button>
            <button type="button" class="map-button icon-button inspect-mode" aria-label="Inspect point" {@attach targets.register('inspectMode')}
                title="Inspect point" hidden={!ready} aria-pressed={model.inspecting} onclick={onInspectMode}>
                <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6">
                    <circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>
                </svg>
            </button>
        {/snippet}
    </MapViewport>
    <PlaceSearch {search} open={searchOpen} areaAvailable={ready} {pinSummary} onClose={() => closeSearch(true)}
        onSelect={selectSearchHit} onScope={onSearchScope} onClearPin={onClear} />
    {#if railAvailable}
        <aside id="map-peak-rail" class="peak-rail" aria-label="Peaks and planning" bind:this={rail} hidden={temporarilyCovered || model.mapOnly}>
            <div hidden={forecastOpen}>
            {#if model.selected}
                <PeakDetails peak={model.selected} {system} backLabel={model.place ? 'Back to results' : listHeading} onBack={() => {
                    if (model.place) { openSearch(); return; }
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
                            <PeakPlanning peak={model.selected} preferences={model.settings} {cards} {onRevealSnow} bearing={model.bearing}
                                active={!model.mapOnly && !temporarilyCovered && !forecastOpen} showingPoint={forecastOpen} />
                        {/key}
                    {/if}
                </PeakDetails>
            {:else if model.place}
                <PlaceDetails place={model.place} {system} {ready} checkingSummit={model.livePending} nearby={model.nearbyPeak}
                    onBack={openSearch} onInspect={onInspectPlace} onSummit={onNearbySummit}
                    forecast={model.settings?.showWeather ? onPlaceForecast : undefined} forecastBlocked={model.weatherLimited} />
            {:else}
                <button type="button" class="map-button rail-disclosure" aria-expanded={showList} aria-controls="peak-browser"
                    bind:this={mobileList} onclick={() => { showList = !showList; }}>{listHeading}</button>
                {#if narrow && !showList}
                    {@render liveStatus()}
                    <div class="rail-compact">
                        <p role="status">{status}</p>
                        {#if model.status === 'regional'}
                            <button type="button" class="map-button" onclick={onZoomToPeaks} {@attach holdListFocus}>Zoom to peaks</button>
                        {:else if model.status === 'unavailable'}
                            <button type="button" class="map-button" onclick={onRetryPeaks} {@attach holdListFocus}>Retry peaks</button>
                        {/if}
                    </div>
                {/if}
                <div id="peak-browser" hidden={narrow && !showList}>
                    <h2 id="peaks-in-view-heading" tabindex="-1">{listHeading}</h2>
                    {#if !narrow || showList}{@render liveStatus()}{/if}
                    <p class="peak-result-status" role="status">{status}</p>
                    {#if model.status === 'regional'}
                        <button type="button" class="panel-button primary" onclick={onZoomToPeaks} {@attach holdListFocus}>Zoom to peaks</button>
                    {:else if model.status === 'unavailable'}
                        <button type="button" class="map-button" onclick={onRetryPeaks} {@attach holdListFocus}>Retry peaks</button>
                    {:else if model.peaks.length}
                        <PeakList peaks={model.peaks} label={listHeading} inactive={model.status !== 'ready'} onSelect={onSelectPeak} />
                    {/if}
                </div>
            {/if}
            </div>
            {#if model.weatherPoint && model.settings?.showWeather}
                <button type="button" class="back-button" onclick={returnFromForecast}><span aria-hidden="true">‹</span>
                    {model.selected ? 'Back to summit' : model.place ? 'Back to place' : listHeading}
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
    {#if panelShown}
        <button type="button" class="map-splitter" aria-controls="map-peak-rail" aria-label="Resize peaks and planning"
            title="Drag to resize · click for options" {@attach targets.register('panelResize')} {@attach panelResize}></button>
    {/if}
    {#if model.inspection || model.choices.length}
        <div class="point-panel" {@attach targets.register('pointPanel')} role="dialog" aria-label={model.inspection ? 'Map location' : 'Peaks at this point'}
            bind:this={pointPanel} hidden={searchOpen && narrow} inert={searchOpen}>
            {#if model.inspection}
                <PointReadout inspection={model.inspection} {system} onClose={onClosePoint} zoomLabel={model.zoomLabel} statsOpen={model.statsOpen} {onStats}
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
