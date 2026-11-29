<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { tick } from 'svelte';
    import type { CatalogPeak } from './peak-catalog.ts';
    import { coordinateLabel } from './peak-map-state.ts';

    interface Props {
        readonly peaks: CatalogPeak[];
        readonly inactive?: boolean;
        readonly label: string;
        readonly onSelect: (id: number) => void;
    }

    const { peaks, inactive = false, label, onSelect }: Props = $props();
    let focused = $state<number | null>(null);
    let list: HTMLUListElement;
    const tabStop = $derived(peaks.some(peak => peak.id === focused) ? focused : peaks[0]?.id);
    function move(event: KeyboardEvent, id: number) {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const index = peaks.findIndex(peak => peak.id === id);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? peaks.length - 1
            : Math.max(0, Math.min(peaks.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
        event.preventDefault();
        focused = peaks[next].id;
        void tick().then(() => list.querySelector<HTMLButtonElement>(`[data-peak-id="${focused}"]`)?.focus());
    }
</script>

<ul class="peak-list" aria-label={label} bind:this={list}>
    {#each peaks as peak (peak.id)}
        <li>
            <button type="button" data-peak-id={peak.id} aria-disabled={inactive} tabindex={peak.id === tabStop ? 0 : -1}
                onfocus={() => { focused = peak.id; }} onkeydown={event => move(event, peak.id)}
                onclick={() => { if (!inactive) onSelect(peak.id); }}>
                <span><strong>{peak.name}</strong><small>{coordinateLabel(peak.latitude, peak.longitude)}</small></span>
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="m4 2 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
            </button>
        </li>
    {/each}
</ul>
