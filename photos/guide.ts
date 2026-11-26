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

// The editor's Guide tab navigates in place, so the guide's Editor and Library
// tabs must lead back to the editor this tab came from. That editor's address
// carries its context — the report it will insert into, the library photo it is
// editing — and a bare photos.html would silently drop it. Extension pages send
// no referrer, so photos.js records its query in this tab's sessionStorage under
// the same key; only a query string is accepted, never a path or another page.
const EDITOR_RETURN_KEY = 'bpb-photo-editor-return';
let editorQuery: string | null = null;
try {
    editorQuery = sessionStorage.getItem(EDITOR_RETURN_KEY);
} catch { /* Storage unavailable: the tabs keep their plain addresses. */ }
if (editorQuery?.startsWith('?')) {
    for (const tab of document.querySelectorAll<HTMLAnchorElement>('.view-tabs a[href^="photos.html"]')) {
        const target = new URL(`photos.html${editorQuery}`, location.href);
        const mode = new URL(tab.href).searchParams.get('mode');
        if (mode) target.searchParams.set('mode', mode);
        else target.searchParams.delete('mode');
        tab.href = target.href;
    }
}
