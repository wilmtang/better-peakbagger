<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { coordinateLabel } from './peak-map-state.ts';
    import { placeKinds, type PlaceHit } from './place-search-model.ts';
    import type { PlaceSearchController, PlaceSearchState } from './place-search.ts';
    import { focusTargets } from './peak-map-focus.ts';

    interface Props {
        search: PlaceSearchController;
        open: boolean;
        areaAvailable: boolean;
        pinSummary: string | null;
        onClose: () => void;
        onSelect: (hit: PlaceHit) => void;
        onScope: (useArea: boolean) => void;
        onClearPin: () => void;
    }

    const { search, open, areaAvailable, pinSummary, onClose, onSelect, onScope, onClearPin }: Props = $props();
    const uid = $props.id();
    const focus = focusTargets();
    let view = $state<PlaceSearchState>();
    let field: HTMLInputElement;
    let list: HTMLDivElement;
    let body: HTMLDivElement;
    let typed = $state('');
    let editing = $state(false);
    let expanded = $state(true);
    let active = $state<string | null>(null);
    const readScroll = () => ({ list: list.scrollTop, body: body.scrollTop });
    let savedScroll = { list: 0, body: 0 };
    let recoveringFocus = $state(false);
    let recoverFrom: HTMLButtonElement | null = null;

    onMount(() => search.subscribe(next => {
        view = next;
        if (!editing) typed = next.text;
        if (active && !next.hits.some(hit => hit.key === active)) active = null;
        // A retry can stay focused while waiting, even when its final view
        // removes the action. Transfer focus only in that case.
        if (recoveringFocus && (next.online === 'ready' || next.online === 'retired')) {
            const wasFocused = document.activeElement === recoverFrom;
            recoveringFocus = false;
            if (wasFocused) void tick().then(() => field.focus({ preventScroll: true }));
        }
    }));

    const results = $derived(view?.hits ?? []);
    // Until composition ends the controller still describes the previous query.
    const listOpen = $derived(!editing && expanded && results.length > 0);
    const guidance = $derived(view?.needsScope && !areaAvailable ? 'Add a region, such as Lakes, WA.' : view?.guidance);
    const ready = $derived(view?.online === 'ready' || view?.bundled === 'ready');
    const feedback = $derived(editing ? null : guidance ?? (
        view?.bundled === 'failed' ? 'Place data unavailable. Reopen search to retry.'
            : view?.bundled === 'pending' ? 'Searching places…'
            : view?.online === 'pending' ? 'Searching for more places…'
            : view?.online === 'limited' ? 'Online search is busy.'
            : view?.online === 'failed' || view?.online === 'retired' ? 'Online search unavailable.'
            : ready && view?.truncated ? areaAvailable && !view.scoped
                ? 'More matches found. Search this area or add a region.' : 'More matches found. Refine the name or region.'
            : ready && !results.length && view?.localState !== 'loading'
                ? view?.scoped ? 'No matches in this area.' : 'No matches found.'
                : view?.localState === 'loading' && typed ? 'Loading bundled summits…'
                : view?.localState === 'failed' ? 'Bundled summits unavailable.'
                    : typed && !results.length && !view?.bundled && !view?.offerOnline && !view?.consent ? 'No matching summits. Coordinates also work.'
                        : null
    ));

    $effect(() => {
        if (!open) return;
        expanded = true;
        void tick().then(() => {
            if (!open) return;
            field.focus({ preventScroll: true });
            list.scrollTop = savedScroll.list;
            body.scrollTop = savedScroll.body;
        });
    });

    function choose(hit: PlaceHit) {
        active = hit.key;
        search.freezeOrder();
        savedScroll = readScroll();
        onSelect(hit);
    }

    function dismiss() {
        savedScroll = readScroll();
        onClose();
    }

    function resetScroll() {
        savedScroll = { list: 0, body: 0 };
        list.scrollTop = 0;
        body.scrollTop = 0;
    }

    function replace(text: string) {
        typed = text;
        active = null;
        expanded = true;
        resetScroll();
        search.query(text);
    }

    function changeScope(useArea: boolean) {
        active = null; expanded = true; resetScroll();
        onScope(useArea);
        field.focus({ preventScroll: true });
    }

    function highlight(index: number) {
        if (!results.length) return;
        active = results[index].key;
        search.freezeOrder();
        expanded = true;
        void tick().then(() => {
            if (!open || !active) return;
            const row = document.getElementById(uid + '-option-' + active);
            if (!row) return;
            // The list can be visible inside its own scrollport and still be
            // clipped by the search body. Reveal the row inside both, starting
            // with its name when the available space is especially short.
            for (const scroller of [list, body]) {
                const top = scroller.getBoundingClientRect().top + scroller.clientTop;
                const rect = row.getBoundingClientRect();
                if (rect.top < top || rect.height > scroller.clientHeight) scroller.scrollTop += rect.top - top;
                else if (rect.bottom > top + scroller.clientHeight) scroller.scrollTop += rect.bottom - top - scroller.clientHeight;
            }
        });
    }

    function onFieldKey(event: KeyboardEvent) {
        if (editing || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const index = results.findIndex(hit => hit.key === active);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!results.length) return;
            event.preventDefault();
            const forward = event.key === 'ArrowDown';
            highlight(!listOpen || index < 0 ? forward ? 0 : results.length - 1
                : Math.max(0, Math.min(results.length - 1, index + (forward ? 1 : -1))));
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (listOpen && index >= 0) { choose(results[index]); return; }
            if (search.submitShort()) return;
            const first = results[0];
            if (first?.kind === 'coordinate' || first && first.match < 2 && results.filter(hit => hit.match < 2).length === 1) choose(first);
            else highlight(0);
        }
    }

    function onPanelKey(event: KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.stopPropagation();
        if (editing || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (event.target === field && listOpen) {
            savedScroll = readScroll(); expanded = false; active = null;
        } else dismiss();
    }

    function listenForEscape(panel: HTMLElement) {
        panel.addEventListener('keydown', onPanelKey);
        return () => panel.removeEventListener('keydown', onPanelKey);
    }

    function subtitle(hit: PlaceHit) {
        if (hit.kind === 'coordinate') return (hit.swapped ? 'Longitude first · ' : '') + coordinateLabel(hit.point.lat, hit.point.lon);
        const identical = results.filter(other => other.kind !== 'coordinate' && other.name === hit.name
            && other.kind === hit.kind && other.locality === hit.locality).length > 1;
        return [placeKinds[hit.kind], hit.locality, identical ? coordinateLabel(hit.point.lat, hit.point.lon) : null].filter(Boolean).join(' · ');
    }

    function retry(event: MouseEvent) {
        if (!view?.canRetry || !event.isTrusted) return;
        recoveringFocus = true; recoverFrom = event.currentTarget as HTMLButtonElement;
        search.retry();
    }
</script>

<section id="place-search-panel" class="place-search-panel" data-place-search-panel hidden={!open}
    aria-label="Search places or coordinates" {@attach listenForEscape} {@attach focus.register('searchPanel')}>
    <div class="place-search-toolbar">
        <div class="place-search-field">
            <input type="text" class="place-search-input" role="combobox" aria-label="Search places or coordinates"
                aria-autocomplete="list" aria-busy={view?.bundled === 'pending'} aria-controls={uid + '-results'} aria-expanded={listOpen}
                aria-activedescendant={listOpen && active ? uid + '-option-' + active : undefined}
                autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2048"
                enterkeyhint="search" placeholder="Search places or coordinates" value={typed}
                bind:this={field} onkeydown={onFieldKey}
                oncompositionstart={() => { editing = true; search.composition(); }}
                oncompositionend={event => { editing = false; replace(event.currentTarget.value); }}
                oninput={event => {
                    if (editing || event instanceof InputEvent && event.isComposing) typed = event.currentTarget.value;
                    else replace(event.currentTarget.value);
                }} />
            <button type="button" class="place-search-clear" aria-label="Clear search" hidden={!typed}
                onclick={() => { replace(''); field.focus({ preventScroll: true }); }}>×</button>
        </div>
        <button type="button" class="map-button place-search-done" aria-label="Done with search" onclick={dismiss}>Done</button>
    </div>
    <div class="place-search-body" bind:this={body}>
        {#if areaAvailable || view?.scoped}
            <div class="place-search-scope">
                {#if view?.scoped}
                    <span>In selected area</span>
                    <button type="button" class="map-button" aria-disabled={!areaAvailable} onclick={() => { if (areaAvailable) changeScope(true); }}>Update area</button>
                    <button type="button" class="map-button" onclick={() => changeScope(false)}>Search anywhere</button>
                {:else}
                    <button type="button" class="map-button" onclick={() => changeScope(true)}>Search this area</button>
                {/if}
            </div>
        {/if}
        <div id={uid + '-results'} class="place-search-list" role="listbox" aria-label="Place suggestions"
            hidden={!listOpen} bind:this={list}>
            {#each results as hit (hit.key)}
                <button type="button" role="option" class="place-search-option" id={uid + '-option-' + hit.key}
                    aria-selected={hit.key === active} tabindex="-1" onclick={() => choose(hit)}
                    onpointerdown={event => { if (event.pointerType === 'mouse') event.preventDefault(); }}>
                    <strong>{hit.name}</strong><small>{subtitle(hit)}</small>
                </button>
            {/each}
        </div>
        {#if !editing && view?.offerOnline}
            <p class="place-search-consent">Sends typed names, and the map area when you search this area, to Better Peakbagger while this page is open.</p>
            <button type="button" class="map-button" onclick={event => {
                if (!event.isTrusted) return;
                search.enable();
                field.focus({ preventScroll: true });
            }}>Search online</button>
        {:else if view?.consent}
            <div class="place-search-online">
                <button type="button" class="map-button" onclick={() => { search.disable(); field.focus({ preventScroll: true }); }}>Turn off online search</button>
                {#if !editing && (view.online === 'failed' || view.online === 'limited' || recoveringFocus && view.online === 'pending')}
                    <button type="button" class="map-button" aria-disabled={!view.canRetry} onclick={retry}>Retry</button>
                {/if}
            </div>
        {/if}
        <p class="place-search-status" role="status">{feedback ?? ''}</p>
        {#if pinSummary}
            <div class="place-search-pin"><span>{pinSummary}</span>
                <button type="button" class="map-button" onclick={() => { onClearPin(); field.focus({ preventScroll: true }); }}>Clear pin</button>
            </div>
        {/if}
    </div>
</section>
