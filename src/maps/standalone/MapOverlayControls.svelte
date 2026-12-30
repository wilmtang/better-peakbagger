<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, untrack } from 'svelte';
    import { settingsSchema as Schema } from '../../settings/settings-schema.ts';
    import { MAP_LAYER_LABELS, mapLayerNeedsZoom } from '../map-layer-control.ts';
    import { EXPERIMENTAL_LAYERS } from '../../settings/experimental-features.ts';
    import { experimentalLayerName, markExperimental } from '../../ui/experimental-mark.ts';
    import { createOverlayList } from '../overlay-list.ts';
    import { overlayWords } from '../overlay-search.ts';
    import { cellSummary } from '../cell-coverage.ts';
    import type { PeakOverlayView } from './peak-map-overlays.ts';
    import type { MapControlActions } from './peak-map-state.ts';
    import MapOverlayDetail from './MapOverlayDetail.svelte';

    interface Props { layers: PeakOverlayView | null; actions: MapControlActions; ready: boolean; }
    const { layers, actions, ready }: Props = $props();
    const uid = $props.id();
    let open = $state(false);
    let trigger: HTMLButtonElement;
    let expanded = $state<Record<string, boolean>>({});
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
    // What stops an overlay from showing, and '' when nothing does.
    function trouble(id: string) {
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
        return '';
    }
    function amount(id: string) {
        const layer = layers?.state[id];
        if (!layers || !layer?.enabled || rating(id) || trouble(id)) return '';
        if (id === 'cell' && layer.opacity) return cellSummary(layers.carriers);
        if (id !== 'snotel' && id !== 'wildfire') return layer.opacity + '%';
        const found = layers.statuses[id].count;
        return found == null ? 'On' : found + ' in view';
    }
    const covering = $derived(!!layers?.state.sentinel.enabled && layers.state.sentinel.opacity === 100 && !trouble('sentinel'));
    // The menu's own list places rows, so it can put custom overlays among them.
    // Svelte keeps each row's holder and never sees its row move.
    const list = createOverlayList({ document });
    const listed = (id: string) => (item: HTMLElement) => untrack(() => {
        const part = <T extends HTMLElement>(name: string) => item.querySelector<T>(name)!;
        list.add(id, { item, row: part('.bpb-layers-row'), checkbox: part<HTMLInputElement>('.bpb-layers-choice input'), disclosure: part('.bpb-layers-disclosure'),
            name: () => MAP_LAYER_LABELS[id], words: () => overlayWords(id, layers ?? {}), collapse() { expanded[id] = false; } });
        list.refresh();
        return () => list.remove(id);
    });
    const toggle = (id: string) => { expanded[id] = !expanded[id]; };
    // Hand focus back before a trouble word that was focused goes away.
    $effect.pre(() => {
        const quiet = Schema.MAP_OVERLAY_IDS.filter(id => !trouble(id));
        const id = document.activeElement?.closest('.bpb-layers-row-status')?.closest<HTMLElement>('.bpb-layers-row')?.dataset.layer;
        if (id && quiet.some(item => item === id)) list.focusRow(id);
    });
    // Runs after the rows show the new state, which the list reads from them.
    $effect(() => { if (layers) { const value = covering; untrack(() => list.setCover(value)); } });
    $effect(() => {
        if (open && !ready) setOpen(false);
    });
    $effect(() => { if (open) untrack(() => list.rewind()); });
    // Before the row goes away with its switch, so focus is not lost with it.
    $effect.pre(() => {
        for (const id of layers?.layersOff ?? []) {
            if (document.activeElement?.closest(`[data-layer='${id}'], [data-overlay='${id}']`)) trigger.focus({ preventScroll: true });
            if (untrack(() => expanded[id])) expanded[id] = false;
        }
    });
    $effect(() => {
        const deadlines = Object.values(layers?.statuses ?? {}).map(status => status.retryAt ?? 0).filter(deadline => deadline > now);
        if (deadlines.length) {
            const timer = setTimeout(() => { now = Date.now(); }, Math.max(0, Math.min(...deadlines) - Date.now() + 1));
            return () => clearTimeout(timer);
        }
    });
    onMount(() => {
        actions.overlayList(list);
        const panelOpened = (event: Event) => { if ((event as CustomEvent).detail === 'search') setOpen(false); };
        document.addEventListener('bpb-map-panel-open', panelOpened);
        return () => { document.removeEventListener('bpb-map-panel-open', panelOpened); list.dispose(); };
    });
    function setOpen(value: boolean) {
        if (value === open) return;
        open = value;
        if (!open) { expanded = {}; list.close(); }
        actions.overlaysOpen(value);
        if (value) document.dispatchEvent(new CustomEvent('bpb-map-panel-open', { detail: 'overlays' }));
    }
</script>

<!-- Escape closes the open panel before it can reach the map behind it. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="bpb-map-layers" hidden={!ready} onkeydown={event => {
    if (event.key !== 'Escape' || !open || event.defaultPrevented || event.isComposing || event.target instanceof HTMLSelectElement) return;
    event.preventDefault();
    if (list.escape()) return;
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
    <div class="bpb-layers-panel" id={uid} hidden={!open} data-bpb-map-panel {@attach node => untrack(() => list.mount(node))}></div>
    {#if layers}
        <div hidden>
            {#each Schema.MAP_OVERLAY_IDS.filter(id => !layers.layersOff.includes(id)) as id (id)}
                {@const status = layers.statuses[id]}
                {@const current = layers.state[id]}
                {@const problem = trouble(id)}
                {@const feature = EXPERIMENTAL_LAYERS[id]}
                <div>
                    <div class="bpb-layers-item" role="listitem" {@attach listed(id)}>
                        <div class="bpb-layers-row" data-layer={id} data-unavailable={unavailable(id)} data-selected={!!expanded[id]}
                            data-status={!problem ? '' : status.error && current.enabled && !status.stravaPage && !empty(id) ? 'error' : status.pending ? 'loading' : id === 'avalanche' && problem === status.note ? 'remark' : 'note'}>
                            <label class="bpb-layers-choice">
                                <input type="checkbox" id={uid + '-' + id} checked={current.enabled} disabled={unavailable(id)} aria-label={experimentalLayerName(MAP_LAYER_LABELS[id], feature)}
                                    onchange={event => { list.say(''); actions.layer(id, event.currentTarget.checked); }}>
                                <span class="bpb-layers-row-name" {@attach node => { if (feature) markExperimental(node, feature); }}>{MAP_LAYER_LABELS[id]}</span>
                            </label>
                            <div class="bpb-layers-summary">
                                {#if current.enabled && status.pending}<span class="bpb-layers-spinner" aria-hidden="true"></span>{/if}
                                {#if rating(id) || amount(id)}
                                    <label class="bpb-layers-value" for={uid + '-' + id}>{#if rating(id) && status.rating}<span class="bpb-layers-value-label">{status.placeLabel}:</span>{/if} {rating(id) || amount(id)}</label>
                                {/if}
                                {#if problem}<button type="button" class="bpb-layers-row-status" onclick={() => toggle(id)}>{problem}</button>{/if}
                            </div>
                            <button type="button" class="bpb-layers-disclosure" aria-expanded={!!expanded[id]} aria-controls={uid + '-' + id + '-settings'}
                                aria-label={'Adjust ' + MAP_LAYER_LABELS[id] + (rating(id) && status.rating ? '. ' + status.placeLabel + ': ' + rating(id) : '')} onclick={() => toggle(id)}>
                                <svg class="bpb-layers-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>
                            </button>
                        </div>
                        <div id={uid + '-' + id + '-settings'} class="bpb-layers-details" hidden={!expanded[id]}>
                            {#if expanded[id]}
                                <MapOverlayDetail {id} {layers} {actions} unavailable={unavailable(id)} zoomedOut={zoomedOut(id)} {now} />
                            {/if}
                        </div>
                    </div>
                </div>
            {/each}
        </div>
    {/if}
</div>
