// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { MAX_CATALOG_PEAKS, isCatalogDate, readCatalogRow, normalizeLongitude, type CatalogRow } from '../src/maps/standalone/peak-catalog.ts';
import { readBoundedResponseText } from '../src/net/bounded-text.ts';
import { buildPeakStartZones, readStartZoneInputs, writePeakStartZones } from './build-peak-start-zones.mts';

const QUERY = `SELECT ?item ?peak ?point ?label ?height ?heightUnit ?country ?prominence ?prominenceUnit WHERE {
  ?item wdt:P3109 ?peak ; wdt:P625 ?point .
  OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") }
  OPTIONAL { ?item p:P2044 [ a wikibase:BestRank ; psv:P2044 [ wikibase:quantityAmount ?height ; wikibase:quantityUnit ?heightUnit ] ] }
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item p:P2660 [ a wikibase:BestRank ; psv:P2660 [ wikibase:quantityAmount ?prominence ; wikibase:quantityUnit ?prominenceUnit ] ] }
}`;
// Peakbagger IDs that Wikidata gives to more than one item, mapped to the item
// the catalog keeps. Unlisted shared IDs are dropped as ambiguous. Every entry
// needs a reason.
export const SHARED_ID_ITEMS: ReadonlyMap<number, string> = new Map([
    // Mount Fuji and its summit, Kengamine Peak (Q11397889, 15 m away), share
    // 10882; the mountain carries the name and the elevation.
    [10882, 'Q39231'],
]);
const HEADER = '?item\t?peak\t?point\t?label\t?height\t?heightUnit\t?country\t?prominence\t?prominenceUnit';
const WKT = /^"Point\((-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)\)"\^\^<http:\/\/www\.opengis\.net\/ont\/geosparql#wktLiteral>$/;
const entity = (value: string) => /^<http:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})>$/.exec(value)?.[1] ?? '';
const cf = (unit: string) => unit === 'Q11573' ? 1 : unit === 'Q3710' ? 0.3048 : null;
const round = (value: number, scale: number) => Math.round(value * scale) / scale;
const single = <T,>(set: Set<T>) => set.size === 1 ? [...set][0] : null;
const displayName = (cell: string): string => {
    if (!cell.endsWith('@en')) return '';
    try {
        const name: unknown = JSON.parse(cell.slice(0, -3));
        return typeof name === 'string' ? name.trim() : '';
    } catch { return ''; }
};
const addQuantity = (values: Set<number | null>, value: string, unit: string) => {
    if (!value && !unit) return;
    const ratio = cf(entity(unit));
    values.add(value && ratio !== null && Number.isFinite(Number(value)) ? round(Number(value) * ratio, 100) : null);
};

export function buildPeakCatalog(tsv: string, date: string) {
    if (!isCatalogDate(date)) throw new Error('Invalid snapshot date.');
    const [header, ...rows] = tsv.replaceAll('\r\n', '\n').split('\n');
    if (header !== HEADER || rows.length > MAX_CATALOG_PEAKS * 5) throw new Error('Unexpected Wikidata export.');
    const groups = new Map<string, {
        ids: Set<number>; coordinates: Set<string | null>; names: Set<string>;
        heights: Set<number | null>; prominences: Set<number | null>; countries: Set<string>;
    }>();
    const owners = new Map<number, Set<string>>();
    for (const line of rows) {
        if (!line) continue;
        const fields = line.split('\t');
        if (fields.length !== 9) throw new Error('Incomplete Wikidata export row.');
        const [rawItem, rawId, point, label, height, heightUnit, country, prominence, prominenceUnit] = fields;
        const item = entity(rawItem), id = /^"-?\d{1,9}"$/.test(rawId) ? Number(rawId.slice(1, -1)) : 0;
        if (!item || !id) continue;
        if (!groups.has(item)) groups.set(item, { ids: new Set(), coordinates: new Set(), names: new Set(),
            heights: new Set(), prominences: new Set(), countries: new Set() });
        if (!owners.has(id)) owners.set(id, new Set());
        owners.get(id)!.add(item);
        const group = groups.get(item)!;
        const position = WKT.exec(point);
        group.coordinates.add(position && Math.abs(Number(position[1])) <= 180
            ? `${round(Number(position[2]), 1e6)},${normalizeLongitude(round(Number(position[1]), 1e6))}` : null);
        group.ids.add(id);
        group.names.add(displayName(label));
        addQuantity(group.heights, height, heightUnit);
        addQuantity(group.prominences, prominence, prominenceUnit);
        if (country) group.countries.add(entity(country));
    }
    const peaks: CatalogRow[] = [];
    for (const [item, group] of groups) {
        const id = single(group.ids), coord = single(group.coordinates), name = single(group.names);
        if (id === null || !coord || !name) continue;
        const owner = owners.get(id)!;
        if (owner.size !== 1 && !(SHARED_ID_ITEMS.get(id) === item)) continue;
        const [latitude, longitude] = coord.split(',').map(Number);
        const height = single(group.heights), prominence = single(group.prominences);
        const row = readCatalogRow([id, item, name, latitude, round(longitude, 1e6),
            height !== null && height >= -500 && height <= 9000 ? height : null,
            prominence !== null && prominence >= 0 && prominence <= 9000 ? prominence : null, single(group.countries) === 'Q30']);
        if (row) peaks.push(row);
    }
    return { version: 1, date, peaks: peaks.sort((a, b) => a[0] - b[0]) };
}

if (import.meta.main) {
    const output = fileURLToPath(new URL('../src/maps/standalone/peak-catalog.json', import.meta.url));
    const input = process.argv[2];
    const downloaded = async () => {
        const url = new URL('https://query.wikidata.org/sparql');
        url.searchParams.set('query', QUERY);
        const signal = AbortSignal.timeout(60_000);
        const response = await fetch(url, { signal, redirect: 'error', headers: {
            Accept: 'text/tab-separated-values',
            'User-Agent': 'BetterPeakbagger/4.1 (https://github.com/wilmtang/better-peakbagger) catalog refresh',
        } });
        if (!response.ok || !response.headers.get('content-type')?.includes('tab-separated-values')) {
            await response.body?.cancel();
            throw new Error(`Wikidata export unavailable (${response.status}).`);
        }
        return readBoundedResponseText(response, { signal, maxBytes: 16_000_000, label: 'Wikidata catalog' });
    };
    const date = process.argv[3] ?? new Date().toISOString().slice(0, 10);
    const catalog = buildPeakCatalog(input ? await readFile(input, 'utf8') : await downloaded(), date);
    let previous = 0;
    try {
        previous = JSON.parse(await readFile(output, 'utf8')).peaks.length;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (catalog.peaks.length < Math.max(5000, previous * .9) || catalog.peaks.length > MAX_CATALOG_PEAKS
        || !catalog.peaks.some(row => row[0] === 2296 && row[1] === 'Q194057')) {
        throw new Error(`Incomplete Wikidata export (${catalog.peaks.length} valid peaks). Prior catalog kept.`);
    }
    // Fail before writing anything if the new catalog breaks the start table,
    // for example by dropping a summit an override names.
    buildPeakStartZones({ ...await readStartZoneInputs(), catalog: { date, peaks: catalog.peaks } });
    const temporary = `${output}.${process.pid}.tmp`;
    try {
        await writeFile(temporary, `{"version":1,"date":${JSON.stringify(date)},"peaks":[\n${catalog.peaks.map(row => JSON.stringify(row)).join(',\n')}\n]}\n`, { flag: 'wx' });
        await rename(temporary, output);
    } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    const { picks } = await writePeakStartZones({ date, peaks: catalog.peaks });
    console.log(`Packaged ${catalog.peaks.length} Wikidata peaks linked to Peakbagger (${date}); ${picks.length} time zones have a start summit.`);
}
