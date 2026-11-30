<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    // The complete "Go to coordinates" control on a Peak page's map: the
    // trigger, the panel, the input and both feedback lines. The controller
    // (coordinate-search.ts) owns the query, the pin state and every message
    // to the map; this view owns focus, keyboard and open/closed state.
    // Styles live in coordinate-search.css; this component has no <style>.
    import { tick } from 'svelte';
    import { describeParse, parseCoordinates, PARSE_MESSAGES } from './coordinate-parse.ts';

    interface Props {
        readonly query: string;
        readonly showLabel?: boolean;
        readonly placeholder: string;
        readonly pinned: boolean;
        readonly summary: string | null;
        readonly mapReady: boolean;
        readonly closeOnSubmit?: boolean;
        readonly notice: string | null;
        readonly onQuery: (text: string) => void;
        readonly onSubmit: (point: { lat: number; lon: number }) => void;
        readonly onClear: () => void;
    }

    const { query, showLabel, placeholder, pinned, summary, mapReady, closeOnSubmit = false, notice, onQuery, onSubmit, onClear }: Props = $props();

    const uid = `bpb-search-${Math.random().toString(36).slice(2)}`;
    let open = $state(false);
    // A submit-time message that replaces the reading until the next edit.
    let submitted = $state<string | null>(null);
    let announcement = $state('');
    let root: HTMLDivElement | undefined;
    let trigger: HTMLButtonElement | undefined;
    let input: HTMLInputElement | undefined;

    const reading = $derived(describeParse(parseCoordinates(query)));
    const hint = $derived(submitted ?? notice ?? reading.text);
    const invalid = $derived(submitted !== null || reading.invalid);
    const label = $derived(pinned ? 'Go to coordinates, pin placed' : 'Go to coordinates');

    // Listeners attach to each element: host pages stop propagation, and a
    // delegated document listener would not survive that.
    const listen = (eventName: string, handler: (event: Event) => void, options?: AddEventListenerOptions) => (node: EventTarget) => {
        node.addEventListener(eventName, handler, options);
        return () => node.removeEventListener(eventName, handler, options);
    };

    const announce = (message: string) => {
        // Re-announce an identical message by clearing first.
        announcement = '';
        queueMicrotask(() => { announcement = message; });
    };
    const setOpen = (next: boolean, restoreFocus = false) => {
        if (open === next) return;
        open = next;
        if (open) {
            document.dispatchEvent(new CustomEvent('bpb-map-panel-open', { detail: 'search' }));
            void tick().then(() => { if (open) input?.focus({ preventScroll: true }); });
        } else {
            submitted = null;
            if (restoreFocus) trigger?.focus({ preventScroll: true });
        }
    };
    const submit = () => {
        const result = parseCoordinates(query);
        if (result.kind !== 'point') {
            // An empty input has no reading yet; say what is missing.
            submitted = result.kind === 'empty' ? PARSE_MESSAGES.pair : null;
            input?.focus({ preventScroll: true });
            announce(result.kind === 'empty' ? PARSE_MESSAGES.pair : result.message);
            return;
        }
        if (!mapReady) {
            submitted = 'Map is loading. Try again in a moment.';
            announce(submitted);
            return;
        }
        submitted = null;
        if (closeOnSubmit) setOpen(false, true);
        onSubmit({ lat: result.lat, lon: result.lon });
    };

    const handleTrigger = () => setOpen(!open);
    const handleInput = (event: Event) => {
        submitted = null;
        onQuery((event.currentTarget as HTMLInputElement).value);
    };
    const handleInputKey = (event: Event) => {
        const key = (event as KeyboardEvent).key;
        if (key !== 'Enter') return;
        // The map sits inside the page's ASP.NET form: never let Enter post it.
        event.preventDefault();
        submit();
    };
    const handleGo = (event: Event) => { event.preventDefault(); submit(); };
    const handleClear = (event: Event) => {
        event.preventDefault();
        onClear();
        input?.focus({ preventScroll: true });
    };
    const handleKeydown = (event: Event) => {
        if ((event as KeyboardEvent).key !== 'Escape' || !open) return;
        event.preventDefault(); event.stopPropagation();
        setOpen(false, true);
    };
    const handleOutside = (event: Event) => {
        if (open && root && !(event.target instanceof Node && root.contains(event.target))) setOpen(false);
    };
    const handlePanelOpen = (event: Event) => {
        const detail = (event as CustomEvent).detail;
        if (detail === 'overlays' || detail === 'map') setOpen(false);
    };

    // The input is controlled by the retained query.
    $effect(() => {
        if (input && input.value !== query) input.value = query;
    });

    $effect(() => {
        const removeOutside = listen('pointerdown', handleOutside, { capture: true })(document);
        const removePanel = listen('bpb-map-panel-open', handlePanelOpen)(document);
        // A page restored from the back/forward cache starts with it closed.
        const removeHide = listen('pagehide', () => setOpen(false))(window);
        return () => { removeOutside(); removePanel(); removeHide(); };
    });
</script>

<div class="bpb-search" bind:this={root} {@attach listen('keydown', handleKeydown)}>
    <button
        type="button"
        class="bpb-search-trigger"
        data-bpb-search-trigger
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${uid}-panel`}
        title="Go to coordinates"
        bind:this={trigger}
        {@attach listen('click', handleTrigger)}
    >
        <svg class="bpb-search-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="6.75" cy="6.75" r="4.25" fill="none" stroke="currentColor" stroke-width="1.6" />
            <path d="m10 10 3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        {#if showLabel}<span class="bpb-search-trigger-label">Go to coordinates</span>{/if}
        <span class="bpb-search-pinned" data-pinned={pinned} aria-hidden="true"></span>
    </button>
    <div
        class="bpb-search-panel"
        id={`${uid}-panel`}
        role="group"
        aria-label="Go to coordinates"
        data-bpb-map-panel
        hidden={!open}
    >
        <div class="bpb-search-row">
            <input
                class="bpb-search-input"
                type="text"
                form=""
                inputmode="text"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                aria-label="Coordinates"
                aria-describedby={`${uid}-hint`}
                aria-invalid={invalid}
                data-bpb-search-submit
                {placeholder}
                bind:this={input}
                {@attach listen('input', handleInput)}
                {@attach listen('keydown', handleInputKey)}
            />
            <button type="button" class="bpb-search-go" form="" data-bpb-search-submit {@attach listen('click', handleGo)}>Go</button>
        </div>
        <p class="bpb-search-hint" id={`${uid}-hint`} data-invalid={invalid}>{hint}</p>
        <div class="bpb-search-result">
            <span class="bpb-search-summary">{pinned ? summary ?? '' : ''}</span>
            {#if pinned}
                <button type="button" class="bpb-search-clear" form="" {@attach listen('click', handleClear)}>Clear pin</button>
            {/if}
        </div>
        <span class="bpb-search-live" role="status" aria-live="polite">{announcement}</span>
    </div>
</div>
