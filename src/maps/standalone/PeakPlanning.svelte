<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import type { SettingsData } from '../../settings/settings.ts';
    import { experimentalFeatureEnabled } from '../../settings/experimental-features.ts';
    import { snowCardCovers } from '../../snow/peak-snow.ts';
    import { eligibleSummitCloudModels } from '../../weather/summit-cloud-models.ts';
    import type { MapPeak } from './peak-catalog.ts';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import PlanningCard from './PlanningCard.svelte';
    import SunMoonCard from './SunMoonCard.svelte';
    import WeatherCard from './WeatherCard.svelte';
    interface Props {
        readonly peak: MapPeak;
        readonly preferences: SettingsData;
        readonly cards: PeakMapCards;
        readonly bearing: number;
        readonly active: boolean;
        readonly showingPoint: boolean;
        readonly onRevealSnow: () => void;
    }
    const { peak, preferences, cards, bearing, active, showingPoint, onRevealSnow }: Props = $props();
    const expanded = $state({ weather: false, cloud: false, snow: false });
</script>

<div class="peak-planning">
    {#each preferences.peakCardOrder as kind (kind)}
        {#if kind === 'sun' && preferences.showSunMoon}
            <SunMoonCard {peak} {bearing} />
        {:else if kind === 'weather' && preferences.showWeather && !showingPoint}
            <WeatherCard {cards} location={{ kind: 'summit', subject: peak }} {active}
                expanded={expanded.weather} onToggle={value => { expanded.weather = value; }} />
        {:else if kind === 'cloud' && experimentalFeatureEnabled(preferences, 'summitCloud') && peak.elevation !== null && eligibleSummitCloudModels(peak).length}
            <PlanningCard {cards} {kind} subject={peak} {active} title="Summit Cloud Cover" experimental="summitCloud"
                expanded={expanded.cloud} onToggle={value => { expanded.cloud = value; }} />
        {:else if kind === 'snow' && preferences.showSnotel && snowCardCovers(peak.longitude, peak.unitedStates)}
            <PlanningCard {cards} {kind} subject={peak} {active} title="Nearby snow" description="NRCS station observations"
                expanded={expanded.snow} onToggle={value => { expanded.snow = value; }} onReveal={onRevealSnow} />
        {/if}
    {/each}
</div>
