// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Guards the rules in docs/design-language.md that a stylesheet can break
// without anything looking wrong in a test: pills, large radii, heavy shadows,
// blur and uppercase labels.

import test from 'node:test';
import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sources = [
    'src/ascent/ascent-filter.ts', 'src/gpx/gpx-panel-css.ts', 'src/theme/native-map-theme.ts',
    'src/favorites/report-controls.ts', 'src/favorites/climber-favorite.ts',
    'src/favorites/climber-ignore.ts', 'src/favorites/climber-profile-feedback.ts',
];
for await (const file of glob('{src,options,popup,photos}/**/*.css', { cwd: root })) sources.push(file);

const pixels = (length: string) => parseFloat(length) * (/r?em$/.test(length) ? 16 : 1);

/** The offending declarations in one stylesheet, as `property: value`. */
const breaches = (css: string): string[] => {
    const found: string[] = [];
    for (const [, property, raw] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?<![\w-])([a-z-]+)\s*:\s*([^;{}]+)/g)) {
        const value = raw!.replace(/\s*!important/, '').trim();
        const bad = property!.startsWith('border-') && property!.endsWith('radius')
            // Percentages draw real circles; 4px is the most any box may use.
            ? value.split(/[\s/]+/).some(part => /^[\d.]+(?:px|r?em)$/.test(part) && pixels(part) > 4)
            : property === 'box-shadow'
                // Rings (0 0 0 Npx) and insets mark state; anything else floats.
                ? value.split(/,(?![^(]*\))/).some(layer => !/inset|^\s*0 0 0 /.test(layer)
                    && (layer.match(/(?<![\w.#])[\d.]+px/g) ?? []).some(part => pixels(part) > 5))
                : property === 'text-transform' ? value === 'uppercase'
                    : property === 'backdrop-filter' ? value !== 'none'
                        : /conic-gradient/.test(value);
        if (bad) found.push(`${property}: ${value}`);
    }
    return found;
};

test('every shipped stylesheet follows the design language', async () => {
    assert.ok(sources.length > 30, `expected every stylesheet, found ${sources.length}`);
    const failures: string[] = [];
    for (const file of sources) {
        for (const breach of breaches(await readFile(path.join(root, file), 'utf8'))) failures.push(`${file}: ${breach}`);
    }
    assert.deepEqual(failures, [], 'see docs/design-language.md');
});

test('every dropdown added to a Peakbagger page insets its arrow', async () => {
    // These two match the browser's own map picker or load panel.css.
    const exceptions = new Set(['src/terrain/terrain-frame-runtime.ts', 'src/maps/standalone/MapControls.svelte']);
    const creates = /<select[\s>]|(?:createElement|element|node|el(?:<\w+>)?)\('select'/;
    const found: string[] = [], missing: string[] = [];
    for await (const file of glob('src/**/*.{ts,svelte}', { cwd: root })) {
        const source = await readFile(path.join(root, file), 'utf8');
        const code = source.replace(/^\s*\/\/.*$/gm, '');
        if (!creates.test(code) || exceptions.has(file)) continue;
        found.push(file);
        if (!/insetSelectArrow(?:\(|\})/.test(code)) missing.push(file);
    }
    assert.ok(found.length >= 10, `expected every injected dropdown, found ${found.length}`);
    assert.deepEqual(missing, [], 'call insetSelectArrow() from src/ui/select-arrow.ts');
});

/** Light focus rings with no dark partner. #1f5597 on a dark surface is under 2.4:1. */
const unpairedRings = (css: string): string[] => {
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{([^{}]*)\}/g)]
        .map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
    const dark = rules.filter(rule => /dark/.test(rule.selector) && /outline(?:-color)?\s*:[^;]*#7ab6ff/.test(rule.body))
        .map(rule => rule.selector).join(' ');
    return rules.filter(rule => !/dark|light/.test(rule.selector) && /outline(?:-color)?\s*:[^;(]*#1f5597/.test(rule.body))
        // Naming the same class or id in a dark rule is what keeps the pair together.
        .filter(rule => !(rule.selector.match(/[.#][\w-]+/g) ?? []).some(name => dark.includes(name)))
        .map(rule => rule.selector);
};

test('every light focus ring has a dark one', async () => {
    const failures: string[] = [];
    for (const file of sources) {
        for (const selector of unpairedRings(await readFile(path.join(root, file), 'utf8'))) failures.push(`${file}: ${selector}`);
    }
    assert.deepEqual(failures, []);
    assert.deepEqual(unpairedRings('.a:focus-visible { outline: 2px solid #1f5597; }'), ['.a:focus-visible']);
    assert.deepEqual(unpairedRings('.a:focus { outline: 2px solid #1f5597; } html[x="dark"] .a:focus { outline-color: #7ab6ff; }'), []);
});

test('the design guard recognizes what it forbids and what it allows', () => {
    const forbidden = ['border-radius: 999px', 'border-radius: .65rem', 'border-radius: 12px 12px 0 0',
        'box-shadow: 0 8px 28px rgb(0 0 0 / 16%)', 'text-transform: uppercase', 'backdrop-filter: blur(6px)',
        'background: conic-gradient(red, blue)'];
    for (const declaration of forbidden) assert.deepEqual(breaches(`a { ${declaration}; }`), [declaration]);
    assert.deepEqual(breaches(`a { border-radius: 50%; border-radius: 0 3px 3px 0; box-shadow: 0 1px 4px rgb(0 0 0 / 30%);
        box-shadow: inset 0 -2px 0 currentColor; box-shadow: 0 0 0 2px #fff, 0 1px 5px #0007; box-shadow: none; }`), []);
});
