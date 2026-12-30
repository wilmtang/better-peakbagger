// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// The sport list inside the Strava heatmap's settings, on every map. It shows
// the owner's choice and reports the next one. It works like the land types.
import { stravaSwatch } from './strava-heatmap.ts';
import { STRAVA_GROUPS, STRAVA_SPORT_LIMIT, readStravaSports, stravaGroup, stravaGroupPicks, stravaPickBlocked, toggleStravaSport } from './strava-sports.ts';

const STRAVA_LIMIT_NOTE = `Up to ${STRAVA_SPORT_LIMIT} at once. Untick one to add another.`;
export interface StravaPickerState {
    selected: unknown;
    disabled: boolean;
    /** Tile sets missing somewhere in view. */
    failed?: readonly string[];
}

export function createStravaPicker(doc: Document, onChange: (sports: string[]) => void) {
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
        const element = doc.createElement(tag); if (className) element.className = className; if (text) element.textContent = text; return element;
    };
    const element = node('fieldset', 'bpb-layers-land-types bpb-sports');
    const head = node('div', 'bpb-sports-head', 'Sports'), count = node('span'); head.setAttribute('aria-hidden', 'true'); head.append(count);
    element.append(node('legend', 'bpb-layers-live', `Sports, up to ${STRAVA_SPORT_LIMIT} at once`), head);
    // Says why a blocked sport cannot be ticked, whatever the overlay is saying.
    const uid = `bpb-sports-${Math.random().toString(36).slice(2)}`, limit = node('span', '', STRAVA_LIMIT_NOTE); limit.id = `${uid}-limit`; limit.hidden = true;
    element.append(limit);
    let selected: string[] = [];
    const boxes: { box: HTMLInputElement; id: string; note?: HTMLElement }[] = [], only: HTMLButtonElement[] = [];
    const check = (id: string, label: string, note?: HTMLElement) => {
        const box = node('input'); box.type = 'checkbox'; box.setAttribute('form', ''); box.setAttribute('aria-label', label); box.dataset.sport = id;
        // A blocked box stays in the tab order, so its reason can be read.
        box.addEventListener('click', event => { if (box.getAttribute('aria-disabled') === 'true') event.preventDefault(); });
        box.addEventListener('change', () => onChange(toggleStravaSport(id, selected)));
        boxes.push({ box, id, note });
        return box;
    };
    const rows = STRAVA_GROUPS.map((group, index) => {
        const { id, name, sports } = group, words = sports.length ? `${name.toLowerCase()} sports` : name.toLowerCase();
        const row = node('div', 'bpb-layers-land-type'), label = node('label'), swatch = node('i'), note = node('span', 'bpb-sports-note');
        note.id = `${uid}-note-${index}`;
        swatch.style.background = stravaSwatch(group); swatch.setAttribute('aria-hidden', 'true');
        const text = node('span', 'bpb-sports-name', name);
        const box = check(id, name, note);
        label.append(box, swatch, text, note);
        const pick = node('button', 'bpb-layers-land-only', 'Only'); pick.type = 'button'; pick.setAttribute('aria-label', `Show only ${words}`);
        pick.addEventListener('click', () => onChange([id])); only.push(pick);
        row.append(label, pick); element.append(row);
        if (!sports.length) { row.append(node('span', 'bpb-sports-more')); return { group, row, note, box, pick }; }
        const more = node('button', 'bpb-sports-more'), list = node('div', 'bpb-sports-list');
        more.type = 'button'; more.setAttribute('aria-label', `Show ${words}`); more.setAttribute('aria-expanded', 'false');
        const arrow = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        for (const [key, value] of Object.entries({ viewBox: '0 0 12 12', 'aria-hidden': 'true', focusable: 'false' })) arrow.setAttribute(key, value);
        for (const [key, value] of Object.entries({ d: 'm2 4 4 4 4-4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(key, value);
        arrow.append(path); more.append(arrow);
        list.id = `${uid}-list-${index}`; more.setAttribute('aria-controls', list.id);
        list.setAttribute('role', 'group'); list.setAttribute('aria-label', `${name} sports`); list.hidden = true;
        for (const sport of [{ id, label: `All ${words}` }, ...sports]) {
            const item = node('div', 'bpb-layers-land-type'), itemLabel = node('label');
            itemLabel.append(check(sport.id, sport.label), node('span', 'bpb-sports-name', sport.label)); item.append(itemLabel); list.append(item);
        }
        more.addEventListener('click', () => { list.hidden = !list.hidden; more.setAttribute('aria-expanded', String(!list.hidden)); more.setAttribute('aria-label', `${list.hidden ? 'Show' : 'Hide'} ${words}`); });
        row.append(more); element.append(list);
        return { group, row, note, box, pick };
    });
    return {
        element,
        update({ selected: next, disabled, failed = [] }: StravaPickerState) {
            selected = readStravaSports(next);
            count.textContent = `${selected.length} on, up to ${STRAVA_SPORT_LIMIT}`;
            for (const { box, id, note } of boxes) {
                const picks = stravaGroupPicks(stravaGroup(id)!, selected), blocked = !disabled && stravaPickBlocked(id, selected);
                box.checked = selected.includes(id); box.indeterminate = !!note && picks.picked > 0; box.disabled = disabled;
                box.setAttribute('aria-disabled', String(blocked));
                box.setAttribute('aria-describedby', [note?.id, blocked && limit.id].filter(Boolean).join(' '));
            }
            for (const button of only) button.disabled = disabled;
            for (const { group, row, note, box, pick } of rows) {
                const { picked } = stravaGroupPicks(group, selected), missing = !disabled && failed.some(id => stravaGroup(id) === group);
                row.dataset.failed = String(missing);
                note.textContent = missing ? 'Didn’t load' : picked ? `${picked} picked` : '';
                // The note takes the place of Only, so the row keeps its size.
                if (missing && doc.activeElement === pick) box.focus({ preventScroll: true });
                pick.hidden = missing;
            }
        },
    };
}
export type StravaPicker = ReturnType<typeof createStravaPicker>;

/** What the overlay says when nothing is wrong and no more sports fit. */
export const stravaLimitNote = (selected: readonly string[]) => selected.length >= STRAVA_SPORT_LIMIT ? STRAVA_LIMIT_NOTE : '';
