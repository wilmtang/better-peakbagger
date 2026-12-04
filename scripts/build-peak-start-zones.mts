// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Gives each tzdb time zone a start summit from the bundled catalog, so the
// standalone map can open near the user without asking for their location.
// Offline and deterministic: the inputs are the committed catalog and the
// pinned tzdb files in scripts/data/tzdb.

import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readCatalogRow, type CatalogRow } from '../src/maps/standalone/peak-catalog.ts';
import { placeDistance } from '../src/maps/standalone/place-search-model.ts';
import { START_ZONES_VERSION, type StartZoneTable } from '../src/maps/standalone/peak-map-start.ts';

export const START_RADIUS_KM = 200;
export const START_MIN_PROMINENCE_M = 1000;
// Replace a generated pick with a catalog ID, or with null for no entry (the
// global default). Every override needs a reason.
export const START_OVERRIDES: Readonly<Record<string, number | null>> = {
    // Wikidata gives Tre Cime di Lavaredo (Italy, 181 km away) a prominence equal
    // to its 2,999 m height, so it outranks Triglav, 64 km from Ljubljana.
    'Europe/Ljubljana': 10160,
    // Wikidata records no prominence for Mount Fuji (100 km from Tokyo), so
    // the rule cannot see it and picks Mount Kita, 136 km away.
    'Asia/Tokyo': 10882,
};

export interface TzCity { zone: string; lat: number; lon: number }

const ISO6709 = /^([+-])(\d{2})(\d{2})(\d{2})?([+-])(\d{3})(\d{2})(\d{2})?$/;
const degrees = (sign: string, d: string, m: string, s = '0') =>
    (sign === '-' ? -1 : 1) * (Number(d) + Number(m) / 60 + Number(s) / 3600);

export function parseZoneTab(text: string): TzCity[] {
    const cities: TzCity[] = [];
    for (const line of text.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const [, coordinates, zone] = line.split('\t');
        const match = ISO6709.exec(coordinates ?? '');
        if (!match || !zone) throw new Error(`Unexpected zone.tab line: ${line}`);
        cities.push({ zone, lat: degrees(match[1], match[2], match[3], match[4]),
            lon: degrees(match[5], match[6], match[7], match[8]) });
    }
    return cities;
}

export function parseLinks(text: string): Map<string, string> {
    const links = new Map<string, string>();
    for (const line of text.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const [target, link, ...rest] = line.split('\t');
        if (!target || !link || rest.length) throw new Error(`Unexpected links.tab line: ${line}`);
        links.set(link, target);
    }
    return links;
}

export const tzdbVersion = (linksText: string) => {
    const version = /^# tzdb version (\d{4}[a-z])\b/.exec(linksText)?.[1];
    if (!version) throw new Error('links.tab does not record its tzdb version.');
    return version;
};

export interface StartPick { zone: string; city: TzCity; peak: CatalogRow; km: number; override: boolean }

export function pickStartSummits(cities: readonly TzCity[], peaks: readonly CatalogRow[],
    overrides: Readonly<Record<string, number | null>> = START_OVERRIDES): StartPick[] {
    const byId = new Map(peaks.map(peak => [peak[0], peak]));
    const zones = new Set(cities.map(city => city.zone));
    for (const [zone, id] of Object.entries(overrides)) {
        if (!zones.has(zone)) throw new Error(`Override for unknown zone ${zone}.`);
        if (id !== null && !byId.has(id)) throw new Error(`Override for ${zone} names catalog ID ${id}, which is not bundled.`);
    }
    const candidates = peaks.filter(peak => (peak[6] ?? 0) >= START_MIN_PROMINENCE_M);
    const picks: StartPick[] = [];
    for (const city of cities) {
        const distance = (peak: CatalogRow) => placeDistance(city, { lat: peak[3], lon: peak[4] }) / 1000;
        if (Object.hasOwn(overrides, city.zone)) {
            const id = overrides[city.zone];
            if (id !== null) {
                const peak = byId.get(id)!;
                picks.push({ zone: city.zone, city, peak, km: distance(peak), override: true });
            }
            continue;
        }
        let best: { peak: CatalogRow; km: number } | null = null;
        for (const peak of candidates) {
            const km = distance(peak);
            if (km > START_RADIUS_KM) continue;
            // Highest prominence, then elevation, then the lower catalog ID so
            // the result never depends on input order.
            if (!best || peak[6]! > best.peak[6]! || (peak[6] === best.peak[6]
                && ((peak[5] ?? 0) > (best.peak[5] ?? 0) || (peak[5] === best.peak[5] && peak[0] < best.peak[0])))) {
                best = { peak, km };
            }
        }
        if (best) picks.push({ zone: city.zone, city, ...best, override: false });
    }
    return picks.sort((a, b) => a.zone < b.zone ? -1 : a.zone > b.zone ? 1 : 0);
}

export function buildPeakStartZones({ zoneTab, linksText, catalog }: {
    zoneTab: string; linksText: string; catalog: { date: string; peaks: unknown[] };
}): { table: StartZoneTable; picks: StartPick[]; cities: TzCity[] } {
    const peaks = catalog.peaks.map(row => {
        const peak = readCatalogRow(row);
        if (!peak) throw new Error('The bundled catalog holds an invalid row.');
        return peak;
    });
    const cities = parseZoneTab(zoneTab);
    const picks = pickStartSummits(cities, peaks);
    const zones: StartZoneTable['zones'] = {};
    for (const { zone, peak } of picks) zones[zone] = [peak[0], peak[2], peak[3], peak[4]];
    // Browsers report ICU's legacy names, such as Asia/Calcutta, so links name
    // zone.tab zones only when the match is certain:
    // - only names zone.tab lacks, and only when their target has a summit;
    // - only place names: MST or EET is an offset, not where the user is;
    // - never into a target that absorbed another country's zone.tab zone.
    //   Since 2022 Africa/Asmera links to Nairobi, not to Asmara's city.
    const listed = new Set(cities.map(city => city.zone));
    const allLinks = [...parseLinks(linksText)].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const merged = new Set(allLinks.filter(([link]) => listed.has(link)).map(([, target]) => target));
    const links: StartZoneTable['links'] = {};
    for (const [link, target] of allLinks) {
        if (!listed.has(link) && link.includes('/') && !merged.has(target) && Object.hasOwn(zones, target)) links[link] = target;
    }
    return { table: { version: START_ZONES_VERSION, tzdb: tzdbVersion(linksText), catalog: catalog.date, zones, links }, picks, cities };
}

export const serializeStartZones = (table: StartZoneTable) => [
    '{',
    `"version":${table.version},"tzdb":${JSON.stringify(table.tzdb)},"catalog":${JSON.stringify(table.catalog)},`,
    '"zones":{',
    Object.entries(table.zones).map(([zone, entry]) => `${JSON.stringify(zone)}:${JSON.stringify(entry)}`).join(',\n'),
    '},',
    '"links":{',
    Object.entries(table.links).map(([link, target]) => `${JSON.stringify(link)}:${JSON.stringify(target)}`).join(',\n'),
    '}',
    '}',
    '',
].join('\n');

const root = new URL('../', import.meta.url);
export const START_ZONES_OUTPUT = fileURLToPath(new URL('src/maps/standalone/peak-start-zones.json', root));

export async function readStartZoneInputs() {
    const [zoneTab, linksText, catalog] = await Promise.all([
        readFile(new URL('scripts/data/tzdb/zone.tab', root), 'utf8'),
        readFile(new URL('scripts/data/tzdb/links.tab', root), 'utf8'),
        readFile(new URL('src/maps/standalone/peak-catalog.json', root), 'utf8').then(JSON.parse),
    ]);
    return { zoneTab, linksText, catalog };
}

/** Writes the table built from the committed inputs, or from `catalog` when a refresh has not written it yet. */
export async function writePeakStartZones(catalog?: { date: string; peaks: unknown[] }) {
    const inputs = await readStartZoneInputs();
    const built = buildPeakStartZones(catalog ? { ...inputs, catalog } : inputs);
    const temporary = `${START_ZONES_OUTPUT}.${process.pid}.tmp`;
    try {
        await writeFile(temporary, serializeStartZones(built.table), { flag: 'wx' });
        await rename(temporary, START_ZONES_OUTPUT);
    } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    return built;
}

if (import.meta.main) {
    const { table, picks, cities } = await writePeakStartZones();
    const near = picks.filter(pick => !pick.override && pick.km > START_RADIUS_KM * .85);
    console.log('zone\tsummit\tkm\tprominence m');
    for (const pick of picks) {
        console.log(`${pick.zone}\t${pick.peak[2]}${pick.override ? ' (override)' : ''}\t${Math.round(pick.km)}\t${pick.peak[6] ?? ''}`);
    }
    console.log(`\n${picks.length} of ${cities.length} zone.tab zones have a start summit (tzdb ${table.tzdb}, catalog ${table.catalog});`
        + ` ${Object.keys(table.links).length} link names resolve to them. ${near.length} picks lie beyond 85% of the ${START_RADIUS_KM} km radius.`);
}
