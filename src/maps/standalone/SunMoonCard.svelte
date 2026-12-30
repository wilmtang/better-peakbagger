<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount } from 'svelte';
    import { createSunCalculator, type SunCalculator } from '../../sun/sun-calculator.ts';
    import { sunState } from '../../sun/sun-state.ts';
    import { mountainTime } from '../../time/mountain-time.ts';
    import type { MapPeak } from './peak-catalog.ts';

    interface Props { readonly peak: MapPeak; readonly bearing: number }
    const { peak, bearing }: Props = $props();
    let target: HTMLElement;
    let turn = $state.raw<((bearing: number) => void) | null>(null);
    onMount(() => {
        const state = sunState.create();
        const calculator: SunCalculator | null = createSunCalculator({ mount: target, mode: 'peak',
            onDateChange: date => calculator?.render(state.setPeakDate(date)),
            onMinuteChange: minute => calculator?.render(state.setPreviewMinute(minute)),
        });
        if (!calculator) return;
        const updateTheme = () => calculator.setTheme(document.documentElement.dataset.bpbTheme);
        const theme = new MutationObserver(updateTheme);
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-bpb-theme'] });
        const { latitude: lat, longitude: lon } = peak;
        calculator.render(state.setPeakSubject({ lat, lon, zone: mountainTime.resolve(lat, lon) }));
        calculator.setExpanded(false);
        updateTheme();
        turn = value => calculator.setMapBearing(state.setMapBearing(value));
        return () => { turn = null; theme.disconnect(); calculator.dispose(); };
    });
    $effect(() => turn?.(bearing));
</script>

<div class="map-sun-card" bind:this={target}></div>
