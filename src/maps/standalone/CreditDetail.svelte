<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    // A long provider list stays on one line until the user expands it, as
    // Esri's own attribution does, so it never pushes the map controls away.
    // Keyed by the credit's text, so a basemap change starts collapsed.
    interface Props { text: string }
    const { text }: Props = $props();
    let open = $state(false), clipped = $state(false);
    const measure = (node: HTMLElement) => {
        const update = () => { clipped = open || node.scrollWidth > node.clientWidth + 1; };
        const observer = new ResizeObserver(update);
        observer.observe(node); update();
        return () => observer.disconnect();
    };
</script>

<span id="map-credit-detail" class="map-credit-detail" class:open {@attach measure}>{text}</span>
{#if clipped}<button type="button" class="map-credit-toggle" aria-controls="map-credit-detail" aria-expanded={open}
    aria-label={open ? 'Less map sources' : 'More map sources'} onclick={() => { open = !open; }}>{open ? 'Less' : 'More'}</button>{/if}
