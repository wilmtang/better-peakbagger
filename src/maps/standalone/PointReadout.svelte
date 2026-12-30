<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { units, type UnitSystem } from '../../ui/units.ts';
    import { paintPointActions } from '../map-point-actions.ts';
    import { coordinateLabel, type PointReadoutState } from './peak-map-state.ts';

    interface Props {
        readonly inspection: PointReadoutState;
        readonly system: UnitSystem;
        readonly onClose: () => void;
        readonly forecast?: (() => void) | undefined;
        readonly forecastBlocked?: boolean;
        readonly zoomLabel: string;
        readonly statsOpen: boolean;
        readonly onStats: (keyboard: boolean) => void;
    }
    const { inspection, system, onClose, forecast, forecastBlocked = false, zoomLabel, statsOpen, onStats }: Props = $props();
    const uid = $props.id();
    const elevation = $derived(inspection.elevation);
    const alternative = $derived(system === 'imperial' ? 'metric' : 'imperial');

    const value = (meters: number, unitSystem: UnitSystem) => units.formatElevation(meters, unitSystem);
</script>

<header class="point-heading">
    <h2 tabindex="-1">Map location</h2>
    <button class="map-button icon-button" type="button" aria-label="Close map location" onclick={onClose}>×</button>
</header>
<div class="point-body">
    <p class="point-coordinates">{coordinateLabel(inspection.point.latitude, inspection.point.longitude)}</p>
    <div class="point-elevation">
        <span>Elevation</span>
        <div class="elevation-values" aria-live="polite">
            <strong>{elevation.kind === 'ready' ? '≈ ' + value(elevation.meters, system) : elevation.kind === 'loading' ? 'Loading…' : elevation.kind === 'limited' ? 'Service busy' : 'Unavailable'}</strong>
            <small>{elevation.kind === 'ready' ? value(elevation.meters, alternative) : elevation.kind === 'limited' ? 'Try again later' : ' '}</small>
        </div>
        <a class="point-source" href="https://mapterhorn.com/attribution/" target="_blank" rel="noopener noreferrer">Terrain estimate · Mapterhorn</a>
    </div>
    {#if inspection.rows.length}
        <dl class="point-rows">
            {#each inspection.rows as {id, label, heading, reading}, index (id)}
                {#if heading && heading !== inspection.rows[index - 1]?.heading}<div class="point-row-heading"><dt>{heading}</dt></div>{/if}
                <div>
                    <dt>{label}</dt>
                    <dd aria-live="polite" title={reading.detail} aria-label={reading.detail ? reading.value + '. ' + reading.detail : undefined}>{reading.value}</dd>
                </div>
            {/each}
        </dl>
    {/if}
    {#each inspection.actions as {id, label, reading} (id)}
        <div class="point-actions" role="status" aria-live="polite" data-point-layer={id} {@attach node => paintPointActions(node, label, reading)}></div>
    {/each}
</div>
<footer class="point-action">
    {#if forecast}
        <button type="button" class="panel-button primary" aria-disabled={forecastBlocked}
            onclick={() => { if (!forecastBlocked) forecast?.(); }}>Weather forecast and archive</button>
    {/if}
    <!-- A click with no pointer press came from the keyboard or a screen reader. -->
    <button type="button" class="point-stats" aria-label="Stats for nerds" aria-describedby={uid + '-zoom'} aria-pressed={statsOpen}
        onclick={event => onStats(event.detail === 0)}><span>Stats for nerds</span><span id={uid + '-zoom'}>{zoomLabel}</span></button>
</footer>
