// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Synthetic zones in the providers' real response shapes, observed December 28,
// 2026. Boundaries are plain boxes: published boundaries are not redistributed.
export const box = (west: number, south: number, east: number, north: number) =>
    [[west, south], [east, south], [east, north], [west, north], [west, south]];
const iso = (time: number) => new Date(time).toISOString();
export const DAY = 86400000;

export interface CanadianZoneFixture {
    id: string; title: string; box: number[]; ratings?: string[]; owner?: string; from?: number; validUntil?: number;
    icons?: { from: string; to: string; ratings: Record<string, string> }[];
}
export function canadianFixture(zones: CanadianZoneFixture[], now = Date.now()) {
    const product = (id: string) => `${id}-report_${id}`;
    return {
        areas: { type: 'FeatureCollection', features: zones.map(zone => ({ id: zone.id, type: 'Feature', bbox: zone.box,
            properties: { id: zone.id, centroid: [0, 0] },
            geometry: { type: 'MultiPolygon', coordinates: [[box(...zone.box as [number, number, number, number])]] } })) },
        metadata: zones.map(zone => {
            const [alp = 'considerable', tln = 'considerable', btl = 'moderate'] = zone.ratings || [];
            return { product: { id: product(zone.id), slug: product(zone.id), type: 'avalancheforecast', title: zone.title },
                area: { id: zone.id, name: zone.title, bbox: zone.box },
                icons: (zone.icons || [{ from: '0001-01-01T00:00:00Z', to: '9999-12-31T00:00:00Z', ratings: { alp, tln, btl } }]).map(icon => ({ type: 'ratings', ...icon })),
                url: `https://avalanche.ca/en/forecasts/${product(zone.id)}`,
                owner: { value: 'fixture', display: zone.owner || 'Avalanche Canada', isExternal: false } };
        }),
        products: zones.map(zone => ({ id: product(zone.id), slug: product(zone.id), type: 'avalancheforecast', area: { id: zone.id, name: zone.id, bbox: null },
            report: { title: zone.title, dateIssued: iso(now - DAY / 2), validUntil: iso(zone.validUntil ?? now + DAY / 2), highlights: '<p>Ignored</p>' } })),
    };
}

/** A US zone whose rating is current now, in the feed's offset-free UTC. */
export const currentUSFixture = (properties: Record<string, unknown> = {}, id?: number, area?: number[][], end = Date.now() + DAY / 2) =>
    usFixture({ start_date: iso(Date.now() - DAY / 2).slice(0, 19), end_date: iso(end).slice(0, 19), ...properties }, id, area);
export function usFixture(properties: Record<string, unknown> = {}, id = 3024, area = box(-122, 47, -121, 48)) {
    return { type: 'Feature', id, properties: { name: 'Stevens Pass', center: 'Northwest Avalanche Center', center_id: 'NWAC',
        center_link: 'https://nwac.us/', timezone: 'America/Los_Angeles', state: 'WA', off_season: false, danger: 'considerable', danger_level: 3,
        color: '#ff9933', link: 'https://nwac.us/forecasts/avalanche/stevens-pass', start_date: '2026-12-29T02:00:00', end_date: '2026-12-30T02:00:00',
        warning: { product: null }, ...properties }, geometry: { type: 'Polygon', coordinates: [area] } };
}
/** Response bodies in each provider's request order. */
export const canadianBodies = (...args: Parameters<typeof canadianFixture>) => { const { areas, metadata, products } = canadianFixture(...args); return [areas, metadata, products]; };
export const usCollection = (...features: unknown[]) => ({ type: 'FeatureCollection', features, start_time: null, end_time: null });
