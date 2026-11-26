// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — the photo guide's symbol legend.
//
// The legend is painted from photo-renderer rather than drawn into the page, so
// the symbol a climber is taught here is the same one the export paints. The
// rest of the guide is static markup; only the glyphs come from code.

import { photoRenderer as Renderer } from '../src/photos/photo-renderer.ts';
import { initSectionNav } from '../src/ui/section-nav.ts';

for (const slot of document.querySelectorAll<HTMLElement>('[data-symbol]')) {
    const parsed = new DOMParser().parseFromString(
        Renderer.markerSymbolSvg(slot.dataset.symbol ?? '', { size: 34 }),
        'image/svg+xml',
    );
    slot.replaceChildren(document.importNode(parsed.documentElement, true));
}

// The contents list is the settings page's sidebar, so it gets the same shared
// scroll-spy: native anchors already scroll and deep-link, and this only tracks
// which section is being read.
initSectionNav();

// The editor shows this page as its own Guide view, in a frame. There the
// page's own view tabs would duplicate the editor's, and a link that navigated
// the frame would strand the reader inside it, so links that leave the guide
// open in a new tab and the editor's topo keeps its place.
if (window.top !== window && new URL(location.href).searchParams.has('embedded')) {
    document.documentElement.classList.add('guide-embedded');
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]:not([href^="#"])')) {
        link.target = '_blank';
        if (!link.relList.contains('noopener')) link.relList.add('noopener');
    }
}
