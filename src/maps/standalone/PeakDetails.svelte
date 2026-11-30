<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import type { Snippet } from 'svelte';
    import { units, type UnitSystem } from '../../ui/units.ts';
    import type { MapPeak } from './peak-catalog.ts';
    import { coordinateLabel } from './peak-map-state.ts';

    interface Props {
        readonly peak: MapPeak;
        readonly system: UnitSystem;
        readonly backLabel: string;
        readonly onBack: () => void;
        readonly children?: Snippet;
    }

    const { peak, system, backLabel, onBack, children }: Props = $props();
</script>

<button type="button" class="back-button" onclick={onBack}><span aria-hidden="true">‹</span> {backLabel}</button>
<h2 class="summit-name" tabindex="-1">{peak.name}</h2>
{#if peak.elevation !== null || peak.item}
    <p class="summit-altitude">
        {#if peak.elevation !== null}<strong>{units.formatElevation(peak.elevation, system)}</strong>{/if}
        {#if peak.item}<a href={`https://www.wikidata.org/wiki/${peak.item}`} target="_blank" rel="noopener noreferrer">Wikidata</a>{/if}
    </p>
{/if}
<p class="summit-coordinates">{coordinateLabel(peak.latitude, peak.longitude)}</p>
<a class="peak-external" href={`https://www.peakbagger.com/peak.aspx?pid=${peak.id}`} target="_blank" rel="noopener noreferrer">View on Peakbagger <span aria-hidden="true">↗</span></a>
{@render children?.()}
