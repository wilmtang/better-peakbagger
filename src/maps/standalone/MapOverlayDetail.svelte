<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { createSlopeSourceRow, mountSlopeAccuracy } from '../slope-accuracy.ts';
    import { SLOPE_SETTINGS_FAILED } from '../map-overlay-providers.ts';
    import { LAND_GUIDANCE, MAP_LAYER_LABELS } from '../map-layer-control.ts';
    import { CELL_CLEAR, CELL_NO_CARRIERS, CELL_OUTSIDE } from '../cell-coverage.ts';
    import { createCarrierList, createCellHeading, createCellSource, type CarrierList } from '../cell-coverage-control.ts';
    import { STRAVA_PAGE_ACTION, STRAVA_SCALE } from '../strava-heatmap.ts';
    import { createStravaPicker, stravaLimitNote, type StravaPicker } from '../strava-sport-picker.ts';
    import { insetSelectArrow } from '../../ui/select-arrow.ts';
    import { opensIn } from '../map-point-actions.ts';
    import { createWildfireList, type WildfireList } from '../wildfire-details.ts';
    import type { PeakOverlayView } from './peak-map-overlays.ts';
    import type { MapControlActions } from './peak-map-state.ts';

    interface Props {
        id: string;
        layers: PeakOverlayView;
        actions: MapControlActions;
        unavailable: boolean;
        zoomedOut: boolean;
        now: number;
    }
    const { id, layers, actions, unavailable, zoomedOut, now }: Props = $props();
    const uid = $props.id();
    const current = $derived(layers.state[id]);
    const status = $derived(layers.statuses[id]);
    const types = $derived((status.legendEntries ?? []).filter(entry => !!entry.value));
    const typeIds = $derived(types.map(entry => entry.value!));
    const selected = $derived(typeIds.filter(value => layers.landTypes.includes(value)).length);
    const showOpacity = $derived(!['snotel', 'wildfire'].includes(id));
    const eligible = $derived(current.enabled && !unavailable && !zoomedOut);
    const retryBlocked = $derived(status.pending || (status.retryAt ?? 0) > now);
    const actionLabel = $derived(status.permission ? 'Allow' : status.stravaPage ? 'Open Strava' : ['wildfire', 'snow'].includes(id) && !status.error ? 'Refresh' : 'Retry');
    // Clear keeps the last answer's space, so the slider stays under the pointer at 0%.
    let answered = { text: '', links: [] as { label: string; href: string }[] };
    const place = $derived(current.opacity > 0 ? answered = { text: status.placeText ?? '', links: status.placeLinks ?? [] } : answered);
    let recovery = $state<HTMLButtonElement | null>(null);
    const noCarriers = $derived(id === 'cell' && !layers.carriers.length);
    const showRetry = $derived(eligible && !noCarriers && (status.retry || status.pending && recovery !== null));
    // Hand keyboard focus back before hiding a completed recovery action.
    $effect.pre(() => {
        if (!showRetry && recovery && document.activeElement === recovery) {
            recovery.closest('.bpb-layers-panel')?.querySelector<HTMLButtonElement>('.bpb-layers-disclosure[aria-expanded=true]')?.focus();
        }
    });
    const said = $derived(id === 'slope' && layers.slopeSettingsFailed ? SLOPE_SETTINGS_FAILED : unavailable ? id === 'snotel' && !layers.snotelAllowed ? 'Turn on SNOTEL snow observations in Settings.' : id === 'cell' ? CELL_OUTSIDE : 'Outside coverage'
        : zoomedOut && current.enabled ? 'Zoom in to see this layer.' : id === 'cell' && current.enabled ? cellMessage() : id !== 'strava' ? status.message ?? ''
            : !current.enabled ? 'Turn on to show this overlay.' : !layers.stravaSports.length ? 'Select a sport.'
                : status.message || stravaLimitNote(layers.stravaSports));
    // How to read the map is no news, so it stays out of the live message.
    const hint = $derived(id === 'strava' && !said ? STRAVA_SCALE : '');
    function cellMessage() {
        if (noCarriers) return CELL_NO_CARRIERS;
        return !current.opacity ? 'Increase opacity to show this overlay.' : status.message || CELL_CLEAR;
    }
    const busy = $derived(!!retryBlocked || !status.retry);
    let fireList = $state.raw<WildfireList | null>(null);
    $effect(() => { fireList?.update(status.fires ?? []); });
    function mountFires(node: HTMLElement) {
        const list = createWildfireList(node.ownerDocument); node.append(list.element); fireList = list;
        return () => { list.element.remove(); fireList = null; };
    }
    let carrierList = $state.raw<CarrierList | null>(null);
    $effect(() => { carrierList?.update(layers.carriers, unavailable || !current.enabled); });
    function mountCarriers(node: HTMLElement) {
        const { note } = createCellHeading(node.ownerDocument), list = createCarrierList(node.ownerDocument, actions.carriers);
        node.append(note, list.element); carrierList = list;
        return () => { node.replaceChildren(); carrierList = null; };
    }
    function mountCellDate(node: HTMLElement) { const { date } = createCellHeading(node.ownerDocument); node.append(date); return () => date.remove(); }
    function mountCellSource(node: HTMLElement) { const source = createCellSource(node.ownerDocument); node.append(source); return () => source.remove(); }
    let picker = $state.raw<StravaPicker | null>(null);
    $effect(() => { picker?.update({ selected: layers.stravaSports, disabled: unavailable || !current.enabled, failed: status.failedSports }); });
    function mountSports(node: HTMLElement) {
        const list = createStravaPicker(node.ownerDocument, actions.stravaSports); node.append(list.element); picker = list;
        return () => { list.element.remove(); picker = null; };
    }
    const accuracy = (node: HTMLElement) => mountSlopeAccuracy(node, () => layers.zoom);
    const settingsUrl = (globalThis.browser || chrome).runtime.getURL('options/options.html#map-chart-map');
    let provider = $state.raw<ReturnType<typeof createSlopeSourceRow> | null>(null);
    $effect(() => { provider?.update(layers.slopeSource, settingsUrl); });
    function mountProvider(node: HTMLElement) {
        const row = createSlopeSourceRow(node.ownerDocument); node.append(row.element); provider = row;
        return () => { row.element.remove(); provider = null; };
    }
    const toggleType = (values: string[], on: boolean) => actions.landTypes(on
        ? [...new Set([...layers.landTypes, ...values])] : layers.landTypes.filter(value => !values.includes(value)));

    function mixed(node: HTMLInputElement) { node.indeterminate = selected > 0 && selected < typeIds.length; }
</script>

{#snippet feedback()}
    <!-- The avalanche rating has its own place above, so this shows only trouble.
         It stays rendered while empty, or a screen reader could miss the first message. -->
    <div class="bpb-layers-feedback" data-empty={id === 'avalanche' && !said && !showRetry || undefined} data-kind={status.error && !status.stravaPage && !noCarriers ? 'error' : undefined}>
        <span class="bpb-layers-said"><span role="status">{said}</span>{hint}</span>
        <span class="bpb-layers-recovery">
            <button type="button" class="bpb-layers-retry" hidden={!showRetry} aria-disabled={busy}
                aria-label={status.permission ? id === 'strava' ? 'Allow Strava access' : 'Allow BC land maps' : status.stravaPage ? STRAVA_PAGE_ACTION : actionLabel}
                onfocus={event => { recovery = event.currentTarget; }} onblur={() => { recovery = null; }}
                onclick={event => { if (!busy) actions.retryLayer(id, event); }}>{actionLabel}</button>
        </span>
    </div>
{/snippet}

{#snippet legend()}
    <div class="bpb-layers-legend">
        {#each status.legendEntries ?? [] as entry (entry.label)}
            <span class="bpb-layers-legend-item">
                {#if entry.image}<img src={entry.image} alt="" width="20" height="16">{:else}<i style:background={entry.color} aria-hidden="true"></i>{/if}
                {entry.label}
            </span>
        {/each}
    </div>
{/snippet}

<section class="bpb-layers-detail" data-overlay={id} aria-label={MAP_LAYER_LABELS[id] + ' settings'}>
    {#if id === 'slope'}
        <div class="bpb-layers-detail-title" {@attach accuracy}>{MAP_LAYER_LABELS[id]}</div>
        <div {@attach mountProvider}></div>
    {:else if id === 'cell'}
        <div class="bpb-layers-detail-title" {@attach mountCellDate}>{MAP_LAYER_LABELS[id]}</div>
        <div {@attach mountCarriers}></div>
    {:else if id !== 'land' && id !== 'strava'}
        <div class="bpb-layers-detail-title">{MAP_LAYER_LABELS[id]}</div>
    {/if}
    {#if id === 'avalanche'}
        <!-- The answer and its link come before the controls that only style it. -->
        {#if eligible}
            <div class="bpb-layers-place" style:visibility={current.opacity > 0 ? undefined : 'hidden'}>
                <p role="status">{place.text}</p>
                <div class="bpb-layers-place-links">
                    {#each place.links as link, index (index)}<a href={link.href} target="_blank" rel="noopener noreferrer"
                        title={opensIn(link.href)} aria-label={link.label + '. Opens in a new tab.'}>{link.label}</a>{/each}
                </div>
            </div>
        {/if}
    {:else if !['slope', 'cell', 'strava'].includes(id)}{@render feedback()}{/if}
    {#if showOpacity}
        <label class="bpb-layers-opacity" for={uid}>Opacity <output for={uid}>{current.opacity}%</output></label>
        <input id={uid} type="range" min="0" max="100" step="1" value={current.opacity} disabled={!eligible}
            aria-label={MAP_LAYER_LABELS[id] + ' opacity'}
            oninput={event => actions.opacity(id, event.currentTarget.valueAsNumber)} onchange={actions.saveLayers}>
    {/if}
    {#if id === 'strava'}
        <!-- Above the list, so a message never moves the sport under the pointer. -->
        {@render feedback()}
        <div {@attach mountSports}></div>
    {/if}
    {#if id === 'sentinel'}
        <select {@attach insetSelectArrow} aria-label="Sentinel-2 capture" value={status.capture || 'latest'} disabled={!eligible || !!(status.capturePending ?? status.pending)}
            onchange={event => actions.capture(event.currentTarget.value)}>
            {#each status.captures ?? [{ id: 'latest', label: 'Latest capture' }] as choice (choice.id)}
                <option value={choice.id} title={choice.title ?? choice.label}>{choice.label}</option>
            {/each}
        </select>
    {:else if id === 'land' && types.length}
        <fieldset class="bpb-layers-land-types" disabled={unavailable || !current.enabled}>
            <legend class="bpb-layers-live">Land types</legend>
            <label class="bpb-layers-land-all"><input type="checkbox" aria-label="All land types"
                checked={selected === typeIds.length} {@attach mixed}
                onchange={event => toggleType(typeIds, event.currentTarget.checked)}> All types <span>{selected}/{types.length}</span></label>
            {#each types as entry (entry.value)}
                <div class="bpb-layers-land-type">
                    <label><input type="checkbox" checked={layers.landTypes.includes(entry.value!)}
                        onchange={event => toggleType([entry.value!], event.currentTarget.checked)}>
                        <i style:background={entry.color} aria-hidden="true"></i>{entry.label}</label>
                    <button type="button" class="bpb-layers-land-only" aria-label={'Only ' + entry.label}
                        onclick={() => actions.landTypes([entry.value!])}>Only</button>
                </div>
            {/each}
        </fieldset>
    {:else if id === 'wildfire'}
        <div {@attach mountFires}></div>
        {#if status.loadedAt}<p class="bpb-snow-depth-time">Reports loaded {new Date(status.loadedAt).toLocaleString()}</p>{/if}
    {:else if id === 'snow' && status.analysisTime}
        <p class="bpb-snow-depth-time">Analyzed {new Date(status.analysisTime).toLocaleString()}</p>
    {/if}
    {#if id === 'cell'}
        {@render feedback()}
        <div {@attach mountCellSource}></div>
    {:else if id === 'land'}
        <details class="bpb-layers-sources"><summary>Sources</summary><p>{status.legend}</p></details>
        <div class="bpb-layers-guidance-links">
            {#each status.guidanceKeys ?? [] as key (key)}
                {#if LAND_GUIDANCE[key]}<a class="bpb-layers-guidance" href={LAND_GUIDANCE[key][1]} target="_blank" rel="noopener noreferrer">{LAND_GUIDANCE[key][0]}</a>{/if}
            {/each}
        </div>
    {:else}
        <p class="map-layer-source">{status.legend}</p>
        {#if status.legendLinks}
            <div class="map-layer-links">
                {#each status.legendLinks as link (link.href)}<a href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>{/each}
            </div>
        {/if}
        {#if id === 'slope'}
            <div class="bpb-slope-key">{@render legend()}{@render feedback()}</div>
        {:else}{@render legend()}{/if}
        {#if id === 'avalanche'}{@render feedback()}{/if}
    {/if}
</section>
