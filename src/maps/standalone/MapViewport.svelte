<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, type Snippet } from 'svelte';
    import type { PeakMapState } from './peak-map-state.ts';
    import { coordinateLabel } from './peak-map-state.ts';

    interface Props {
        readonly state: PeakMapState;
        readonly onHost: (host: HTMLElement) => void;
        readonly onLoad: (event: MouseEvent) => void;
        readonly onRetry: (event: MouseEvent) => void;
        readonly onZoom: (delta: number) => void;
        readonly children?: Snippet;
    }

    const { state, onHost, onLoad, onRetry, onZoom, children }: Props = $props();
    const credits: Record<string, [string, string]> = {
        noaa: ['NOAA NOHRSC', 'https://www.nohrsc.noaa.gov/nsa/'],
        slope: ['USGS 3DEP', 'https://www.usgs.gov/3d-elevation-program'],
        blm: ['USGS PAD-US 4.1', 'https://www.usgs.gov/programs/gap-analysis-project/science/pad-us-data-overview'],
        ab: ['Alberta Crown parcels', 'https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Land_use_owndership_NN_project/FeatureServer/10'],
    };
    let host: HTMLElement;
    onMount(() => { onHost(host); });
</script>

<div class="map-viewport" class:map-live={state.authorized}>
    <div class="map-canvas" bind:this={host}></div>
    {#if !state.authorized}
        <div class="map-start">
            <div class="map-start-card">
                <h2>{state.customStart ? 'Custom starting point' : 'Mount Rainier'}</h2>
                {#if state.customStart}<p>{coordinateLabel(state.start.lat, state.start.lon)}</p>{/if}
                <p>Maptoolkit and Mapterhorn provide the hiking map. Peak locations and Peakbagger links come from a local Wikidata catalog.</p>
                <button type="button" class="panel-button primary" onclick={onLoad}>Load hiking map</button>
            </div>
        </div>
    {:else}
        <div class="map-zoom" aria-label="Map zoom">
            <button type="button" class="map-button icon-button" aria-label="Zoom in" onclick={() => onZoom(1)}>+</button>
            <button type="button" class="map-button icon-button" aria-label="Zoom out" onclick={() => onZoom(-1)}>−</button>
        </div>
        {#if state.basemap?.kind !== 'ready'}
            <div class="map-notice">
                <p role="status">{state.basemap?.kind === 'unsupported' ? 'Map drawing is unavailable. Use the peak list to explore this area.'
                    : state.basemap?.kind === 'unavailable' ? state.retryBlocked ? 'Map service is busy.' : 'Hiking map unavailable.'
                    : 'Loading hiking map…'}</p>
                {#if state.basemap?.kind === 'unavailable' || state.recovering}
                    <button class="map-button" type="button" aria-disabled={state.retryBlocked || state.basemap?.kind === 'loading'}
                        onclick={onRetry}>Retry map</button>
                {/if}
            </div>
        {/if}
        <footer class="map-attribution">
            {#if state.basemap?.kind === 'ready' || state.basemap?.kind === 'loading'}
                <a href="https://www.maptoolkit.com/copyright/" target="_blank" rel="noopener noreferrer"><img src="../images/maptoolkit-attribution.png" alt="© Maptoolkit" width="56" height="18"></a>
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
                <a href="https://mapterhorn.com/attribution/" target="_blank" rel="noopener noreferrer">Mapterhorn</a>
            {/if}
            {#each state.credits as id (id)}
                {#if credits[id]}<a href={credits[id][1]} target="_blank" rel="noopener noreferrer">{credits[id][0]}</a>{/if}
            {/each}
        </footer>
    {/if}
    {@render children?.()}
</div>
