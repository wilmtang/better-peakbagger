// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { DomContext } from '../../scripts/dom-tier.mts';
import { timeZoneScript } from '../../scripts/time-zone-borders.mts';

// The manifest loads the time zone borders ahead of the bundles that read them.
const withTimeZones = async (source: string): Promise<string> =>
    source.includes('BPBTimeZones') ? `${await timeZoneScript()}\n${source}` : source;

/** A page script that mounts private TypeScript modules. Import them from `./src/`. */
export async function bundleFixtureScript(contents: string): Promise<string> {
    const { outputFiles } = await build({
        stdin: { contents, resolveDir: fileURLToPath(new URL('../../', import.meta.url)), loader: 'ts' },
        bundle: true, write: false, format: 'iife', platform: 'browser',
    });
    assert.equal(outputFiles.length, 1, 'a source fixture must emit one script');
    return withTimeZones(outputFiles[0]!.text);
}

// Serve a private TypeScript module without adding a test export
// to a shipped extension bundle.
export async function openSourceModule({ route, open }: DomContext, {
    source, pagePath, html,
}: { source: URL; pagePath: string; html: string }): Promise<string> {
    const { outputFiles } = await build({
        entryPoints: [fileURLToPath(source)], bundle: true, write: false, format: 'esm', platform: 'browser',
    });
    assert.equal(outputFiles.length, 1, 'a source fixture must emit one JavaScript module');
    const modulePath = '/fixture/source-module.js';
    await route(modulePath, await withTimeZones(outputFiles[0]!.text), 'text/javascript');
    await route(pagePath, html);
    await open(pagePath);
    return modulePath;
}
