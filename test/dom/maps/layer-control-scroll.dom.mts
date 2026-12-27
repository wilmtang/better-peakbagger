/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Scrolling the page carries the Overlays button with its map, frame by frame,
// even while the owner's own position update is still waiting.

import assert from 'node:assert/strict';
import { defineDomSuite, type DomCase } from '../../../scripts/dom-tier.mts';
import { darkCss } from '../../../src/theme/site-dark-css.ts';
import { layerLayouts, layoutName, openLayerControl, paint, type LayerLayout, type LayerWindow } from './layer-control-fixture.mts';

interface Frame { x: number; y: number; width: number; height: number; following: number; map: number; heading: number; scroll: number }
type ScrollWindow = LayerWindow & { trace: { active: boolean; frames: Frame[] } };
const BODY = `<style>body{margin:16px;font:14px system-ui}.before-map{height:480px}#map{height:320px;background:#c4cdc3}.after-map{height:1600px}</style>
    <h1>Ascent map</h1><div class="before-map"></div><div id="map"></div><h2>Following native content</h2><div class="after-map"></div>`;

function traceFrames() {
    const owner = window as unknown as ScrollWindow, trace = owner.trace = { active: true, frames: [] as Frame[] };
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const sample = () => {
        if (!trace.active) return;
        const map = box('#map'), trigger = box('.bpb-layers-trigger'), heading = box('h2');
        trace.frames.push({ x: trigger.x - map.x, y: trigger.y - map.y, width: trigger.width, height: trigger.height,
            following: heading.y - map.bottom, map: map.y + scrollY, heading: heading.y + scrollY, scroll: scrollY });
        requestAnimationFrame(sample);
    };
    sample();
}

const scrollCase = (layout: LayerLayout): DomCase => ({
    name: `the Overlays button follows its map while scrolling at ${layoutName(layout)}`,
    viewport: { width: layout.width, height: 800 },
    async run(context) {
        const { page } = context;
        // The dark theme's page texture is the site's own image.
        await context.route('/image/mewallp.gif', Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64'), 'image/gif');
        await openLayerControl(context, BODY, layout, async () => {
            await page.addStyleTag({ content: darkCss });
            await page.evaluate(theme => {
                document.documentElement.dataset.bpbTheme = theme;
                scrollTo(0, document.querySelector('#map')!.getBoundingClientRect().top - 220);
            }, layout.theme);
        });
        const trigger = page.locator('.bpb-layers-trigger');
        for (const open of [false, true]) {
            if (open) await page.getByRole('button', { name: /^Overlays/ }).press('Enter');
            await page.evaluate(traceFrames);
            await page.mouse.move(layout.width - 2, 300);
            for (const [delta, status] of [[80, { pending: true }], [-50, { error: true, retry: true, message: 'Could not load slope shading.' }], [60, {}]] as const) {
                const from = await page.evaluate(() => scrollY);
                await page.mouse.wheel(0, delta);
                await page.waitForFunction(previous => scrollY !== previous
                    && (window as unknown as ScrollWindow).trace.frames.at(-1)?.scroll === scrollY, from);
                // A provider reply can paint before the delayed scroll handler.
                // It must not combine the old position with the new scroll
                // offset, so render without repositioning.
                await page.evaluate(async next => {
                    const { layers } = window as unknown as LayerWindow;
                    layers.statuses.slope = next;
                    layers.control.render({ state: layers.state, statuses: layers.statuses, theme: document.documentElement.dataset.bpbTheme });
                    await new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
                }, status as Record<string, unknown>);
            }
            const frames = await page.evaluate(() => {
                const { trace } = window as unknown as ScrollWindow;
                trace.active = false;
                return trace.frames;
            });
            const first = frames[0]!, label = open ? 'open' : 'closed';
            assert.ok(new Set(frames.map(frame => frame.scroll)).size >= 3, 'wheel scrolling produced intermediate frames');
            assert.ok(Math.abs(first.x - 10) <= 1 && Math.abs(first.y - 10) <= 1, `the button sits ten pixels inside the map: ${JSON.stringify(first)}`);
            for (const frame of frames) for (const key of ['x', 'y', 'width', 'height', 'following', 'map', 'heading'] as const)
                assert.ok(Math.abs(frame[key] - first[key]) <= 1, `the ${label} menu's ${key} drifted while scrolling: ${JSON.stringify({ first, frame })}`);
            // Once the owner catches up, its own update must be invisible too.
            const before = await trigger.boundingBox();
            await paint(page);
            assert.deepEqual(await trigger.boundingBox(), before, 'the delayed position update does not move the button');
        }
    },
});

export default defineDomSuite({ name: 'layer control scrolling', cases: layerLayouts([1, 2]).map(scrollCase) });
