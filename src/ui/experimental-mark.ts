// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How an experimental feature shows that it is one. The feature's category in
// src/settings/experimental-features.ts picks the mark, so features of one kind
// always look alike and a graduated feature loses its mark with its entry.
// Styles are in experimental-mark.css, which every page using this must load.
import {
    EXPERIMENTAL_FEATURES, experimentalFeatureSummary, type ExperimentalCategory, type ExperimentalFeatureId,
} from '../settings/experimental-features.ts';

/** The browser's own tooltip for a flask, which has to explain itself. */
export const EXPERIMENTAL_HINT = 'Experimental: may change or be removed';

const icon = (doc: Document, box: number, paths: readonly Record<string, string>[]): SVGSVGElement => {
    const make = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string>) => {
        const node = doc.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
        return node;
    };
    const svg = make('svg', { viewBox: `0 0 ${box} ${box}`, fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' });
    svg.append(...paths.map(attributes => make('path', attributes)));
    return svg;
};
const flask = (doc: Document, className: string): HTMLSpanElement => {
    const node = doc.createElement('span');
    node.className = className;
    node.append(icon(doc, 12, [
        { d: 'M4.2 1.2h3.6M4.9 1.2v3.1L2 9.4a.9.9 0 0 0 .8 1.4h6.4a.9.9 0 0 0 .8-1.4L7.1 4.3V1.2', 'stroke-width': '1.2' },
        { d: 'M3.6 7.4h4.8l1.3 2.3a.5.5 0 0 1-.5.7H2.8a.5.5 0 0 1-.5-.7z', fill: 'currentColor', stroke: 'none' },
    ]));
    return node;
};

/** The flask with its word, for the title of anything belonging to a feature.
 *  The ID makes a graduated feature's leftover labels fail to compile. */
export function createExperimentalLabel(doc: Document, id: ExperimentalFeatureId): HTMLSpanElement {
    const label = flask(doc, 'bpb-experimental');
    label.dataset.feature = id;
    label.append('Experimental'); label.title = EXPERIMENTAL_HINT;
    return label;
}

// Adding a category fails to compile until it has a mark here.
const MARKS: Record<ExperimentalCategory, (host: HTMLElement, id: ExperimentalFeatureId) => void> = {
    // host: the card's title.
    card(host, id) { host.append(createExperimentalLabel(host.ownerDocument, id)); },
    // host: the icon button which opens the page. It has no room for a word.
    page(host) {
        const name = host.getAttribute('aria-label') ?? '';
        host.classList.add('bpb-experimental-host');
        host.append(flask(host.ownerDocument, 'bpb-experimental-corner'));
        host.setAttribute('aria-label', `${name}, experimental`);
        // The whole button, flask included, shows one tooltip. Its description
        // keeps screen readers from hearing the name again.
        host.setAttribute('aria-description', 'May change or be removed');
        host.title = `${name}. ${EXPERIMENTAL_HINT}`;
    },
    // host: the layer's name in its row.
    mapLayer(host) {
        const mark = flask(host.ownerDocument, 'bpb-experimental-inline');
        mark.title = EXPERIMENTAL_HINT; mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', 'Experimental');
        // The flask wraps with the name's last word, never alone onto its own line.
        const name = host.firstChild as Text, end = host.ownerDocument.createElement('span');
        end.className = 'bpb-experimental-end';
        end.append(name.splitText(name.data.lastIndexOf(' ') + 1), mark); host.append(end);
    },
};

/** What a screen reader calls an overlay whose row can only show the flask. */
export const experimentalLayerName = (label: string, id: ExperimentalFeatureId | undefined): string => id ? `${label}, experimental` : label;

/** Marks a feature's own place in the interface. Call once per host. */
export const markExperimental = (host: HTMLElement, id: ExperimentalFeatureId): void => MARKS[EXPERIMENTAL_FEATURES[id].category](host, id);

let infoCount = 0;
const createInfo = (doc: Document, ids: readonly ExperimentalFeatureId[]): HTMLSpanElement => {
    const names = ids.map(id => EXPERIMENTAL_FEATURES[id].name), key = `bpb-experimental-info-${ids.join('-')}-${++infoCount}`;
    const wrap = doc.createElement('span'), button = doc.createElement('button'), popover = doc.createElement('div');
    // Content scripts bundle this file separately but share the page's IDs, and
    // a page can hold one menu per map.
    wrap.className = 'bpb-experimental-info';
    button.type = 'button'; button.setAttribute('popovertarget', key);
    button.setAttribute('aria-label', `Feature details: ${names.join(', ')}`); button.title = 'Feature details';
    button.append(icon(doc, 24, [{ d: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5.5M12 7.6v.1', 'stroke-width': '1.8' }]));
    popover.id = key; popover.setAttribute('popover', ''); popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Feature details'); popover.tabIndex = -1; popover.setAttribute('autofocus', '');
    for (const id of ids) {
        const feature = EXPERIMENTAL_FEATURES[id];
        const title = doc.createElement('strong'), summary = doc.createElement('p'), entry = doc.createElement('pre');
        title.textContent = feature.name;
        summary.textContent = `Store installs: ${experimentalFeatureSummary(feature)}`;
        entry.textContent = JSON.stringify({ id, ...feature }, null, 2);
        popover.append(title, summary, entry);
    }
    // Browsers without anchor positioning center the popover.
    button.style.setProperty('anchor-name', `--${key}`); popover.style.setProperty('position-anchor', `--${key}`);
    // One press closes this, not the menu, card or 3D map around it.
    wrap.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !popover.matches(':popover-open')) return;
        event.preventDefault(); event.stopPropagation(); popover.hidePopover();
    });
    wrap.append(button, popover);
    return wrap;
};

/** The registry entries behind a mark, on development installs only. Returns
 *  the switch; a store install never gets the button. Never put the host inside
 *  another button or a label. */
export function mountExperimentalInfo(host: HTMLElement, ids: readonly ExperimentalFeatureId[]): (developmentInstall: boolean) => void {
    let info: HTMLSpanElement | null = null;
    return developmentInstall => {
        if (developmentInstall === !!info) return;
        if (info) { info.remove(); info = null; } else host.append(info = createInfo(host.ownerDocument, ids));
    };
}

/** The last line of an overlay's settings. It spells out the row's flask for
 *  people who cannot hover, and holds the development details. */
export function mountExperimentalLayerNote(settings: HTMLElement, id: ExperimentalFeatureId): (developmentInstall: boolean) => void {
    const doc = settings.ownerDocument, note = doc.createElement('div'), label = createExperimentalLabel(doc, id), meaning = doc.createElement('p');
    label.removeAttribute('title'); meaning.textContent = 'May change or be removed.';
    note.className = 'bpb-experimental-note'; note.append(label, meaning);
    settings.append(note);
    return mountExperimentalInfo(note, [id]);
}
