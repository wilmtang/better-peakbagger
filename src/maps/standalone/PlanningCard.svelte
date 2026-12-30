<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, tick } from 'svelte';
    import type { PlanningCardContent } from '../../ui/planning-card-host.ts';
    import type { PlanningCardHost } from '../../ui/planning-card-host.ts';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import { focusTargets } from './peak-map-focus.ts';
    import type { ExperimentalFeatureId } from '../../settings/experimental-features.ts';
    import { markExperimental } from '../../ui/experimental-mark.ts';

    interface Props {
        readonly cards: PeakMapCards;
        readonly kind: 'weather' | 'point' | 'cloud' | 'snow';
        readonly subject: PlanningCardHost['subject'];
        readonly title: string;
        readonly description?: string;
        readonly experimental?: ExperimentalFeatureId;
        readonly active: boolean;
        readonly expanded?: boolean;
        readonly onToggle?: (expanded: boolean) => void;
        readonly onReveal?: () => void;
    }
    const { cards, kind, subject, title, description, experimental, active, expanded = true, onToggle, onReveal }: Props = $props();

    const id = $props.id();
    const focus = focusTargets();
    const headingId = `${id}-heading`;
    let target: HTMLElement;
    let content = $state.raw<PlanningCardContent | null>(null);
    let failed = $state(false);
    const readable = $derived(active && expanded);
    onMount(() => {
        content = cards.mount(kind, {
            target, headingId, active: readable,
            subject: { latitude: subject.latitude, longitude: subject.longitude, elevation: subject.elevation, name: subject.name },
            onReveal: onReveal ? () => {
                onReveal(); onToggle?.(true);
                void tick().then(() => {
                    target.scrollIntoView({ block: 'nearest' });
                    (target.querySelector<HTMLElement>('select:not([disabled])')
                        ?? target.closest('.planning-card')?.querySelector<HTMLElement>('.planning-trigger'))?.focus({ preventScroll: true });
                });
            } : undefined,
        });
        failed = !content;
        return () => content?.dispose();
    });
    $effect(() => { content?.setActive(readable); });
</script>

<section class="planning-card" aria-labelledby={headingId}>
    {#if onToggle}
        <h3>
            <button type="button" class="planning-trigger" aria-expanded={expanded} aria-controls={id}
                onclick={() => onToggle?.(!expanded)}>
                <span><strong id={headingId}>{title}</strong>{#if description}<small>{description}</small>{:else if experimental}<small class="planning-experimental" {@attach node => { markExperimental(node, experimental); return () => node.replaceChildren(); }}></small>{/if}</span>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
            </button>
        </h3>
    {:else}
        <h2 class="location-weather-heading" id={headingId} tabindex="-1" {@attach focus.register('locationWeather')}>{title}</h2>
    {/if}
    <div {id} hidden={!expanded}>
        <div bind:this={target}></div>
        {#if failed}<p class="planning-error" role="status">This card couldn’t open. Close it and select the location again.</p>{/if}
    </div>
</section>
