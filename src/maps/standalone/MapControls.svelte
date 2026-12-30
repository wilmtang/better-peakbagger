<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import type { Snippet } from 'svelte';
    import { PEAK_BASEMAPS } from './peak-map-basemaps.ts';
    import { MAPTOOLKIT_BASEMAP } from '../vector-basemap.ts';
    import { basemapById } from '../catalog/basemaps.ts';
    import { OVERLAY_MIN_ZOOM, SLOPE_MIN_ZOOM, SLOPE_PROVIDERS } from '../map-overlay-providers.ts';
    import { CELL_SOURCE } from '../cell-coverage.ts';
    import { SENTINEL_MIN_ZOOM } from '../sentinel-core.ts';
    import { STRAVA_HEATMAP_PAGE } from '../strava-heatmap.ts';
    import { WILDFIRE_MIN_ZOOM } from '../wildfire-core.ts';
    import type { MapControlActions, PeakMapState } from './peak-map-state.ts';
    import MapOverlayControls from './MapOverlayControls.svelte';
    import CreditDetail from './CreditDetail.svelte';
    import { focusTargets } from './peak-map-focus.ts';

    interface Props { state: PeakMapState; actions: MapControlActions; tools?: Snippet; terrainBlocked: boolean; }
    const { state, actions, tools, terrainBlocked }: Props = $props();
    const focus = focusTargets();
    const ready = $derived(state.webgl === 'ready');
    const base = $derived(state.basemap?.active?.id);
    const slope = $derived(state.layers?.slopeSource ? SLOPE_PROVIDERS[state.layers.slopeSource] : null);
    const toolkit = $derived(base === MAPTOOLKIT_BASEMAP.code);
    // The active basemap's credits come from the shared catalog.
    const active = $derived(basemapById(base));
    const terrainName = $derived(state.terrain === 'terrain' ? 'Switch to 2D' : state.terrain === 'loading' ? 'Cancel loading 3D terrain' : state.terrain === 'unavailable' ? 'Retry 3D terrain' : 'Show 3D terrain');
    const credits = (node: HTMLElement) => {
        const container = node.closest<HTMLElement>('.map-viewport')!;
        const measure = () => container.style.setProperty('--map-credit-height', node.offsetHeight + 'px');
        const observer = new ResizeObserver(measure);
        observer.observe(node); measure();
        return () => { observer.disconnect(); container.style.removeProperty('--map-credit-height'); };
    };
    function shows(id: string, minimum: number) {
        const layer = state.layers?.state[id];
        return !!layer?.enabled && layer.opacity > 0 && state.layers!.zoom >= minimum && state.layers!.coverage[id] !== false;
    }
</script>

<div class="map-top-controls">
    <div class="map-tools">
        {@render tools?.()}
        <MapOverlayControls layers={state.layers} {actions} {ready} />
    </div>
    <select class="map-button map-basemap" aria-label="Base map" hidden={!ready} {@attach focus.register('basemap')}
        value={state.basemap?.selected.id ?? PEAK_BASEMAPS[0].id}
        onchange={event => actions.basemap(event.currentTarget.value, event)}>
        {#each PEAK_BASEMAPS as choice (choice.id)}
            <option value={choice.id}>{choice.name}</option>
        {/each}
    </select>
</div>

<div class="map-navigation" aria-label="Map navigation" role="group" hidden={!ready}>
    <button type="button" class="map-button icon-button map-terrain" aria-label={terrainName} {@attach focus.register('terrain')}
        aria-pressed={state.terrain === 'terrain'} aria-disabled={terrainBlocked} title={terrainName} onclick={actions.terrain}>
        {state.terrain === 'terrain' ? '2D' : '3D'}
    </button>
    <button type="button" class="map-button icon-button map-compass" aria-label="Reset north" title="Reset north" {@attach focus.register('compass')}
        hidden={state.terrain !== 'terrain'} onclick={actions.north}>
        <svg class="map-compass-needle" style:transform={'rotate(' + -state.bearing + 'deg)'} viewBox="0 0 24 24" width="23" height="23" aria-hidden="true">
            <path d="M12 2 17 13 12 11 7 13Z" fill="#dd4f4f"/><path d="M12 22 7 11 12 13 17 11Z" fill="currentColor"/>
        </svg>
    </button>
    {#if state.location !== 'unsupported'}
        <button type="button" class="map-button icon-button map-locate" aria-label="Go to my location" title="Go to my location"
            aria-disabled={state.location === 'locating' || state.location === 'denied'} onclick={actions.locate}>
            <!-- A navigation arrow: the crosshair belongs to Inspect point. -->
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
                <path d="M20 4 4 11l7 2 2 7Z"/>
            </svg>
        </button>
    {/if}
    <button type="button" class="map-button icon-button" aria-label="Zoom in" onclick={() => actions.zoom(1)}>+</button>
    <button type="button" class="map-button icon-button" aria-label="Zoom out" onclick={() => actions.zoom(-1)}>−</button>
</div>

<footer class="map-attribution" aria-label="Map sources" hidden={!ready} {@attach credits}>
    {#if toolkit}
        <a href="https://www.maptoolkit.com/copyright/" target="_blank" rel="noopener noreferrer"><img src="../images/maptoolkit-attribution.png" alt="© Maptoolkit" width="56" height="18"></a>
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
    {:else if active}
        {#each active.credits as credit (credit.text)}
            {#if credit.detail}<CreditDetail text={credit.text} />
            {:else if credit.href}<a href={credit.href} target="_blank" rel="noopener noreferrer">{credit.copyright ? '© ' : ''}{credit.text}</a>
            {:else}<span>{credit.copyright ? '© ' : ''}{credit.text}</span>{/if}
        {/each}
    {/if}
    {#if toolkit || state.terrain === 'terrain'}<a href="https://mapterhorn.com/attribution/" target="_blank" rel="noopener noreferrer">© Mapterhorn</a>{/if}
    {#if shows('snow', OVERLAY_MIN_ZOOM)}<a href="https://www.nohrsc.noaa.gov/nsa/" target="_blank" rel="noopener noreferrer">NOAA NOHRSC</a>{/if}
    {#if slope && shows('slope', SLOPE_MIN_ZOOM - 0.5)}<a href={slope.url} target="_blank" rel="noopener noreferrer">{slope.name}</a>{/if}
    {#if shows('avalanche', 0)}{#each state.layers?.statuses.avalanche.legendLinks ?? [] as link (link.href)}<a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>{/each}{/if}
    {#if shows('land', OVERLAY_MIN_ZOOM) && state.layers?.landTypes.length}
        {#if state.layers.statuses.land.guidanceKeys?.includes('blm')}<a href="https://www.usgs.gov/programs/gap-analysis-project/science/pad-us-data-overview" target="_blank" rel="noopener noreferrer">USGS PAD-US</a>{/if}
        {#if state.layers.statuses.land.guidanceKeys?.includes('bc')}<a href="https://www2.gov.bc.ca/gov/content/data/geographic-data-services/land-use/parcelmap-bc" target="_blank" rel="noopener noreferrer">ParcelMap BC</a>{/if}
        {#if state.layers.statuses.land.guidanceKeys?.includes('ab')}<a href="https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Land_use_owndership_NN_project/FeatureServer/10" target="_blank" rel="noopener noreferrer">Alberta Crown parcels</a>{/if}
    {/if}
    {#if shows('cell', OVERLAY_MIN_ZOOM) && state.layers?.carriers.length}<a href={CELL_SOURCE} target="_blank" rel="noopener noreferrer">FCC LTE coverage, 2021</a>{/if}
    {#if shows('sentinel', SENTINEL_MIN_ZOOM)}<a href="https://planetarycomputer.microsoft.com/dataset/sentinel-2-l2a" target="_blank" rel="noopener noreferrer">Copernicus Sentinel-2</a>{/if}
    {#if shows('strava', OVERLAY_MIN_ZOOM)}<a href={STRAVA_HEATMAP_PAGE} target="_blank" rel="noopener noreferrer">Strava Global Heatmap</a>{/if}
    {#if shows('snotel', 0)}<a href="https://www.nrcs.usda.gov/resources/data-and-reports/snow-and-water-interactive-map" target="_blank" rel="noopener noreferrer">NRCS SNOTEL</a>{/if}
    {#if shows('wildfire', WILDFIRE_MIN_ZOOM)}<a href="https://www.nifc.gov/" target="_blank" rel="noopener noreferrer">NIFC wildfire reports</a>{/if}
    {#each state.layers?.customCredits ?? [] as credit (credit.id)}
        {#if credit.url}<a href={credit.url} target="_blank" rel="noopener noreferrer">{credit.text || 'Source'}</a>
        {:else if credit.text}<span>{credit.text}</span>{/if}
    {/each}
</footer>
