// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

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
};
// Land types can be off on their own, and a search for one has to say so.
const LAND: readonly (readonly [type: string, ...words: string[]])[] = [
    ['BLM', 'BLM'], ['USFS', 'USFS', 'Forest Service', 'National forest'], ['FED', 'Federal'], ['STAT', 'State'], ['LOC', 'Local'],
    ['TRIB', 'Tribal'], ['CROWN', 'Crown'], ['FIRST_NATIONS', 'First Nations'],
];
export const overlayWords = (id: string, landTypes: readonly string[] = []): OverlayWord[] => [
    ...id === 'land' ? LAND.flatMap(([type, ...words]) => words.map(text => ({ text, ...landTypes.includes(type) ? {} : { off: true } }))) : [],
    ...(WORDS[id] ?? []).map(text => ({ text })),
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
