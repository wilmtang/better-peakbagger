/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The site's own map picker follows the theme inside its map frame, without
// the map changing color or the picker losing focus. The page has the live
// picker's white, black-bordered box; the option list drawn by the operating
// system is not covered.

import assert from 'node:assert/strict';
import { defineDomSuite, type DomCase } from '../../../scripts/dom-tier.mts';

const PAGE = `<!doctype html><style>body{margin:16px;font:14px Arial}iframe{width:100%;height:300px;border:0}</style>
    <h1>Dynamic Map</h1><a id="before-map" href="#">Before map</a><iframe src="/map/MasterMap.aspx"></iframe>
    <a id="after-map" href="#">Full screen map</a><h2>Following native content</h2>`;
const MAP = `<!doctype html><style>html,body{height:100%;margin:0}#map{position:absolute;inset:0;background:#dce6d7}</style><div id="map"></div>
    <div id="selboxdiv" style="font-size:11px;font-family:Tahoma,Verdana,Arial Narrow;padding:5px;top:10px;right:10px;width:170px;position:absolute;z-index:99;background-color:white;border:2px solid black">
    <select id="selmap" aria-label="Base map"><option value="L_OT">Open Topo Map</option><option value="L_MT">MyTopo USA/Canada</option><option value="L_AG">ArcGIS - World Topo</option></select></div>`;

const themeCase = (width: number, zoom: number): DomCase => ({
    name: `the map picker follows the theme and keeps focus at ${width}px ${zoom}x`,
    viewport: { width, height: 800 },
    stub: { settings: { theme: 'light' } },
    async run(context) {
        const { page } = context, frame = page.frameLocator('iframe'), picker = frame.locator('#selmap');
        // The dark theme's page texture is the site's own image.
        await context.route('/image/mewallp.gif', Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64'), 'image/gif');
        await context.route('/map/MasterMap.aspx', MAP);
        await context.route('/fixture/map-page.html', PAGE);
        await context.open('/fixture/map-page.html');
        await context.inject('content/theme.js');
        await page.waitForFunction(() => document.documentElement.dataset.bpbTheme === 'light');
        await page.locator('body').evaluate((body, value) => { body.style.zoom = String(value); }, zoom);
        await picker.waitFor();
        const hasFocus = () => picker.evaluate(element => document.activeElement === element && document.hasFocus() && element.matches(':focus-visible'));
        await page.locator('#before-map').focus();
        for (let step = 0; step < 3 && !await hasFocus(); step++) await page.keyboard.press('Tab');
        assert.equal(await hasFocus(), true, 'Tab reaches the picker with visible focus');
        const geometry = () => page.evaluate(() => {
            const map = document.querySelector('iframe')!.contentDocument!;
            const box = (element: Element) => { const { x, y, width: w, height } = element.getBoundingClientRect(); return [x, y, w, height]; };
            return { page: [...document.querySelectorAll('h1,iframe,h2')].map(box), map: [...map.querySelectorAll('#map,#selboxdiv,#selmap')].map(box),
                scroll: [scrollX, scrollY, map.defaultView!.scrollX, map.defaultView!.scrollY] };
        });
        const before = await geometry();
        for (const theme of ['dark', 'light', 'dark']) {
            await page.evaluate(value => chrome.storage.sync.set({ bpbSettings: { theme: value } }), theme);
            await frame.locator(`html[data-bpb-theme="${theme}"]`).waitFor({ state: 'attached' });
            const look = await picker.evaluate(element => {
                const style = getComputedStyle(element), box = getComputedStyle(element.parentElement!);
                return { background: style.backgroundColor, color: style.color, scheme: style.colorScheme, outline: `${style.outlineStyle} ${style.outlineWidth}`,
                    arrow: style.appearance === 'none' && style.backgroundImage !== 'none', option: getComputedStyle((element as HTMLSelectElement).options[0]!).backgroundColor,
                    box: box.backgroundColor, border: box.borderTopWidth, borderColor: box.borderTopColor,
                    map: getComputedStyle(document.getElementById('map')!).backgroundColor };
            });
            if (theme === 'dark') {
                assert.equal(look.background, 'rgb(27, 28, 30)', 'the picker uses the dark input color');
                assert.equal(look.arrow, true, 'a drawn arrow replaces the one Chrome pins to the border');
                assert.equal(look.box, 'rgb(38, 40, 42)', 'its white box turns dark');
                assert.equal(look.option, look.background, 'the option list has a dark fallback');
                assert.equal(look.borderColor, 'rgb(64, 67, 70)', 'its black border follows the dark controls');
                assert.equal(look.color, 'rgb(228, 228, 226)');
                assert.equal(look.scheme, 'dark');
                assert.equal(look.outline, 'solid 2px');
            } else assert.equal(look.box, 'rgb(255, 255, 255)', 'the light theme restores the native box');
            assert.equal(look.border, '2px');
            assert.equal(look.map, 'rgb(220, 230, 215)', 'the map under the picker keeps its color');
            assert.equal(await hasFocus(), true, 'keyboard focus survives a theme change');
            assert.deepEqual(await geometry(), before, 'a theme change moves nothing');
        }
    },
});

export default defineDomSuite({ name: 'native map theme', cases: [themeCase(1280, 1), themeCase(375, 1), themeCase(1280, 2)] });
