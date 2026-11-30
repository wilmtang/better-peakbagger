<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { units, type UnitSystem } from '../../ui/units.ts';
    import { validPoint } from '../coordinate-parse.ts';
    import type { MapPeak } from './peak-catalog.ts';
    import { coordinateLabel } from './peak-map-state.ts';
    import { placeKinds, type NamedPlace } from './place-search-model.ts';

    interface Props {
        place: NamedPlace;
        system: UnitSystem;
        ready: boolean;
        checkingSummit: boolean;
        nearby: MapPeak | null;
        onBack: () => void;
        onInspect: (event: MouseEvent) => void;
        onSummit: (peak: MapPeak) => void;
        forecast: ((event: MouseEvent) => void) | undefined;
        forecastBlocked: boolean;
    }

    const { place, system, ready, checkingSummit, nearby, onBack, onInspect, onSummit, forecast, forecastBlocked }: Props = $props();
    const mapped = $derived(!!validPoint(place.point.lat, place.point.lon));
    const sourceUrl = $derived(place.source.kind === 'geonames' ? 'https://www.geonames.org/' + place.source.id + '/'
        : 'https://www.wikidata.org/wiki/' + place.source.peak.item);
</script>

<button type="button" class="back-button" onclick={onBack}><span aria-hidden="true">‹</span> Back to results</button>
<section aria-labelledby="named-place-heading" class="place-details">
    <h2 id="named-place-heading" tabindex="-1">{place.name}</h2>
    <p class="place-type">{[placeKinds[place.kind], place.locality].filter(Boolean).join(' · ')}</p>
    {#if place.elevation !== null}<p>{units.formatElevation(place.elevation, system)}</p>{/if}
    <p class="place-type">{mapped ? 'Mapped location' : 'Outside map coverage'} · {coordinateLabel(place.point.lat, place.point.lon)}</p>
    {#if mapped && place.kind === 'mountain' && ready}
        <div class="place-summit-action">
            {#if nearby}
                <button type="button" class="map-button" onclick={() => onSummit(nearby)}>View summit details</button>
            {:else if checkingSummit}
                <small>Checking nearby summits…</small>
            {/if}
        </div>
    {/if}
    {#if mapped && (ready || forecast)}
        <div class="place-detail-actions">
            {#if ready}<button type="button" class="map-button" onclick={onInspect}>Inspect point</button>{/if}
            {#if forecast}
                <button type="button" class="map-button" aria-disabled={forecastBlocked}
                    onclick={event => { if (!forecastBlocked) forecast?.(event); }}>Forecast here</button>
            {/if}
        </div>
    {/if}
    <p class="catalog-source"><a href={sourceUrl} target="_blank" rel="noopener noreferrer">{place.source.kind === 'geonames' ? 'GeoNames (CC BY 4.0)' : 'Wikidata'}</a>
        · {place.source.date}</p>
</section>
