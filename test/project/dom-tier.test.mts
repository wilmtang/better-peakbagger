// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The browser DOM tier's selection and wiring. Running it needs browsers, so
// `npm test` checks only what can be checked without launching one.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { firefox, type Browser } from 'playwright';
import { defaultJobs } from '../../scripts/browser-pool.mts';
import { domSelection, loadDomSuites, runDomTier } from '../../scripts/dom-tier.mts';
import { verificationPlan } from '../../scripts/verify.mts';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('DOM tier selection defaults to both engines and rejects anything it would not run', () => {
    const jobs = defaultJobs();
    assert.ok(jobs >= 1);
    assert.deepEqual(domSelection([], root), { engines: ['chrome', 'firefox'], filter: null, suite: null, dist: path.join(root, 'dist'), scale: false, jobs });
    assert.deepEqual(domSelection(['firefox', '--suite=test/dom/map-access/provider-access.dom.mts', '--case', 'Gaia', '--dist', 'tmp/copy'], root),
        { engines: ['firefox'], filter: 'Gaia', suite: 'map-access/provider-access.dom.mts', dist: path.join(root, 'tmp/copy'), scale: false, jobs });
    assert.equal(domSelection(['chrome', '--scale'], root).scale, true);
    assert.equal(domSelection(['chrome', '--scale'], root).jobs, 1, 'timed tests run alone');
    assert.equal(domSelection(['--jobs', '6'], root).jobs, 6);
    for (const args of [['--jobs'], ['--jobs', '0'], ['--jobs', 'many'], ['--jobs', '--scale']]) {
        assert.throws(() => domSelection(args, root), /--jobs requires a number/, args.join(' '));
    }
    assert.throws(() => domSelection(['--jobs', '2', '--jobs', '3'], root), /--jobs was given twice/);
    assert.throws(() => domSelection(['--scale', '--scale'], root), /--scale was given twice/);
    for (const args of [['safari'], ['--case'], ['--case', '--dist'], ['--retries', '2'], ['--headed']]) {
        assert.throws(() => domSelection(args, root), /Unknown DOM tier argument/, args.join(' '));
    }
    assert.throws(() => domSelection(['chrome', 'chrome'], root), /selected twice/);
    assert.throws(() => domSelection(['--case', 'a', '--case', 'b'], root), /--case was given twice/);
    assert.throws(() => domSelection(['--suite', 'a', '--suite=b'], root), /--suite was given twice/);
    for (const args of [['--suite='], ['--suite'], ['--suite', '--case'], ['--suite=test/dom/']]) {
        assert.throws(() => domSelection(args, root), /--suite requires a name or path/, args.join(' '));
    }
});

test('an empty selection or a missing build fails before any browser launches', async () => {
    const suites = [{ name: 'fixture', file: 'owner/test.dom.mts', cases: [{ name: 'only', run: async () => {} }] }];
    await assert.rejects(runDomTier(['--case', 'no case has this name'], suites), /No DOM tier case matches/);
    await assert.rejects(runDomTier(['--suite=unknown'], suites), /No DOM tier suite matches/);
    await assert.rejects(runDomTier(['--suite', 'fixture', '--case', 'missing'], suites), /No DOM tier case matches/);
    await assert.rejects(runDomTier(['--suite=owner/test.dom.mts', '--dist', 'no-such-build'], suites), /does not exist; run npm run build/);
    await assert.rejects(runDomTier(['--dist', 'test'], suites), /is not a built extension/);
});

test('a stalled first page fails the named case and releases the owned browser', async t => {
    let starting!: () => void;
    const creating = new Promise<void>(resolve => { starting = resolve; });
    let disconnect!: (error: Error) => void;
    const page = new Promise<never>((_, reject) => { disconnect = reject; });
    let closing = false, reaped = false, ran = false;
    const context = {
        route() {}, on() {}, addInitScript() {},
        newPage() { starting(); return page; },
        close() { return page; }, // The protocol can be stuck here too.
    };
    const launchFirefox = async () => ({
        newContext: async () => context,
        async close() {
            closing = true;
            await new Promise(resolve => setTimeout(resolve, 31_000));
            reaped = true;
            disconnect(new Error('browser closed'));
        },
    }) as unknown as Browser;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const dist = await mkdtemp(path.join(tmpdir(), 'bpb-dom-startup-'));
    t.after(() => rm(dist, { recursive: true, force: true }));
    await writeFile(path.join(dist, 'manifest.json'), '{}');
    const run = runDomTier(['firefox', '--dist', dist], [{ name: 'maps', cases: [{ name: 'first page', async run() { ran = true; } }] }],
        undefined, { launchFirefox });
    // Attach the rejection handler before advancing the watchdog.
    const failure = assert.rejects(run, (error: Error) => {
        assert.match(error.message, /firefox maps: first page.*newPage.*30000 ms/);
        assert.ok(reaped, 'the runner must wait for browser cleanup after the 30 s graceful-close deadline');
        assert.doesNotMatch(error.message, /Cleanup also failed/);
        return true;
    });
    await creating;
    t.mock.timers.tick(30_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(closing, true, 'the startup deadline must release the browser');
    t.mock.timers.tick(31_000);
    await failure;
    assert.equal(ran, false);
});

test('the sandbox blocks a DOM tier Firefox launch before Playwright is called', { skip: process.platform !== 'darwin' }, async t => {
    const original = process.env.CODEX_SANDBOX;
    process.env.CODEX_SANDBOX = 'seatbelt';
    t.after(() => {
        if (original === undefined) delete process.env.CODEX_SANDBOX;
        else process.env.CODEX_SANDBOX = original;
    });
    const launch = t.mock.method(firefox, 'launch', async () => { throw new Error('Firefox launch should never be attempted'); });
    const dist = await mkdtemp(path.join(tmpdir(), 'bpb-dom-sandbox-'));
    t.after(() => rm(dist, { recursive: true, force: true }));
    await writeFile(path.join(dist, 'manifest.json'), '{}');
    await assert.rejects(runDomTier(['firefox', '--dist', dist], [
        { name: 'fixture', cases: [{ name: 'would launch', async run() {} }] },
    ]), { code: 'BPB_FIREFOX_SANDBOX' });
    assert.equal(launch.mock.callCount(), 0);
});

test('DOM tier discovers nested suites in relative path order and excludes supporting modules', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'bpb-dom-tier-discovery-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(path.join(directory, 'a', 'nested'), { recursive: true });
    await writeFile(path.join(directory, 'z.dom.mts'), 'export default { name: "last", cases: [{ name: "case", async run() {} }] };');
    await writeFile(path.join(directory, 'a/nested/b.dom.mts'), 'export default { name: "first", cases: [{ name: "case", async run() {} }] };');
    await writeFile(path.join(directory, 'a/nested/helper.mts'), 'throw new Error("a helper was loaded as a test");');
    assert.deepEqual((await loadDomSuites(directory)).map(suite => [suite.file, suite.name]),
        [['a/nested/b.dom.mts', 'first'], ['z.dom.mts', 'last']]);
});

test('DOM tier suites are discovered, outside the npm test glob, and wired into verify and required CI', async () => {
    const suites = await loadDomSuites();
    assert.ok(suites.length > 0 && suites.every(suite => suite.cases.length > 0));
    const files = suites.map(suite => suite.file);
    assert.deepEqual(files, [...new Set(files)].sort());
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    assert.doesNotMatch(pkg.scripts.test, /\.dom\./, 'the tier needs browsers, so npm test must not collect it');
    assert.match(pkg.scripts.test, /test\/\*\*\/\*\.test\.mts/);
    assert.deepEqual(verificationPlan(['dom', 'firefox']),
        { build: true, commands: [[path.join(root, 'scripts', 'verify-dom.mts'), 'firefox']] });
    const workflow = await readFile(path.join(root, '.github/workflows/test.yml'), 'utf8');
    assert.match(workflow, /npm run verify -- dom \$\{\{ matrix\.browser \}\}/);
    const job = workflow.slice(workflow.indexOf('  dom-tier:'), workflow.indexOf('\n  layout:'));
    assert.match(job, /BPB_VERIFY_ARTIFACTS: browser-evidence\/dom/);
    assert.match(job, /name: Retain browser failure evidence\s+if: failure\(\)[\s\S]*name: browser-failure-dom-\$\{\{ matrix\.browser \}\}/);
    assert.match(job, /fixture-browser: \$\{\{ matrix\.browser \}\}/);
    const aggregate = workflow.slice(workflow.indexOf('  chrome-required:'));
    assert.match(aggregate, /needs:[\s\S]*- dom-tier/);
    assert.match(aggregate, /test "\$DOM_TIER_RESULT" = success/);
});
