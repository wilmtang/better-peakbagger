// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { CELL_CARRIERS } from './cell-coverage.ts';
import { STRAVA_GROUPS } from './strava-sports.ts';
import { EXPERIMENTAL_LAYERS } from '../settings/experimental-features.ts';

/** What an overlay shows, for people who search by content, not by its name. */
export interface OverlayWord { text: string; off?: boolean; }

const WORDS: Record<string, readonly string[]> = {
    snotel: ['Snow', 'Snowpack', 'Weather station', 'NRCS'],
    wildfire: ['Fire', 'Incident', 'NIFC'],
    slope: ['Steepness', 'Avalanche terrain'],
    snow: ['Snowpack', 'NOAA'],
    avalanche: ['Danger', 'NWAC', 'CAIC'],
    sentinel: ['Satellite', 'Imagery'],
    land: ['Camping', 'Ownership'],
    cell: ['4G', 'LTE', 'Signal', 'Phone', 'FCC'],
    strava: ['Popular routes', 'Activities'],
};
// Land types, carriers and sports can be off on their own, and a search for one
// has to say so.
const LAND: readonly (readonly [type: string, ...words: string[]])[] = [
    ['BLM', 'BLM'], ['USFS', 'USFS', 'Forest Service', 'National forest'], ['FED', 'Federal'], ['STAT', 'State'], ['LOC', 'Local'],
    ['TRIB', 'Tribal'], ['CROWN', 'Crown'], ['FIRST_NATIONS', 'First Nations'],
];
export interface OverlayChoices { landTypes?: readonly string[]; carriers?: readonly string[]; stravaSports?: readonly string[]; }
const part = (text: string, on: boolean): OverlayWord => on ? { text } : { text, off: true };
export const overlayWords = (id: string, { landTypes = [], carriers = [], stravaSports = [] }: OverlayChoices = {}): OverlayWord[] => [
    ...id === 'land' ? LAND.flatMap(([type, ...words]) => words.map(text => part(text, landTypes.includes(type)))) : [],
    ...id === 'cell' ? CELL_CARRIERS.map(carrier => part(carrier.label, carriers.includes(carrier.id))) : [],
    ...id === 'strava' ? STRAVA_GROUPS.flatMap(group => {
        const all = stravaSports.includes(group.id), any = group.sports.some(sport => stravaSports.includes(sport.id));
        return [part(group.name, all || any), ...group.sports.map(sport => part(sport.label, all || stravaSports.includes(sport.id)))];
    }) : [],
    ...(WORDS[id] ?? []).map(text => ({ text })),
    ...EXPERIMENTAL_LAYERS[id] ? [{ text: 'Experimental' }] : [],
];

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Null when nothing matches. `word` is set when the name alone does not explain the match. */
export function matchOverlay(name: string, words: readonly OverlayWord[], query: string): { word?: OverlayWord } | null {
    const wanted = fold(query);
    if (!wanted || fold(name).includes(wanted)) return {};
    // Content words match from the start of a word: "now" is not a search for snow.
    const word = words.find(({ text }) => ` ${fold(text)}`.includes(` ${wanted}`));
    return word ? { word } : null;
}
