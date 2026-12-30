<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount } from 'svelte';
    import { settingsSchema as Schema } from '../../settings/settings-schema.ts';
    import { MAP_LAYER_LABELS, mapLayerNeedsZoom } from '../map-layer-control.ts';
    import { cellSummary } from '../cell-coverage.ts';
    import type { PeakOverlayView } from './peak-map-overlays.ts';
    import type { MapControlActions } from './peak-map-state.ts';
    import MapOverlayDetail from './MapOverlayDetail.svelte';

    interface Props { layers: PeakOverlayView | null; actions: MapControlActions; ready: boolean; }
    const { layers, actions, ready }: Props = $props();
    const uid = $props.id();
    let open = $state(false);
    let trigger: HTMLButtonElement;
    let expanded = $state<string | null>(null);
    let now = $state(Date.now());
    const count = $derived(layers ? Object.values(layers.state).filter(layer => layer.enabled).length + layers.customCount : 0);
    const failed = $derived(layers && Object.keys(layers.state).some(id => layers?.state[id].enabled && layers.statuses[id].error && !layers.statuses[id].permission && !layers.statuses[id].stravaPage && !zoomedOut(id) && !empty(id)));
    // With no carrier chosen nothing is missing, even while the service is busy.
    const empty = (id: string) => id === 'cell' && !layers?.carriers.length;
    const unavailable = (id: string) => layers?.coverage[id] === false || id === 'snotel' && !layers?.snotelAllowed;
    const zoomedOut = (id: string) => !!layers && mapLayerNeedsZoom(id, layers.zoom);
    // Trouble with one provider does not withdraw the other's rating.
    function rating(id: string) {
        const status = layers?.statuses[id];
        if (id !== 'avalanche' || !status || unavailable(id) || !layers?.state[id].enabled || !layers.state[id].opacity) return '';
        return status.rated || !status.pending && !status.error ? status.rating || 'On' : '';
    }
    function summary(id: string) {
        if (!layers) return '';
        const layer = layers.state[id], status = layers.statuses[id];
        if (unavailable(id)) return id === 'snotel' && !layers.snotelAllowed ? 'Off in Settings' : id === 'cell' ? 'US only' : 'Outside coverage';
        if (!layer.enabled) return '';
        if (id === 'land' && !layers.landTypes.length) return 'No types selected';
        if (id === 'cell' && !layers.carriers.length) return cellSummary([]);
        if (id === 'strava' && !layers.stravaSports.length) return 'No sports selected';
        if (zoomedOut(id) || status.overflow) return 'Zoom in';
        if (status.pending) return status.permission ? 'Waiting' : 'Loading';
        if (status.saved) return 'Refresh failed';
        if (status.permission) return status.partial ? 'Partly loaded' : 'Needs access';
        if (status.stravaPage) return status.partial ? 'Partly loaded' : 'Needs Strava';
        if (status.error) return (status.retryAt ?? 0) > now ? 'Service busy' : status.partial ? 'Partly loaded' : 'Couldn’t load';
        if (id === 'avalanche' && layer.opacity) return status.note ?? '';
        if (id === 'snotel' || id === 'wildfire') return status.count == null ? 'On' : status.count + ' in view';
        return id === 'cell' && layer.opacity ? cellSummary(layers.carriers) : layer.opacity + '%';
    }
    $effect(() => {
        if (open && !ready) setOpen(false);
    });
    // Before the row goes away with its switch, so focus is not lost with it.
    $effect.pre(() => {
        if (!layers || layers.stravaAllowed) return;
        if (document.activeElement?.closest("[data-layer='strava'], [data-overlay='strava']")) trigger.focus({ preventScroll: true });
        if (expanded === 'strava') expanded = null;
    });
    $effect(() => {
        const deadlines = Object.values(layers?.statuses ?? {}).map(status => status.retryAt ?? 0).filter(deadline => deadline > now);
        if (deadlines.length) {
            const timer = setTimeout(() => { now = Date.now(); }, Math.max(0, Math.min(...deadlines) - Date.now() + 1));
            return () => clearTimeout(timer);
        }
    });
    onMount(() => {
        const panelOpened = (event: Event) => { if ((event as CustomEvent).detail === 'search') setOpen(false); };
        document.addEventListener('bpb-map-panel-open', panelOpened);
        return () => document.removeEventListener('bpb-map-panel-open', panelOpened);
    });
    function setOpen(value: boolean) {
        if (value === open) return;
        open = value;
        if (!open) expanded = null;
        actions.overlaysOpen(value);
        if (value) document.dispatchEvent(new CustomEvent('bpb-map-panel-open', { detail: 'overlays' }));
    }
</script>

<!-- Escape closes the open panel before it can reach the map behind it. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="bpb-map-layers" hidden={!ready} onkeydown={event => {
    if (event.key !== 'Escape' || !open || event.defaultPrevented || event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    setOpen(false);
    trigger.focus({ preventScroll: true });
}}>
    <button class="bpb-layers-trigger" type="button" bind:this={trigger}
        aria-label={'Overlays' + (count ? ', ' + count + ' active' : '') + (failed ? ', overlay unavailable' : '')}
        aria-expanded={open} aria-controls={uid} onclick={() => setOpen(!open)}>
        Overlays
        <span class="bpb-layers-indicator" data-kind={failed ? 'error' : count ? 'on' : 'off'} aria-hidden="true"></span>
        <svg class="bpb-layers-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
    </button>
    <div class="bpb-layers-panel" id={uid} hidden={!open} data-bpb-map-panel>
        {#if layers}
            {#each Schema.MAP_OVERLAY_IDS.filter(id => id !== 'strava' || layers.stravaAllowed) as id (id)}
                {@const status = layers.statuses[id]}
                {@const current = layers.state[id]}
                <div class="bpb-layers-row" data-layer={id} data-unavailable={unavailable(id)}
                    data-selected={id === expanded} data-status={status.error && !status.stravaPage && !empty(id) ? 'error' : id === 'avalanche' ? status.pending ? 'loading' : status.note ? 'remark' : '' : undefined}>
                    <label class="bpb-layers-choice">
                        <input type="checkbox" checked={current.enabled} disabled={unavailable(id)} aria-label={MAP_LAYER_LABELS[id]}
                            onchange={event => { actions.layer(id, event.currentTarget.checked); expanded = id; }}>
                        <span class="bpb-layers-row-copy">
                            <span class="bpb-layers-row-name">{MAP_LAYER_LABELS[id]}</span>
                            <span class="bpb-layers-summary">
                                {#if current.enabled && status.pending}<span class="bpb-layers-spinner" aria-hidden="true"></span>{/if}
                                {#if rating(id)}
                                    <span class="bpb-layers-value">{#if status.rating}<span class="bpb-layers-value-label">{status.placeLabel}:</span>{/if} {rating(id)}</span>
                                {/if}
                                {#if summary(id)}<span class="bpb-layers-row-status">{summary(id)}</span>{/if}
                            </span>
                        </span>
                    </label>
                    <button type="button" class="bpb-layers-disclosure" aria-expanded={expanded === id} aria-controls={uid + '-details'}
                        aria-label={'Adjust ' + MAP_LAYER_LABELS[id] + (rating(id) && status.rating ? '. ' + status.placeLabel + ': ' + rating(id) : '')} onclick={() => { expanded = expanded === id ? null : id; }}>
                        <svg class="bpb-layers-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
                    </button>
                </div>
            {/each}
            <div id={uid + '-details'} class="bpb-layers-details" hidden={!expanded}>
                {#if expanded}
                    {#key expanded}
                        <MapOverlayDetail id={expanded} {layers} {actions} unavailable={unavailable(expanded)} zoomedOut={zoomedOut(expanded)} {now} />
                    {/key}
                {/if}
            </div>
        {/if}
        <div {@attach actions.customHost}></div>
    </div>
</div>
