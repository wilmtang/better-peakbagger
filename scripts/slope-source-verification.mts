// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
import assert from 'node:assert/strict';

export const SLOPE_HOSTS = { aws: 's3.amazonaws.com', usgs: 'elevation.nationalmap.gov' } as const;
type Source = keyof typeof SLOPE_HOSTS;
interface SlopeSourceDriver {
    evaluate<Result>(fn: (value: string) => Result, value: string): Promise<Awaited<Result>>;
    click(selector: string): Promise<unknown>;
    wait(condition: () => Promise<boolean>, description: string): Promise<unknown>;
    /** Follow the map's Change source link, or return to the tab it opened, and choose there. */
    choose(source: Source): Promise<void>;
    /** Hosts of every slope tile request so far. */
    requests: readonly string[];
}
const NAMES = { aws: 'AWS Terrain Tiles', usgs: 'USGS 3DEP' } as const;

/**
 * An open installed map, first in 3D and then in 2D, follows the source chosen
 * in the real Settings page. Start on a loaded 3D map at a slope zoom with the
 * Overlays panel open.
 */
export async function verifySlopeSourceSwitch({ evaluate, click, wait, choose, requests }: SlopeSourceDriver) {
    const count = (source: Source) => requests.filter(host => host === SLOPE_HOSTS[source]).length;
    const painted = (source: Source, surface: string) => wait(() => evaluate(name => document.querySelector('.bpb-slope-provider [data-shown="true"]')?.textContent === name
        && document.querySelector<HTMLElement>('[data-layer="slope"] .bpb-layers-value')?.hidden === false, NAMES[source]), `${surface} slope painted from ${NAMES[source]}`);
    const only = async (source: Source, surface: string, change: () => Promise<unknown>) => {
        const start = requests.length; await change();
        const first = () => requests.indexOf(SLOPE_HOSTS[source], start);
        await wait(async () => first() >= 0, `${surface} requested ${source}`);
        await painted(source, surface);
        // The former source may finish asking until the change is saved.
        assert.ok(requests.slice(first()).every(host => host === SLOPE_HOSTS[source]), `${surface} contacted only ${source} after the change`);
    };
    await only('aws', '3D', async () => {
        await click('[data-layer="slope"] input');
        const button = '[data-layer="slope"] .bpb-layers-disclosure';
        if (await evaluate(selector => document.querySelector(selector)!.getAttribute('aria-expanded') !== 'true', button)) await click(button);
    });
    await only('usgs', '3D', () => choose('usgs'));
    await only('usgs', '2D', () => click('#bpb-terrain-toggle'));
    // Tiles the browser already holds make no request, so only the other
    // provider's silence is certain on the way back.
    const usgs = count('usgs');
    await choose('aws'); await painted('aws', '2D');
    assert.equal(count('usgs'), usgs, '2D sent nothing to usgs');
    return { surfaces: ['3D', '2D'], requests: { aws: count('aws'), usgs: count('usgs') } };
}
