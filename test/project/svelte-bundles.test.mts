// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Svelte runtime writes cache fields onto Element.prototype and
// Text.prototype when it starts. In the page's MAIN world those would be the
// page's own prototypes, so Svelte may ship only in extension pages and
// isolated-world content scripts, and only in the bundles named here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { distDir, root } from '../../scripts/build-config.mts';

const SVELTE_BUNDLES = ['content/coordinate-search.js', 'content/summit-cloud.js', 'options/options.js', 'map/peak-map.js'];
// Every Svelte runtime error helper links here, minified or not.
const FINGERPRINT = 'svelte.dev/e/';

const builtScripts = async () => (await readdir(distDir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => path.relative(distDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter(file => !file.startsWith('vendor/'));

test('only the allowlisted bundles carry the Svelte runtime', async () => {
    const carrying: string[] = [];
    for (const file of await builtScripts()) {
        if ((await readFile(path.join(distDir, file), 'utf8')).includes(FINGERPRINT)) carrying.push(file);
    }
    assert.deepEqual(carrying.sort(), [...SVELTE_BUNDLES].sort());
});

test('no Svelte bundle runs in the page MAIN world', async () => {
    const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8')) as { content_scripts: { js?: string[]; world?: string }[] };
    const main = manifest.content_scripts.filter(entry => entry.world === 'MAIN').flatMap(entry => entry.js ?? []);
    for (const bundle of SVELTE_BUNDLES) assert.ok(!main.includes(bundle), `${bundle} must not load in the MAIN world`);
    const isolated = manifest.content_scripts.filter(entry => entry.world !== 'MAIN').flatMap(entry => entry.js ?? []);
    for (const bundle of SVELTE_BUNDLES.filter(file => file.startsWith('content/'))) assert.ok(isolated.includes(bundle), `${bundle} must be an isolated content script`);
});
