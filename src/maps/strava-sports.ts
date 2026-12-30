// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The sports the Strava heatmap can show, and the rules for picking them. Pure
// data and derivations, shared by settings, the worker and every map. An id is
// Strava's own name for one set of tiles: a whole group, or one sport in it.

type Rgb = readonly [number, number, number];
export interface StravaGroup {
    /** Strava's tile set for the whole group. */
    readonly id: string;
    readonly name: string;
    /** Quiet, middle and busy. Dark edges and bright centers stay readable on
     *  light, dark and satellite maps, where one flat color would not. */
    readonly ramp: readonly [Rgb, Rgb, Rgb];
    readonly sports: readonly { readonly id: string; readonly label: string }[];
}

// Mountain sports, most useful first. A whole group also covers the sports
// Strava counts in it that are not listed here, such as swimming.
export const STRAVA_GROUPS: readonly StravaGroup[] = [
    { id: 'run', name: 'Foot', ramp: [[91, 33, 182], [219, 39, 119], [253, 224, 71]], sports: [
        { id: 'sport_Hike', label: 'Hike' }, { id: 'sport_TrailRun', label: 'Trail run' }, { id: 'sport_Run', label: 'Run' }, { id: 'sport_Walk', label: 'Walk' }] },
    { id: 'winter', name: 'Winter', ramp: [[0, 79, 75], [15, 181, 168], [210, 255, 244]], sports: [
        { id: 'sport_BackcountrySki', label: 'Backcountry ski' }, { id: 'sport_NordicSki', label: 'Nordic ski' }, { id: 'sport_Snowshoe', label: 'Snowshoe' },
        { id: 'sport_AlpineSki', label: 'Alpine ski' }, { id: 'sport_Snowboard', label: 'Snowboard' }] },
    // Strava has no group for climbing, so its one sport stands alone.
    { id: 'sport_RockClimbing', name: 'Rock climbing', ramp: [[17, 17, 17], [107, 107, 107], [255, 255, 255]], sports: [] },
    { id: 'ride', name: 'Cycling', ramp: [[22, 48, 143], [47, 123, 240], [165, 228, 255]], sports: [
        { id: 'sport_MountainBikeRide', label: 'Mountain bike' }, { id: 'sport_GravelRide', label: 'Gravel' }, { id: 'sport_Ride', label: 'Ride' }] },
    { id: 'water', name: 'Water', ramp: [[44, 74, 6], [118, 184, 42], [236, 255, 192]], sports: [
        { id: 'sport_Kayaking', label: 'Kayak' }, { id: 'sport_Canoeing', label: 'Canoe' }, { id: 'sport_StandUpPaddling', label: 'Paddleboard' }] },
];
// Each pick asks Strava for one more set of tiles under the user's own account.
export const STRAVA_SPORT_LIMIT = 6;

const idsOf = (group: StravaGroup) => [group.id, ...group.sports.map(sport => sport.id)];
const GROUP_OF = new Map(STRAVA_GROUPS.flatMap(group => idsOf(group).map(id => [id, group] as const)));
/** The group that owns a tile set, or undefined for a name Strava never sees. */
export const stravaGroup = (id: unknown): StravaGroup | undefined => typeof id === 'string' ? GROUP_OF.get(id) : undefined;
const isSelected = (group: StravaGroup, selected: readonly string[]) => idsOf(group).some(id => selected.includes(id));

/** A saved or posted choice, in menu order. A group replaces its single sports. */
export const readStravaSports = (value?: unknown): string[] => value === undefined ? ['run']
    : !Array.isArray(value) || value.length > 64 ? []
        : STRAVA_GROUPS.flatMap(group => value.includes(group.id) ? [group.id] : group.sports.map(sport => sport.id).filter(id => value.includes(id)))
            .slice(0, STRAVA_SPORT_LIMIT);

export const stravaGroupPicks = (group: StravaGroup, selected: readonly string[]) => {
    const picked = group.sports.filter(sport => selected.includes(sport.id)).length;
    return { all: selected.includes(group.id), picked };
};
/** Whether ticking this would pass the limit. Swapping inside a group never does. */
export function stravaPickBlocked(id: string, selected: readonly string[]): boolean {
    const group = stravaGroup(id);
    if (!group || selected.includes(id) || selected.length < STRAVA_SPORT_LIMIT) return false;
    return id === group.id ? !isSelected(group, selected) : !selected.includes(group.id);
}
/** The choice after this checkbox is used. A refused pick changes nothing. */
export function toggleStravaSport(id: string, selected: readonly string[]): string[] {
    const group = stravaGroup(id);
    if (!group || stravaPickBlocked(id, selected)) return [...selected];
    if (selected.includes(id)) return selected.filter(value => value !== id);
    const replaced = id === group.id ? idsOf(group) : [group.id];
    return readStravaSports([...selected.filter(value => !replaced.includes(value)), id]);
}

// Later ones cover earlier ones: the widest networks first, so a ski track or a
// climbing approach is not lost under a busy trail.
const DRAW_ORDER = ['ride', 'run', 'water', 'winter', 'sport_RockClimbing'];
export const stravaDrawOrder = (selected: readonly string[]): string[] =>
    DRAW_ORDER.flatMap(id => selected.filter(sport => stravaGroup(sport)?.id === id));

/** Names the groups behind some tile sets, for a sentence: "winter and water". */
export function stravaGroupNames(sports: readonly string[]): string {
    const names = STRAVA_GROUPS.filter(group => isSelected(group, sports)).map(group => group.name.toLowerCase());
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}
