// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { createHash, createPublicKey } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createFixtureCertificate } from '../../scripts/browser-verification-fixtures.mts';
import {
    closeServer,
    createResourceStack,
    listenServer,
    manageChildProcess,
    quitWebDriver,
    runChildProcess,
} from '../../scripts/resource-stack.mts';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('fixture launch trust identifies only the disposable certificate key and cleans up', async () => {
    const certificate = (await createFixtureCertificate({ label: 'trust-test' }))!;
    const ownedRoot = certificate.root;
    try {
        const spki = createHash('sha256').update(createPublicKey(certificate.key)
            .export({ type: 'spki', format: 'der' })).digest('base64');
        assert.deepEqual(certificate.chromeTrustArgs, [`--ignore-certificate-errors-spki-list=${spki}`]);
        assert.ok(Object.isFrozen(certificate.chromeTrustArgs));
        assert.throws(() => (certificate.chromeTrustArgs as string[]).push('--ignore-certificate-errors'), TypeError);
    } finally {
        await certificate.remove();
    }
    await assert.rejects(readdir(ownedRoot), { code: 'ENOENT' });
});

test('Chrome fixture verifiers use shared launch trust instead of late or broad TLS overrides', async () => {
    for (const name of [
        'verify-extension', 'verify-capture-flow', 'verify-capture-readiness', 'verify-multi-summit',
        'verify-map-handoffs', 'verify-report-photos', 'verify-ascent-backup-lifecycle',
        'verify-terrain-visual', 'verify-terrain-lod', 'render-showcase', 'render-store-screenshots', 'verify-map-controls',
    ]) {
        const file = ['.mts', '.mjs'].map(extension => path.join(projectRoot, 'scripts', `${name}${extension}`)).find(candidate => existsSync(candidate));
        assert.ok(file, `${name} exists`);
        const source = await readFile(file, 'utf8');
        assert.match(source, /(?:\.\.\.|trustArgs:\s*)(?:fixture|certificate|cert)!?\.chromeTrustArgs/, name);
        assert.doesNotMatch(source, /['"]--ignore-certificate-errors['"]/, name);
        assert.doesNotMatch(source, /ignoreHTTPSErrors:\s*true/, name);
        assert.doesNotMatch(source, /X509Certificate/, name);
    }
});

test('verifier resources clean up LIFO and one rejection cannot skip the rest', async () => {
    const order: string[] = [];
    const resources = createResourceStack();
    resources.defer('first', () => { order.push('first'); });
    resources.defer('rejecting', () => {
        order.push('rejecting');
        throw new Error('blocked');
    });
    resources.defer('last', () => { order.push('last'); });

    await assert.rejects(resources.dispose(), error => {
        assert.ok(error instanceof AggregateError);
        assert.match((error as AggregateError).errors[0].message, /rejecting/);
        assert.match(
            error.message,
            /One or more verifier resources failed to clean up:\n- Cleanup failed for rejecting: blocked/,
        );
        return true;
    });
    assert.deepEqual(order, ['last', 'rejecting', 'first']);
});

test('cleanup failures annotate but never replace the primary verifier failure', async () => {
    const primary = new Error('assertion failed');
    const resources = createResourceStack();
    resources.defer('broken finalizer', async () => { throw new Error('cleanup failed'); });

    await assert.rejects(resources.dispose(primary as never), (error: Error & { cleanupErrors: unknown[] }) => {
        assert.equal(error, primary);
        assert.match(error.message, /^assertion failed/);
        assert.equal(error.cleanupErrors.length, 1);
        return true;
    });
});

test('a hanging finalizer times out without blocking later cleanup', async () => {
    const order: string[] = [];
    const resources = createResourceStack({ finalizerTimeoutMs: 20 });
    resources.defer('later', () => { order.push('later'); });
    resources.defer('hung', () => new Promise(() => {}));
    resources.defer('earlier', () => { order.push('earlier'); });

    await assert.rejects(resources.dispose(), error => {
        assert.match((error as AggregateError).errors[0].message, /hung cleanup did not finish/);
        return true;
    });
    assert.deepEqual(order, ['earlier', 'later']);
});

test('an invalid child path is contained and leaves other resources cleanable', async () => {
    const resources = createResourceStack();
    const order: string[] = [];
    resources.defer('outer', () => { order.push('outer'); });
    const child = spawn('/definitely-not-a-better-peakbagger-browser');
    const childState = manageChildProcess(resources, child, 'invalid browser');
    await new Promise(resolve => child.once('close', resolve));

    assert.match((childState.error as Error | null)?.message || '', /ENOENT/);
    await resources.dispose();
    assert.deepEqual(order, ['outer']);
});

test('shared command runner requires a closed successful child and preserves spawn, exit, and signal failures', async () => {
    const options = { stdio: 'ignore', label: 'fixture command' };
    await runChildProcess(process.execPath, ['-e', 'process.exit(0)'], options);
    await assert.rejects(runChildProcess('/definitely-not-a-bpb-command', [], options), { code: 'ENOENT' });
    await assert.rejects(runChildProcess(process.execPath, ['-e', 'process.exit(7)'], options),
        /fixture command failed \(exit 7\)/);
    await assert.rejects(runChildProcess(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"], options),
        /fixture command failed \(SIGTERM\)/);
});

test('a child that ignores termination cannot skip later cleanup', async () => {
    const resources = createResourceStack();
    const order: string[] = [];
    resources.defer('outer', () => { order.push('outer'); });
    const child = new EventEmitter() as EventEmitter & { exitCode: number | null; signalCode: string | null; pid: number; kill(signal: string): boolean };
    child.exitCode = null;
    child.signalCode = null;
    child.pid = 12345;
    child.kill = (signal: string) => {
        order.push(signal);
        return true;
    };
    manageChildProcess(resources, child, 'hung browser', { graceMs: 5 });

    await assert.rejects(resources.dispose(), error => {
        assert.match((error as AggregateError).errors[0].message, /did not exit after SIGKILL/);
        return true;
    });
    assert.deepEqual(order, ['SIGTERM', 'SIGKILL', 'outer']);
});

test('quitting an already-closed WebDriver session is idempotent', async () => {
    await quitWebDriver({
        quit: async () => {
            throw new Error('WebDriver session does not exist, or is not active');
        },
    });
    await assert.rejects(quitWebDriver({
        quit: async () => { throw new Error('geckodriver connection failed'); },
    }), /geckodriver connection failed/);
});

test('invalid OpenSSL and certificate reads leave no key material behind', async t => {
    await t.test('owned directory after invalid OpenSSL path', async () => {
        const label = `resource-stack-${process.pid}-${Date.now()}`;
        await assert.rejects(createFixtureCertificate({
            label,
            opensslPath: '/definitely-not-openssl',
        }), /Could not create/);
        const leftovers = (await readdir(tmpdir()))
            .filter(name => name.startsWith(`better-peakbagger-${label}-cert-`));
        assert.deepEqual(leftovers, []);
    });

    await t.test('invalid OpenSSL path', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'bpb-cert-open-'));
        try {
            await assert.rejects(createFixtureCertificate({
                directory: directory as never,
                opensslPath: '/definitely-not-openssl',
            }), /Could not create/);
            assert.deepEqual(await readdir(directory), []);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    await t.test('certificate read failure', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'bpb-cert-read-'));
        try {
            await assert.rejects(createFixtureCertificate({
                directory: directory as never,
                readCertificate: async () => { throw new Error('injected read failure'); },
            }), /injected read failure/);
            assert.deepEqual(await readdir(directory), []);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
    await t.test('certificate fingerprint failure', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'bpb-cert-fingerprint-'));
        try {
            await assert.rejects(createFixtureCertificate({
                directory: directory as never,
                readCertificate: (async () => Buffer.from('invalid certificate')) as never,
            }), /Could not create/);
            assert.deepEqual(await readdir(directory), []);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
});

test('a listen failure is observable and the failed server remains cleanable', async () => {
    const server = createServer();
    await assert.rejects(listenServer(server, 0, 'not-a-real-bpb-host.invalid'));
    await closeServer(server);
    assert.equal(server.listening, false);
});

test('browser verifiers use the shared resource stack and condition-based analyzer readiness', async () => {
    const verifierPaths = [
        'scripts/verify-extension.mts',
        'scripts/verify-firefox-extension.mts',
        'scripts/verify-firefox-terrain.mts',
        'scripts/verify-terrain-lod.mts',
        'scripts/verify-terrain-visual.mts',
        'scripts/render-showcase.mts',
        'scripts/render-store-screenshots.mts',
    ];
    const sources = await Promise.all(verifierPaths.map(async verifierPath => ({
        verifierPath,
        source: await readFile(path.join(projectRoot, verifierPath), 'utf8'),
    })));
    for (const { verifierPath, source } of sources) {
        assert.match(source, /createResourceStack\(/, `${verifierPath} must own resources through the shared stack`);
    }

    const chromeVerifier = sources.find(entry => entry.verifierPath === 'scripts/verify-extension.mts')!.source;
    assert.doesNotMatch(chromeVerifier, /waitForTimeout\(/,
        'Chrome verification must await postconditions instead of sleeping before a one-shot assertion');
    const heightPersistence = chromeVerifier.slice(
        chromeVerifier.indexOf('let persistedEffectiveHeight'),
        chromeVerifier.indexOf('const grownInteractedHeight'),
    );
    assert.match(heightPersistence,
        /waitForCondition\(async[\s\S]*await chrome\.storage\.local\.get[\s\S]*persistedEffectiveHeight === firstPointerHeight\.contentHeight/,
        'map resize persistence must await the exact asynchronous storage result');
    assert.match(heightPersistence, /current value: \$\{persistedEffectiveHeight\}/,
        'storage timeout diagnostics must include the latest observed height');
    const workerProbeEnd = chromeVerifier.indexOf('// --- Extension-owned photo editor');
    assert.notEqual(workerProbeEnd, -1);
    const workerProbe = chromeVerifier.slice(0, workerProbeEnd);
    assert.match(workerProbe,
        /if \(!extensionId\) \{[\s\S]*chrome:\/\/extensions-internals\/[\s\S]*location === 'COMMAND_LINE'[\s\S]*disable_reasons\?\.length === 0/,
        'a quiet MV3 worker must be addressed through Chrome\'s actual command-line extension registry');
    assert.match(workerProbe,
        /registeredPath = await realpath\(extensionRecord\.path\)[\s\S]*expectedPath = await realpath\(dist\)[\s\S]*registeredPath === expectedPath/,
        'the registry path must be canonicalized before comparing macOS /private/var and /var aliases');
    assert.ok(workerProbe.indexOf("chrome.runtime.sendMessage({ type: 'CAPTURE_STATUS'")
        < workerProbe.indexOf("check(!!worker, 'the extension service worker never started after a coordinator message')"),
    'the verifier must send a real coordinator message before requiring the lazy worker target');
    assert.match(chromeVerifier, /waitForFunction\([\s\S]*Interactive Stats:/);
    assert.match(chromeVerifier,
        /name: 'Restore draft'[\s\S]{0,900}markdownVisible[\s\S]{0,1100}restoring the draft did not reach a visible Markdown editor/,
        'draft recovery must reach its visible Markdown postcondition before the verifier types into CodeMirror');
    assert.match(chromeVerifier,
        /disabledFrameElement\.contentFrame\(\)\.locator\('body'\)[\s\S]{0,200}waitFor\(/,
        'the disabled terrain forgery must follow its live frame and accept a browser-level API denial');
    const helperLeaseProbe = chromeVerifier.slice(
        chromeVerifier.indexOf('const helperLeaseState'),
        chromeVerifier.indexOf('await captureTransportPage.close();'),
    );
    assert.match(helperLeaseProbe,
        /const adoptedHelper = await chrome\.tabs\.create\(\{[\s\S]*?active: false,[\s\S]*?windowId: optionsTab\.windowId/,
        'the helper lease probe must create an inactive tab in the options tab window');
    const adoptionFlow = helperLeaseProbe.slice(
        helperLeaseProbe.indexOf('await chrome.tabs.update(adoptedHelper.id!, { active: true });'),
        helperLeaseProbe.indexOf('const expireAdoptedLease ='),
    );
    assert.match(adoptionFlow,
        /adoptedHelper[\s\S]*'durable helper adoption'\);[\s\S]*chrome\.tabs\.update\(optionsTab/,
        'the helper must become durably adopted before the verifier leaves its tab');
    const scratchCreation = helperLeaseProbe.indexOf('const scratch = await chrome.tabs.create(');
    const firstLeaseInjection = helperLeaseProbe.indexOf('await chrome.storage.session.set(');
    assert.ok(scratchCreation >= 0 && scratchCreation < firstLeaseInjection,
        'both helper tabs must load before direct lease injection can race queued tab-event mutations');
    assert.ok(helperLeaseProbe.indexOf("'scratch helper load'") < firstLeaseInjection,
        'scratch navigation must settle before the durable worker adoption/release barriers');
    assert.ok(helperLeaseProbe.indexOf('await chrome.tabs.remove(adoptedHelper.id!);')
        > helperLeaseProbe.indexOf("'unadopted helper removal'"),
    'removing the adopted tab must not enqueue a map write across scratch lease injection');
    assert.match(helperLeaseProbe,
        /'unadopted helper removal', async \(\) => \(\{[\s\S]*lease:[\s\S]*alarm:/,
        'cleanup timeouts must report the current tab, lease, and alarm');
    const buddyRemovalProbe = chromeVerifier.slice(
        chromeVerifier.indexOf('const syncedAdditionUi'),
        chromeVerifier.indexOf('const buddyMutationsStayedInPlace'),
    );
    assert.match(buddyRemovalProbe,
        /syncedAdditionUi[\s\S]*syncedAdditionStorage[\s\S]*syncedAdditionRequests[\s\S]*BuddyButton'\)\.click\(\)[\s\S]*syncedRemovalRequests/,
        'the final Buddy removal must wait for the preceding addition to settle completely');
    const markdownReload = chromeVerifier.slice(
        chromeVerifier.indexOf('// The split pane: source and live preview visible together'),
        chromeVerifier.indexOf("const offered = await editorPage.locator('.bpb-re-draft')"),
    );
    assert.match(markdownReload,
        /waitForFunction[\s\S]*dataset\.mode === 'markdown'[\s\S]*Draft saved on this device[\s\S]*editorPage\.reload/,
        'draft recovery must await the new Markdown autosave before leaving the page');
    const backupSetup = chromeVerifier.slice(
        chromeVerifier.indexOf("await optionsPage.locator('#units').selectOption('auto');"),
        chromeVerifier.indexOf('// --- Extension-owned photo editor and local library'),
    );
    assert.match(backupSetup,
        /waitForPageCondition[\s\S]*units === 'auto'[\s\S]*SETTINGS_PATCH[\s\S]*enableGithubBackup: true/,
        'the backup fixture must settle options and use the serialized settings route');
    assert.doesNotMatch(backupSetup, /chrome\.storage\.sync\.set\(/,
        'a raw fixture replacement must not overwrite a real pending settings patch');
    assert.match(chromeVerifier, /current value:/);
    assert.match(chromeVerifier, /priorFailures: \[\.\.\.failures\]/,
        'terminal Chrome readiness errors must retain earlier accumulated surface failures');
    assert.match(chromeVerifier,
        /const mapLayers = [^;]+;[\s\S]{0,320}if \(!Array\.isArray\(mapLayers\)\) return false;/,
        'terminal Analyzer checks must wait for the separately loading map-layer seam');
    const scaleResizeProbe = chromeVerifier.slice(
        chromeVerifier.indexOf('const scalePage = await context.newPage();'),
        chromeVerifier.indexOf('await scalePage.close();'),
    );
    assert.doesNotMatch(scaleResizeProbe, /Date\.now\(\)/,
        'the scale resize must not confuse Node scheduling delay with browser latency');
    assert.match(scaleResizeProbe,
        /waitForFunction[\s\S]*timeout: 5_000[\s\S]*maxFrameGapMs < 1_000/,
        'the scale resize must retain bounded completion and in-page responsiveness checks');
    const retryProbeStart = chromeVerifier.indexOf('const unavailableCases');
    const retryProbeEnd = chromeVerifier.indexOf('const offPage = await openAscent();');
    assert.notEqual(retryProbeStart, -1);
    assert.notEqual(retryProbeEnd, -1);
    const retryProbe = chromeVerifier.slice(retryProbeStart, retryProbeEnd);
    assert.ok(retryProbe.indexOf("['retry', /temporarily unavailable/i, true]")
        < retryProbe.indexOf("['signed-out', /sign in/i, true]"),
    'the retry fixture must reuse the first already-injected Analyzer error page');
    assert.match(retryProbe,
        /if \(analyzerCase === 'retry'\) \{[\s\S]*await page\.keyboard\.press\('Enter'\);/,
        'the retry fixture must activate its already-focused proven error control');
    assert.match(retryProbe,
        /const unavailablePage = await context\.newPage\(\);[\s\S]*const page = unavailablePage;/,
        'terminal Analyzer cases must reuse one injected browser target');
    assert.doesNotMatch(retryProbe, /for \([^\n]+unavailableCases\) \{\s*const page = await context\.newPage\(\)/,
        'terminal Analyzer cases must not churn through disposable browser targets');
    assert.doesNotMatch(retryProbe, /openRetryPage|retryPage\.reload/,
        'the retry fixture must not create an unnecessary late target or mask missing injection');
    assert.ok(chromeVerifier.indexOf('await verifyTerminalAnalyzerFailures();')
        > chromeVerifier.indexOf('await sourcePage.close();'),
    'the exhaustive terminal matrix must run after sequential user-flow surfaces');
    const buddyClick = chromeVerifier.indexOf("await optionsPage.locator('#favorites-merge-buddies').click();");
    assert.notEqual(buddyClick, -1);
    const buddyReadiness = chromeVerifier.slice(Math.max(0, buddyClick - 500), buddyClick);
    assert.match(buddyReadiness, /await optionsPage\.bringToFront\(\)/);
    assert.match(buddyReadiness, /chrome\.tabs\.getCurrent\(\)\)\?\.active === true/,
        'the Buddy fallback must start from the active user-visible extension page');
    assert.match(
        chromeVerifier,
        /waitForFunction\([\s\S]*settings-backup-confirmation[\s\S]*settings and saved API keys/,
    );
    const firefoxVerifier = sources.find(
        entry => entry.verifierPath === 'scripts/verify-firefox-extension.mts'
    )!.source;
    assert.match(firefoxVerifier,
        /const profileBackupState = await driver\.wait\(async \(\) => \{[\s\S]*primary === 'Back up all ascents and TRs'/,
        'the Firefox profile-backup check must wait for asserted content, not merely its container');
    assert.match(firefoxVerifier,
        /const settingsControl = await driver\.findElement\(By\.css\('\.pbaf-settings-link'\)\);\s*\/\/[\s\S]{0,300}settingsControl\.sendKeys\(Key\.ENTER\)/,
        'the Firefox verifier must not use an intercept-prone element click for initial Settings activation');
    assert.match(firefoxVerifier,
        /const restoredFromBfcache = [\s\S]{0,900}const cleanRemount = [\s\S]{0,700}assertState\(restoredFromBfcache \|\| cleanRemount,/,
        'Firefox history traversal must accept either exact BFCache restoration or one clean remount');
    assert.match(firefoxVerifier,
        /import \{ TERRAIN_COORDINATOR_LOAD_TIMEOUT_MS \} from '\.\.\/src\/terrain\/terrain-coordinator\.ts';/,
        'the Firefox verifier must share the product terrain transaction deadline');
    assert.match(firefoxVerifier,
        /'Firefox ascent 3D extension frame',[\s\S]{0,120}TERRAIN_COORDINATOR_LOAD_TIMEOUT_MS \+ 5_000/,
        'the Firefox frame check must allow the product transaction to reach a terminal state');
    for (const verifierPath of ['scripts/verify-terrain-lod.mts', 'scripts/verify-terrain-visual.mts']) {
        const source = sources.find(entry => entry.verifierPath === verifierPath)!.source;
        assert.match(source, /manageChildProcess\(resources, chrome/,
            `${verifierPath} must attach a child error boundary before awaiting startup`);
    }
});
