// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { LayerReading } from './map-layer-inspection.ts';

/** A tooltip naming where a link leads. */
export const opensIn = (href: string) => `Opens ${new URL(href).hostname} in a new tab`;

const painted = new WeakMap<HTMLElement, string>();

/** Paints places to go for one point: the location menu and the standalone
 *  readout show the same links. A null answer is still loading. The same answer
 *  keeps its elements, so a map update cannot swallow a click or be read aloud. */
export function paintPointActions(host: HTMLElement, label: string, answer: LayerReading | null) {
    const key = JSON.stringify([label, answer]);
    if (painted.get(host) === key) return;
    painted.set(host, key);
    const doc = host.ownerDocument;
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
        const node = doc.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
    };
    const items = (answer?.links || []).map(link => {
        const anchor = element('a', 'bpb-map-location-link'); anchor.href = link.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
        anchor.title = opensIn(link.href);
        anchor.setAttribute('aria-label', `${link.title}: ${link.name}, ${link.detail.replace(/\.$/, '')}${link.source ? `, ${link.source}` : ''}. Opens in a new tab.`);
        const title = element('span', 'bpb-map-location-link-title', link.title), arrow = element('span', '', '↗'); arrow.setAttribute('aria-hidden', 'true'); title.append(arrow);
        const detail = element('span', 'bpb-map-location-link-detail');
        if (link.color) { const swatch = element('i'); swatch.style.backgroundColor = link.color; swatch.setAttribute('aria-hidden', 'true'); detail.append(swatch); }
        detail.append(element('span', '', link.detail));
        anchor.append(title, element('span', 'bpb-map-location-link-name', link.name), detail);
        if (link.source) anchor.append(element('span', 'bpb-map-location-link-source', link.source));
        return anchor;
    });
    // Once a loading answer has reserved its space, a shorter one keeps it.
    if (!answer) host.dataset.held = '';
    host.dataset.state = answer ? items.length ? 'links' : 'none' : 'loading';
    // A forecast that changes under the reader keeps their place.
    const links = Array.from(host.querySelectorAll('a')), index = links.findIndex(link => link === doc.activeElement), href = links[index]?.href;
    host.replaceChildren(...items.length ? items : [element('p', '', answer ? answer.value : `Loading ${label.toLowerCase()}…`)]);
    if (href) (items.find(item => item.href === href) ?? items[index] ?? items[0])?.focus({ preventScroll: true });
}
