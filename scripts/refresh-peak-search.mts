// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readBoundedResponseText } from '../src/net/bounded-text.ts';
import { readPeakCatalog, type CatalogPeak } from '../src/maps/standalone/peak-catalog.ts';
import { MAX_SUMMIT_ALIASES, SEARCH_METADATA_LIMIT, normalizePlaceName, placeText, type SearchMetadataRow } from '../src/maps/standalone/place-search-model.ts';

const LANGUAGES = ['en', 'fr', 'es', 'de', 'it', 'ja', 'zh', 'ar', 'hi', 'ru', 'ne', 'ur', 'pt', 'sv', 'ko'];
const languages = (skipEnglish = false) => LANGUAGES.slice(skipEnglish ? 1 : 0).map(language => JSON.stringify(language)).join(',');
const clauses = [
    ['alias', '?item skos:altLabel ?value . FILTER(LANG(?value) IN (' + languages() + '))'],
    ['alias', '?item rdfs:label ?value . FILTER(LANG(?value) IN (' + languages(true) + '))'],
    ['country', '?item wdt:P17 ?territory . ?territory rdfs:label ?value . FILTER(LANG(?value)="en")'],
    ['region', '?item wdt:P131 ?territory . ?territory rdfs:label ?value . FILTER(LANG(?value)="en")'],
];
export const PEAK_SEARCH_QUERY = 'SELECT DISTINCT ?item ?kind ?value WHERE { ?item wdt:P3109 ?peak . '
    + clauses.map(([kind, pattern]) => '{ ' + pattern + ' BIND("' + kind + '" AS ?kind) }').join(' UNION ') + ' }';
const HEADER = '?item\t?kind\t?value';
const MAX_EXPORT_BYTES = 10_000_000;

function readLabel(cell: string) {
    const match = /^("(?:\\.|[^"\\])*")@([a-z0-9-]+)$/i.exec(cell);
    if (!match) return null;
    try {
        const value: unknown = JSON.parse(match[1]);
        return placeText(value, 150) ? { text: value.trim(), language: match[2] } : null;
    } catch { return null; }
}

export function buildPeakSearch(tsv: string, peaks: Iterable<CatalogPeak>, date: string) {
    const [header, ...lines] = tsv.replaceAll('\r\n', '\n').split('\n');
    if (header !== HEADER || lines.length > 150_000) throw new Error('Unexpected Wikidata search export.');
    const known = new Map(Array.from(peaks, peak => [peak.item, peak]));
    const info = new Map<number, { country: Set<string>; region: Set<string>; aliases: Map<string, Set<string>> }>();
    for (const line of lines) {
        if (!line) continue;
        const [item, kind, label, ...rest] = line.split('\t');
        if (!label || rest.length) throw new Error('Incomplete Wikidata search export.');
        const qid = /^<http:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})>$/.exec(item)?.[1];
        const peak = qid ? known.get(qid) : undefined;
        const entry = readLabel(label);
        if (!peak || !entry) continue;
        let record = info.get(peak.id);
        if (!record) {
            record = { country: new Set(), region: new Set(), aliases: new Map() };
            info.set(peak.id, record);
        }
        if (kind === '"alias"' && LANGUAGES.includes(entry.language)) {
            const names = record.aliases.get(entry.language) ?? new Set<string>();
            names.add(entry.text);
            record.aliases.set(entry.language, names);
        } else if (entry.language === 'en' && (kind === '"country"' || kind === '"region"')) {
            (kind === '"country"' ? record.country : record.region).add(entry.text);
        }
    }
    const rows: SearchMetadataRow[] = [];
    for (const peak of known.values()) {
        const record = info.get(peak.id);
        if (!record) continue;
        const region = record.region.size === 1 ? [...record.region][0] : null;
        const country = record.country.size === 1 ? [...record.country][0] : peak.unitedStates ? 'United States' : null;
        const descriptor = [...new Set([region, country].filter(Boolean))].join(', ');
        const aliases: string[] = [], used = new Set([normalizePlaceName(peak.name), '']);
        // First take one spelling per language, then fill the remaining slots.
        const localized = LANGUAGES.map(language => [...(record.aliases.get(language) ?? [])].sort());
        for (let index = 0; index < Math.max(...localized.map(names => names.length)) && aliases.length < MAX_SUMMIT_ALIASES; index++) {
            for (const names of localized) {
                const name = names[index];
                if (!name || aliases.length >= MAX_SUMMIT_ALIASES) continue;
                const normalized = normalizePlaceName(name);
                if (!used.has(normalized)) { used.add(normalized); aliases.push(name); }
            }
        }
        if (descriptor || aliases.length) rows.push([peak.id, placeText(descriptor, 150) ? descriptor : country, aliases]);
    }
    return { version: 1, date, rows: rows.sort((a, b) => a[0] - b[0]) };
}

if (import.meta.main) {
    const path = (name: string) => fileURLToPath(new URL('../src/maps/standalone/' + name, import.meta.url));
    const catalog = readPeakCatalog(JSON.parse(await readFile(path('peak-catalog.json'), 'utf8')));
    const download = async () => {
        const url = new URL('https://query.wikidata.org/sparql');
        url.searchParams.set('query', PEAK_SEARCH_QUERY);
        const signal = AbortSignal.timeout(65_000);
        const response = await fetch(url, { signal, redirect: 'error', headers: {
            Accept: 'text/tab-separated-values',
            'User-Agent': 'BetterPeakbagger/4.1 (https://github.com/wilmtang/better-peakbagger) summit search metadata',
        } });
        if (!response.ok || !response.headers.get('content-type')?.includes('tab-separated-values')) {
            await response.body?.cancel();
            throw new Error('Wikidata search export unavailable (' + response.status + ').');
        }
        return readBoundedResponseText(response, { signal, maxBytes: MAX_EXPORT_BYTES, label: 'Wikidata search export' });
    };
    const tsv = process.argv[2] ? await readFile(process.argv[2], 'utf8') : await download();
    if (Buffer.byteLength(tsv) > MAX_EXPORT_BYTES) throw new Error('Wikidata search export is too large.');
    const metadata = buildPeakSearch(tsv, catalog.all(), catalog.date);
    const output = path('peak-search.json');
    const previous = await readFile(output, 'utf8').then(data => JSON.parse(data).rows.length as number, (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return 0;
    });
    const text = '{"version":1,"date":' + JSON.stringify(metadata.date) + ',"rows":[\n'
        + metadata.rows.map(row => JSON.stringify(row)).join(',\n') + '\n]}\n';
    if (metadata.rows.length < Math.max(catalog.size * .7, previous * .9) || Buffer.byteLength(text) > SEARCH_METADATA_LIMIT
        || !metadata.rows.some(([id, , aliases]) => id === 2296 && aliases.some(name => normalizePlaceName(name) === 'tahoma'))) {
        throw new Error('Incomplete Wikidata search export (' + metadata.rows.length + ' rows). Prior metadata kept.');
    }
    const temporary = output + '.' + process.pid + '.tmp';
    try {
        await writeFile(temporary, text, { flag: 'wx' });
        await rename(temporary, output);
    } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    console.log('Packaged search metadata for ' + metadata.rows.length + ' summits (' + metadata.date + ').');
}
