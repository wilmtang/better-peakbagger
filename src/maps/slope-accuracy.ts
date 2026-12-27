// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SLOPE_PROVIDERS } from './map-overlay-providers.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';

// One comparison for Settings, native maps, the 3D host and standalone
// controls. The ranges span the fixed sites in scripts/measure-slope-lidar.mts.
// They are not an estimate for the view on screen or for another place.
export const SLOPE_TRADEOFF = 'Where the U.S. has 1 m lidar, USGS is more accurate up close. AWS loads new areas faster.';
type ZoomRow = { label: string; from: number; to: number; aws: string; usgs: string };
const row = (label: string, from: number, to: number, aws: string, usgs: string): ZoomRow => ({ label, from, to, aws, usgs });
export const SLOPE_COMPARISON: readonly { name: string; rows: readonly ZoomRow[] }[] = [
    { name: 'Steep terrain missed', rows: [
        row('14 and closer', 14, Infinity, '7–30%', '0–3%'), row('13', 13, 13, '12–21%', '1–17%'), row('12', 12, 12, '11–17%', '6–10%')] },
    { name: 'Gentler terrain shaded as steep', rows: [
        row('14 and closer', 14, Infinity, '3–55%', '0–6%'), row('13', 13, 13, '11–18%', '5–21%'), row('12', 12, 12, '13–15%', '18–21%')] },
];
const NOTES = [
    'Steep means 30° or more. Up close means zoom 14 or closer. Ranges span the places we sampled in December 2026: six up close and two each at zooms 13 and 12.',
    'Up close, the lidar is usually the same survey USGS shows, which favors USGS. Against a separate survey at Mount Washington, USGS missed 3% of steep terrain and AWS missed 23%.',
    'Results were mixed at zooms 12 and 13. We haven’t tested places without 1 m lidar or outside the U.S.',
];

const builder = (doc: Document) => <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
};

// Slope tiles use the zoom rounded to a whole number, so the marked row does too.
export function createSlopeComparison(doc: Document) {
    const node = builder(doc);
    const element = node('div', '', 'bpb-slope-comparison'), table = node('table');
    const head = node('thead'), header = node('tr');
    for (const text of ['Map zoom', 'AWS', 'USGS']) { const cell = node('th', text); cell.scope = 'col'; header.append(cell); }
    head.append(header);
    table.append(node('caption', 'Shading compared with lidar in U.S. mountains. Lower is better.'), head);
    const marks: { item: ZoomRow; line: HTMLTableRowElement; tag: HTMLSpanElement }[] = [];
    for (const group of SLOPE_COMPARISON) {
        const body = node('tbody'), title = node('tr'), name = node('th', group.name);
        name.colSpan = 3; name.scope = 'rowgroup'; title.append(name); body.append(title);
        for (const item of group.rows) {
            const line = node('tr'), label = node('th', item.label), tag = node('span', 'This map', 'bpb-slope-current');
            label.scope = 'row'; tag.hidden = true; label.append(' ', tag);
            line.append(label, node('td', item.aws), node('td', item.usgs));
            body.append(line); marks.push({ item, line, tag });
        }
        table.append(body);
    }
    element.append(table, ...NOTES.map(text => node('p', text)));
    return { element, mark(zoom: number | undefined) {
        const level = typeof zoom === 'number' ? Math.round(zoom) : NaN;
        for (const { item, line, tag } of marks) {
            const current = level >= item.from && level <= item.to;
            line.dataset.current = String(current); tag.hidden = !current;
        }
    } };
}

export function mountSlopeAccuracy(host: HTMLElement, readZoom: () => number | undefined = () => undefined) {
    const doc = host.ownerDocument, node = builder(doc);
    const button = node('button', 'Accuracy', 'bpb-slope-accuracy');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'dialog');
    const dialog = node('dialog', '', 'bpb-slope-info');
    const title = node('strong', 'Slope accuracy');
    title.id = 'bpb-slope-title-' + Math.random().toString(36).slice(2);
    dialog.setAttribute('aria-labelledby', title.id);
    const done = node('button', 'Done');
    done.type = 'button';
    const header = node('header'), zoom = node('p', '', 'bpb-slope-zoom'), comparison = createSlopeComparison(doc);
    header.append(title, done);
    dialog.append(header, node('p', SLOPE_TRADEOFF), zoom, comparison.element,
        node('p', 'Zooming past 15 adds no detail. Neither source predicts avalanches.'));
    button.addEventListener('click', () => {
        // The map cannot move under a modal dialog, so one reading is enough.
        const current = readZoom(), known = typeof current === 'number' && Number.isFinite(current);
        zoom.textContent = known ? `Map zoom ${current.toFixed(2)}` : ''; zoom.hidden = !known;
        comparison.mark(known ? current : undefined);
        dialog.showModal();
    });
    done.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => {
        // Keep Escape inside this dialog, away from the panel and 3D exit handlers.
        if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
        if (button.isConnected && !dialog.open) button.focus({preventScroll:true});
    });
    host.append(button, dialog);
    return () => { if (dialog.open) dialog.close(); button.remove(); dialog.remove(); };
}

// The confirmed provider with a link to change it. Both names hold the space so
// a switch never moves the link.
export function createSlopeSourceRow(doc: Document) {
    const node = builder(doc);
    const element = node('div', '', 'bpb-slope-source'), names = node('span', '', 'bpb-slope-provider');
    const labels = Schema.SLOPE_SOURCES.map(source => {
        const label = node('span', SLOPE_PROVIDERS[source].name);
        names.append(label); return { source, label };
    });
    const link = node('a', 'Change source');
    link.dataset.bpbMapSettings = ''; link.target = '_blank'; link.rel = 'noopener noreferrer';
    element.append(names, link);
    const update = (source: SlopeProvider | null, url?: string) => {
        for (const item of labels) {
            const shown = item.source === source;
            item.label.dataset.shown = String(shown);
            if (shown) item.label.removeAttribute('aria-hidden'); else item.label.setAttribute('aria-hidden', 'true');
        }
        if (url && link.href !== url) link.href = url;
    };
    update(null);
    return { element, update };
}
