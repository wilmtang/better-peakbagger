// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://popup.better-peakbagger.test

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fixtureDom, type FixtureDom } from '../helpers/fixture-dom.mts';

interface PopupMessage { type: string; [key: string]: unknown }
type PopupDom = FixtureDom;
type TimerCallback = (...args: unknown[]) => unknown;

const html = await fs.readFile(new URL('../../popup/popup.html', import.meta.url), 'utf8');
const headSource = await fs.readFile(new URL('../../dist/popup/popup-head.js', import.meta.url), 'utf8');
const source = await fs.readFile(new URL('../../dist/popup/popup.js', import.meta.url), 'utf8');
const css = await fs.readFile(new URL('../../popup/popup.css', import.meta.url), 'utf8');
const waitFor = async (condition: () => unknown) => {
    for (let attempt = 0; attempt < 50 && !condition(); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10));
    }
};

// Existing capture-path scenarios now enter through the explicit user gesture.
const startIfOffered = async (dom: PopupDom) => {
    await new Promise(resolve => setTimeout(resolve, 0));
    const action = [...dom.window.document.querySelectorAll('#state button')]
        .find(element => element.textContent === 'Capture this activity');
    action?.click();
};

test('popup stops spinner motion when the user requests reduced motion', () => {
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*{[^}]*\.spinner\s*{[^}]*animation:\s*none/s);
});

test('popup theme bootstrap loads before the stylesheet', () => {
    const dom = fixtureDom(html);
    const resources = Array.from<Element>(dom.window.document.head.querySelectorAll('script[src], link[rel="stylesheet"]'))
        .map(node => node.getAttribute('src') || node.getAttribute('href'));
    // The shared panel stylesheet comes first so popup rules of equal
    // specificity win, and both come after the theme bootstrap.
    assert.deepEqual(resources, ['popup-head.js', '../css/panel.css', '../css/experimental-mark.css', 'popup.css']);
});

test('popup paints from the cached theme and reconciles the synced preference', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    dom.window.localStorage.setItem('bpbThemePref', 'dark');
    dom.window.matchMedia = ((query: string) => ({ matches: query === '(prefers-color-scheme: dark)' })) as typeof matchMedia;
    dom.window.chrome = {
        storage: { local: { get: async () => ({}) },
            sync: { get: async () => ({ bpbSettings: { theme: 'light' } }) },
            onChanged: { addListener() {}, removeListener() {} }
        }
    };

    dom.window.eval(headSource);
    assert.equal(dom.window.document.documentElement.getAttribute('data-bpb-theme'), 'dark',
        'the synchronous cache owns the first paint');
    await waitFor(() => dom.window.document.documentElement.getAttribute('data-bpb-theme') === 'light');
    assert.equal(dom.window.localStorage.getItem('bpbThemePref'), 'light');
    dom.window.close();
});

test('popup explains both match class and confidence percentage', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'ready',
        provider: 'garmin',
        hasCachedGpx: true,
        selectedIds: [1],
        trackSummary: {
            originalPointCount: 6200,
            retainedPointCount: 3000,
            maxDeviationM: 2.4
        },
        matches: [
            {
                id: 1,
                name: 'Strong Peak',
                classification: 'strong',
                confidence: 96,
                evidence: { distanceM: 8, elevationDeltaM: 4, trackQuality: 0.98 }
            },
            {
                id: 2,
                name: 'Probable Peak',
                classification: 'probable',
                confidence: 72,
                evidence: { distanceM: 36, elevationDeltaM: 15, trackQuality: 0.91 }
            }
        ]
    };
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.deepEqual(
        [...dom.window.document.querySelectorAll('.confidence')].map(element => element.textContent),
        ['Strong · 96%', 'Probable · 72%']
    );
    assert.deepEqual(
        [...dom.window.document.querySelectorAll('.confidence')].map(element => element.getAttribute('aria-label')),
        ['Strong match · 96% confidence', 'Probable match · 72% confidence']
    );
    assert.equal(dom.window.document.getElementById('clear-capture').hidden, false);
    assert.match(dom.window.document.querySelector('.privacy-note').textContent, /coordinates, elevation, and time/);
    dom.window.close();
});

const unitsJob = {
    phase: 'ready', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
    trackSummary: { originalPointCount: 6200, retainedPointCount: 3000, maxDeviationM: 2.4 },
    matches: [{
        id: 1, name: 'Unit Peak', classification: 'strong', confidence: 96,
        evidence: { distanceM: 8, elevationDeltaM: 4, trackQuality: 0.98 }
    }]
};

const loadPopupWithUnits = async (units: string, overrides = {}) => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        storage: { local: { get: async () => ({}) },
            sync: { get: async () => ({ bpbSettings: { units, ...overrides } }), set: async () => {} },
            onChanged: { addListener() {}, removeListener() {} }
        },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return unitsJob;
                return { ok: true };
            }
        }
    };
    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => dom.window.document.querySelector('.peak-evidence'));
    return dom;
};

test('popup follows the Units setting like every other surface', async () => {
    const metric = await loadPopupWithUnits('metric');
    assert.match(metric.window.document.querySelector('.peak-evidence').textContent,
        /^8 m from summit · 4 m elevation difference/);
    assert.match(metric.window.document.getElementById('track-summary').textContent,
        /max deviation 2\.4 m/);
    metric.window.close();

    const imperial = await loadPopupWithUnits('imperial');
    assert.match(imperial.window.document.querySelector('.peak-evidence').textContent,
        /^26 ft from summit · 13 ft elevation difference/);
    assert.match(imperial.window.document.getElementById('track-summary').textContent,
        /max deviation 7\.9 ft/);
    imperial.window.close();
});

test('popup respects independent ground-distance and elevation choices', async () => {
    const dom = await loadPopupWithUnits('imperial', { distanceUnits: 'metric', elevationUnits: 'imperial', temperatureUnits: 'metric' });
    assert.match(dom.window.document.querySelector('.peak-evidence').textContent, /^8 m from summit · 13 ft elevation difference/);
    assert.match(dom.window.document.getElementById('track-summary').textContent, /max deviation 2\.4 m/);
    dom.window.close();
});

test('popup resolves auto units without a page to sniff, and never mixes systems', async () => {
    const dom = await loadPopupWithUnits('auto');
    const evidence = dom.window.document.querySelector('.peak-evidence').textContent;
    const summaryText = dom.window.document.getElementById('track-summary').textContent;
    // The popup opens over a Garmin/Strava activity, so there is no Peakbagger
    // page to follow; the shared module's documented fallback applies.
    assert.match(evidence, /ft from summit/);
    assert.doesNotMatch(evidence, /\bm from summit/);
    assert.match(summaryText, /max deviation 7\.9 ft/);
    dom.window.close();
});

test('popup reads cached results before units resolve and delays the first result paint', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    let resolveSettings!: (value: unknown) => void;
    const settings = new Promise(resolve => { resolveSettings = resolve; });
    const messages: PopupMessage[] = [];
    const diagnostics = [];
    (dom.window as { BPB_CAPTURE_DIAGNOSTICS?: boolean }).BPB_CAPTURE_DIAGNOSTICS = true;
    dom.window.console.debug = (...args: unknown[]) => diagnostics.push(args);
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        storage: { local: { get: async () => ({}) },
            sync: { get: async () => settings, set: async () => {} },
            onChanged: { addListener() {}, removeListener() {} }
        },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return unitsJob;
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => messages.some(message => message.type === 'CAPTURE_STATUS'));
    assert.equal(dom.window.document.querySelector('.peak-evidence'), null,
        'a fast worker result must not flash the fallback unit system');
    assert.match(dom.window.document.getElementById('state').textContent, /Loading your display units/);

    resolveSettings({ bpbSettings: { units: 'metric' } });
    await waitFor(() => dom.window.document.querySelector('.peak-evidence'));
    assert.match(dom.window.document.querySelector('.peak-evidence').textContent, /^8 m from summit/);
    assert.equal(diagnostics.length, 0, 'Reading cached results is not a new capture admission');
    dom.window.close();
});

test('popup discards the cached GPX before offering a fresh capture', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'ready', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
        trackSummary: { originalPointCount: 6200, retainedPointCount: 3000, maxDeviationM: 2.4 },
        matches: [{
            id: 1, name: 'Strong Peak', classification: 'strong', confidence: 96,
            evidence: { distanceM: 8, elevationDeltaM: 4, trackQuality: 0.98 }
        }]
    };
    const messages: PopupMessage[] = [];
    let captureStarts = 0;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START') {
                    captureStarts++;
                    return job;
                }
                if (message.type === 'CAPTURE_STATUS') return job;
                if (message.type === 'CAPTURE_CLEAR') return { ok: true, removedGpx: true, removedDraftCount: 1 };
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => !dom.window.document.getElementById('clear-capture').hidden);
    dom.window.document.getElementById('clear-capture').click();
    await waitFor(() => /Captured track data deleted/.test(dom.window.document.getElementById('state').textContent));

    assert.ok(messages.some(message => message.type === 'CAPTURE_CLEAR' && message.tabId === 9));
    assert.equal(dom.window.document.getElementById('results').hidden, true);
    const captureAgain = [...dom.window.document.querySelectorAll('#state button')]
        .find(element => element.textContent === 'Capture again');
    assert.ok(captureAgain);
    captureAgain.click();
    await waitFor(() => captureStarts === 1 && !dom.window.document.getElementById('results').hidden);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(captureStarts, 1);
    dom.window.close();
});

test('popup presents a trackless manual activity as a neutral retryable state', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        id: 'no-gps-job',
        phase: 'no-gps',
        provider: 'strava',
        hasCachedGpx: false,
        message: 'This activity has no recorded route to capture. Manually created activities need recorded track data before a GPX can be generated.'
    };
    const captureStarts: PopupMessage[] = [];
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START') captureStarts.push(message);
                return job;
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => /No GPS track on this activity/.test(dom.window.document.getElementById('state').textContent));

    const card = dom.window.document.querySelector('.state-card');
    assert.equal(card.classList.contains('error'), false);
    assert.equal(dom.window.document.getElementById('results').hidden, true);
    assert.match(card.textContent, /Manually created activities/);
    const checkAgain = [...card.querySelectorAll('button')].find(element => element.textContent === 'Check again');
    assert.ok(checkAgain);
    assert.equal(checkAgain.classList.contains('primary'), true);
    checkAgain.click();
    await waitFor(() => captureStarts.length === 1);
    assert.equal(captureStarts[0].force, true);
    await new Promise(resolve => setTimeout(resolve, 30));
    dom.window.close();
});

test('popup lets a no-match capture bypass the cached terminal job and check again', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        id: 'no-matches-job',
        phase: 'no-matches',
        provider: 'garmin',
        hasCachedGpx: true
    };
    const captureStarts: PopupMessage[] = [];
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START') captureStarts.push(message);
                return job;
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => /No confident summit matches/.test(dom.window.document.getElementById('state').textContent));

    const card = dom.window.document.querySelector('.state-card');
    assert.match(card.textContent, /Only Strong and Probable matches are shown/);
    assert.doesNotMatch(card.textContent, /Possible|weak/);
    const checkAgain = [...card.querySelectorAll('button')].find(element => element.textContent === 'Check again');
    assert.ok(checkAgain);
    assert.equal(checkAgain.classList.contains('primary'), true);
    checkAgain.click();
    await waitFor(() => captureStarts.length === 1);
    assert.equal(captureStarts[0].force, true);
    await new Promise(resolve => setTimeout(resolve, 30));
    dom.window.close();
});

test('popup locks the selection in the same turn the drafts open', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const matches = [
        {
            id: 1, name: 'First Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        },
        {
            id: 2, name: 'Second Peak', classification: 'probable', confidence: 75,
            evidence: { distanceM: 30, elevationDeltaM: 10, trackQuality: 0.9 }
        }
    ];
    // The worker hands back a fresh object per message, the way publicJob() does.
    const job = (phase: string) => ({
        phase, provider: 'garmin', hasCachedGpx: true, selectedIds: [1, 2],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: matches.map(match => ({ ...match }))
    });
    let phase = 'ready';
    const messages: PopupMessage[] = [];
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job(phase);
                if (message.type === 'CAPTURE_OPEN_DRAFTS') {
                    phase = 'opened';
                    return { tabIds: [20, 21], reused: false, job: job(phase) };
                }
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    const lockHint = dom.window.document.getElementById('selection-lock-hint');
    await waitFor(() => openButton.textContent === 'Open 2 drafts');
    assert.equal(lockHint.hidden, true);

    openButton.click();
    await waitFor(() => openButton.textContent === 'Show opened drafts');

    // Without a reopen: the lock affordances engage and the deselect is refused.
    const checkboxes = [...dom.window.document.querySelectorAll('#peak-list input')];
    assert.ok(checkboxes.every(checkbox => checkbox.disabled), 'checkboxes lock on open');
    assert.equal(lockHint.hidden, false, 'the lock hint explains why');
    assert.equal(openButton.disabled, false);

    const selectionsBefore = messages.filter(message => message.type === 'CAPTURE_SELECTION').length;
    checkboxes[1].checked = false;
    checkboxes[1].dispatchEvent(new dom.window.Event('change'));
    assert.equal(openButton.textContent, 'Show opened drafts', 'no "Open 1 draft" promise after opening');
    assert.equal(
        messages.filter(message => message.type === 'CAPTURE_SELECTION').length,
        selectionsBefore,
        'no selection write is sent once the drafts exist'
    );
    dom.window.close();
});

test('popup keeps a persisted opening generation visibly locked', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const messages: PopupMessage[] = [];
    const job = {
        phase: 'opening', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [{
            id: 1, name: 'One Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        }]
    };
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return structuredClone(job);
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Opening drafts…');
    assert.equal(openButton.getAttribute('aria-disabled'), 'true');
    assert.equal(dom.window.document.querySelector('#peak-list input').disabled, true);
    assert.equal(dom.window.document.getElementById('selection-lock-hint').hidden, false);
    assert.equal(messages.some(message => message.type === 'CAPTURE_SELECTION'), false);
    dom.window.close();
});

test('popup reports a grouping failure in the status line, not on the primary button', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = (phase: string) => ({
        phase, provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [{
            id: 1, name: 'One Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        }]
    });
    let phase = 'ready';
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job(phase);
                if (message.type === 'CAPTURE_OPEN_DRAFTS') {
                    phase = 'opened';
                    return { tabIds: [20], reused: false, groupWarning: true, job: job(phase) };
                }
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    const openNote = dom.window.document.getElementById('open-note');
    await waitFor(() => openButton.textContent === 'Open 1 draft');
    openButton.click();
    await waitFor(() => openNote.hidden === false);

    assert.match(openNote.textContent, /didn’t group the tabs/);
    assert.equal(openNote.getAttribute('role'), 'status');
    assert.equal(openButton.textContent, 'Show opened drafts',
        'the primary action keeps a label, not a status message');
    assert.equal(openButton.disabled, false);
    dom.window.close();
});

test('popup locks an opened selection and keeps its existing drafts discoverable', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'opened', provider: 'strava', hasCachedGpx: true, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [
            {
                id: 1, name: 'Opened Peak', classification: 'strong', confidence: 95,
                evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
            },
            {
                id: 2, name: 'Other Peak', classification: 'probable', confidence: 75,
                evidence: { distanceM: 30, elevationDeltaM: 10, trackQuality: 0.9 }
            }
        ]
    };
    const messages: PopupMessage[] = [];
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                if (message.type === 'CAPTURE_OPEN_DRAFTS') return { tabIds: [20], reused: true };
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Show opened drafts');
    assert.equal(openButton.disabled, false);
    const checkboxes = [...dom.window.document.querySelectorAll('#peak-list input')];
    assert.ok(checkboxes.every(checkbox => checkbox.disabled));
    assert.equal(dom.window.document.getElementById('selection-lock-hint').hidden, false);
    checkboxes[1].checked = true;
    checkboxes[1].dispatchEvent(new dom.window.Event('change'));
    assert.equal(openButton.textContent, 'Show opened drafts');
    assert.equal(messages.some(message => message.type === 'CAPTURE_SELECTION'), false);
    openButton.click();
    await waitFor(() => messages.some(message => message.type === 'CAPTURE_OPEN_DRAFTS'));
    await waitFor(() => openButton.textContent === 'Show opened drafts');
    assert.equal(openButton.textContent, 'Show opened drafts');
    assert.equal(openButton.disabled, false);
    dom.window.close();
});

test('popup keeps previewed drafts reachable for manual review and Save', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'previewed', provider: 'garmin', hasCachedGpx: false, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [{
            id: 1, name: 'Previewed Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        }]
    };
    const messages: PopupMessage[] = [];
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                if (message.type === 'CAPTURE_OPEN_DRAFTS') return { tabIds: [20], reused: true };
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Show opened drafts');
    assert.equal(openButton.disabled, false);
    assert.equal(dom.window.document.querySelector('#peak-list input').disabled, true);
    openButton.click();
    await waitFor(() => messages.some(message => message.type === 'CAPTURE_OPEN_DRAFTS'));
    await waitFor(() => openButton.textContent === 'Show opened drafts' && !openButton.disabled);
    assert.equal(openButton.textContent, 'Show opened drafts');
    assert.equal(openButton.disabled, false);
    dom.window.close();
});

test('popup explains when every previewed draft tab is gone and offers recovery', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'previewed', provider: 'strava', hasCachedGpx: false, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [{
            id: 1, name: 'Closed Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        }]
    };
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                // The worker reports a route failure as data, not as a rejected
                // message: openDrafts() throws a public error, and the onMessage
                // boundary turns it into this response. Rejection is reserved
                // for the transport, which is covered separately below.
                if (message.type === 'CAPTURE_OPEN_DRAFTS') {
                    return {
                        phase: 'error',
                        error: {
                            code: 'job-expired',
                            message: 'Capture results are no longer available. Capture the activity again.'
                        }
                    };
                }
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Show opened drafts');
    openButton.click();
    await waitFor(() => !dom.window.document.getElementById('open-note').hidden);
    assert.match(dom.window.document.getElementById('open-note').textContent, /Capture the activity again/);
    assert.equal(dom.window.document.getElementById('results').hidden, false);
    assert.equal(dom.window.document.querySelector('.peak-name').textContent, 'Closed Peak');
    assert.equal(openButton.textContent, 'Show opened drafts');
    assert.equal(openButton.disabled, false);
    dom.window.close();
});

test('popup restores the singular draft label after opening fails', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const job = {
        phase: 'ready', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
        trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
        matches: [{
            id: 1, name: 'One Peak', classification: 'strong', confidence: 95,
            evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
        }]
    };
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                if (message.type === 'CAPTURE_OPEN_DRAFTS') throw new Error('Opening failed.');
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Open 1 draft');
    openButton.click();
    await waitFor(() => !dom.window.document.getElementById('open-note').hidden);
    assert.equal(openButton.textContent, 'Open 1 draft');
    assert.equal(openButton.disabled, false);
    dom.window.close();
});

test('popup rides out a transient poll failure instead of declaring the capture dead', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const nativeSetTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = ((callback: TimerCallback, delay: number, ...args: unknown[]) =>
        nativeSetTimeout(callback, delay === 450 ? 3 : delay, ...args)) as typeof setTimeout;
    const warnings: string[] = [];
    dom.window.console = { ...dom.window.console, warn: (...args: unknown[]) => warnings.push(args.join(' ')) };
    // Two torn-down-worker ticks in the middle of an in-progress capture.
    let statusCalls = 0;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_STATUS') {
                    statusCalls++;
                    if (statusCalls === 2 || statusCalls === 3) {
                        throw new Error('Could not establish connection. Receiving end does not exist.');
                    }
                    return statusCalls > 4
                        ? {
                            phase: 'ready', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
                            trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
                            matches: [{
                                id: 1, name: 'Late Peak', classification: 'strong', confidence: 95,
                                evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
                            }]
                        }
                        : { phase: 'finding-peaks', provider: 'garmin' };
                }
                if (message.type === 'CAPTURE_START') {
                    await new Promise(resolve => nativeSetTimeout(resolve, 200));
                    return { phase: 'finding-peaks', provider: 'garmin' };
                }
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const state = dom.window.document.getElementById('state');
    await waitFor(() => statusCalls >= 3);
    assert.doesNotMatch(state.textContent, /Capture stopped/,
        'a failed tick is not evidence the capture died');
    assert.doesNotMatch(state.textContent, /Receiving end does not exist/,
        'runtime-messaging internals are never shown as an explanation');
    assert.ok(warnings.some(line => /Receiving end does not exist/.test(line)),
        'the cause is logged for diagnosis instead');

    // The popup recovers on its own once the worker answers again.
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Open 1 draft');
    assert.equal(openButton.textContent, 'Open 1 draft');
    dom.window.close();
});

test('popup gives up on a sustained poll outage with recoverable, plain copy', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const nativeSetTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = ((callback: TimerCallback, delay: number, ...args: unknown[]) =>
        nativeSetTimeout(callback, delay === 450 ? 3 : delay, ...args)) as typeof setTimeout;
    dom.window.console = { ...dom.window.console, warn: () => {} };
    const starts: unknown[] = [];
    let initialStatus = true;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_STATUS') {
                    if (initialStatus) { initialStatus = false; return null; }
                    throw new Error('Could not establish connection. Receiving end does not exist.');
                }
                if (message.type === 'CAPTURE_START') {
                    starts.push(message.force);
                    await new Promise(resolve => nativeSetTimeout(resolve, 500));
                    return { phase: 'finding-peaks', provider: 'garmin' };
                }
                return { ok: true };
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const state = dom.window.document.getElementById('state');
    await waitFor(() => /Couldn’t reach the extension/.test(state.textContent));
    assert.match(state.textContent, /The capture may still be running/);
    assert.doesNotMatch(state.textContent, /Receiving end does not exist/);

    const checkAgain = [...state.querySelectorAll('button')]
        .find(element => element.textContent === 'Check again');
    assert.ok(checkAgain, 'the outage state offers a way back');
    checkAgain.click();
    await waitFor(() => starts.length === 2);
    assert.equal(starts[1], false,
        'checking again must not force-restart a capture that may be nearly done');
    dom.window.close();
});

test('popup stops status polling when capture finishes without storing a job', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const nativeSetTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = ((callback: TimerCallback, delay: number, ...args: unknown[]) =>
        nativeSetTimeout(callback, delay === 450 ? 5 : delay, ...args)) as typeof setTimeout;
    let statusCalls = 0;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_STATUS') {
                    statusCalls++;
                    return null;
                }
                if (message.type === 'CAPTURE_START') {
                    await new Promise(resolve => nativeSetTimeout(resolve, 20));
                    return {
                        phase: 'error',
                        error: { code: 'unsupported', message: 'Open a supported activity first.' }
                    };
                }
                return null;
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => /Open a Garmin Connect or Strava activity/.test(
        dom.window.document.getElementById('state').textContent));
    await new Promise(resolve => setTimeout(resolve, 20));
    const stoppedAt = statusCalls;
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.ok(stoppedAt > 0, 'the popup should check for an initially persisted job');
    assert.equal(statusCalls, stoppedAt, 'null status responses must not keep rearming after capture ends');
    dom.window.close();
});

test('popup names each capture stage and shows bounded summit-area progress', async () => {
    const cases = [
        ['validating-activity', 'Checking this activity…', 'supported activity'],
        ['waiting-provider', 'Waiting for the activity…', 'Loading the provider page'],
        ['verifying-ownership', 'Verifying ownership…', 'activity author'],
        ['checking-peakbagger', 'Checking Peakbagger…', 'before accessing any GPS coordinates'],
        ['exporting-gpx', 'Getting the GPS track…', 'signed-in provider page'],
        ['processing-track', 'Processing the track…', 'route fields'],
        ['searching-summits', 'Searching summit areas…', '3 of 8 areas checked'],
        ['preparing-results', 'Preparing detected ascents…', 'private review list'],
    ];
    for (const [phase, title, detail] of cases) {
        const dom = fixtureDom(html, {
            url: 'https://popup.better-peakbagger.test/popup/popup.html',
            runScripts: 'outside-only'
        });
        const job = {
            phase,
            provider: 'garmin',
            ...(phase === 'searching-summits' ? { progress: { completed: 3, total: 8 } } : {}),
        };
        dom.window.chrome = {
            tabs: { query: async () => [{ id: 9 }] },
            runtime: {
                sendMessage: async (message: PopupMessage) => {
                    if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                    return { ok: true };
                },
            },
        };
        dom.window.eval(source);
        await startIfOffered(dom);
        const state = dom.window.document.getElementById('state');
        await waitFor(() => state.textContent.includes(title));
        assert.match(state.textContent, new RegExp(detail));
        assert.deepEqual([...state.querySelectorAll('button')].map(item => item.textContent), ['Cancel']);
        dom.window.close();
    }
});

test('popup shows a neutral unsupported-page state with discoverable Settings', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    let settingsOpens = 0;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            openOptionsPage: async () => { settingsOpens++; },
            sendMessage: async (message: PopupMessage) => message.type === 'CAPTURE_STATUS' ? null : {
                phase: 'error',
                error: { code: 'unsupported', message: 'Open a supported activity first.' }
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => /Open an activity to begin/.test(dom.window.document.getElementById('state').textContent));

    const card = dom.window.document.querySelector('.state-card');
    assert.equal(card.classList.contains('empty'), true);
    assert.equal(card.classList.contains('error'), false);
    assert.equal(dom.window.document.getElementById('provider-label').textContent, 'Capture this activity');
    assert.match(card.textContent, /Garmin Connect or Strava activity/);

    const headerSettings = dom.window.document.getElementById('open-settings');
    assert.equal(headerSettings.getAttribute('aria-label'), 'Open Settings');
    headerSettings.click();
    Array.from<HTMLElement>(card.querySelectorAll('button')).find(button => button.textContent === 'Settings')!.click();
    await waitFor(() => settingsOpens === 2);
    dom.window.close();
});

test('popup turns a Peakbagger human check into a direct recovery flow', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const opened: Record<string, unknown>[] = [];
    const starts: unknown[] = [];
    const job = {
        phase: 'error',
        provider: 'garmin',
        error: {
            code: 'cloudflare',
            message: 'Peakbagger is asking for a human check. Open Peakbagger, complete the check, then try again.'
        }
    };
    dom.window.chrome = {
        tabs: {
            query: async () => [{ id: 9 }],
            create: async (details: Record<string, unknown>) => { opened.push(details); return { id: 10, ...details }; }
        },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START') {
                    starts.push(message.force);
                    return job;
                }
                return null;
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const state = dom.window.document.getElementById('state');
    await waitFor(() => /Peakbagger needs a human check/.test(state.textContent));

    const actions = [...state.querySelectorAll('button')];
    assert.deepEqual(actions.map(action => action.textContent), ['Open Peakbagger']);
    assert.equal(actions[0].classList.contains('primary'), true,
        'completing the blocking check is the obvious primary action');
    actions[0].click();
    await waitFor(() => opened.length === 1);
    assert.equal(opened[0].url, 'https://www.peakbagger.com/Default.aspx');

    assert.deepEqual(starts, [false]);
    dom.window.close();
});

test('popup focuses the exact preserved Peakbagger challenge instead of opening a duplicate', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const opened: Record<string, unknown>[] = [];
    const messages: PopupMessage[] = [];
    const job = {
        phase: 'error',
        provider: 'strava',
        error: {
            code: 'cloudflare',
            recoveryTabId: 44,
        },
    };
    dom.window.chrome = {
        tabs: {
            query: async () => [{ id: 9 }],
            create: async (details: Record<string, unknown>) => { opened.push(details); },
        },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS') return job;
                if (message.type === 'CAPTURE_FOCUS_RECOVERY') return { ok: true, tabId: 44 };
                return null;
            },
        },
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    const state = dom.window.document.getElementById('state');
    await waitFor(() => /Peakbagger needs a human check/.test(state.textContent));
    state.querySelector('button').click();
    await waitFor(() => messages.some(message => message.type === 'CAPTURE_FOCUS_RECOVERY'));
    assert.deepEqual(opened, []);
    assert.deepEqual(
        JSON.parse(JSON.stringify(messages.find(message => message.type === 'CAPTURE_FOCUS_RECOVERY'))),
        { type: 'CAPTURE_FOCUS_RECOVERY', tabId: 9 },
    );
    dom.window.close();
});

test('popup names Peakbagger transport failures and offers direct recovery', async () => {
    const cases = [
        {
            code: 'peakbagger-tab-load-timeout',
            title: 'Peakbagger didn’t finish loading',
            message: 'Open or reload Peakbagger, wait for it to finish, then select Better Peakbagger again.',
        },
        {
            code: 'peakbagger-response-invalid',
            title: 'Peakbagger response changed',
            message: 'Reload Peakbagger once. If capture still fails, Better Peakbagger may need an update.',
        },
    ];

    for (const item of cases) {
        const dom = fixtureDom(html, {
            url: 'https://popup.better-peakbagger.test/popup/popup.html',
            runScripts: 'outside-only'
        });
        const opened: Record<string, unknown>[] = [];
        const starts: unknown[] = [];
        const job = { phase: 'error', provider: 'garmin', error: item };
        dom.window.chrome = {
            tabs: {
                query: async () => [{ id: 9 }],
                create: async (details: Record<string, unknown>) => { opened.push(details); return { id: 10, ...details }; }
            },
            runtime: {
                sendMessage: async (message: PopupMessage) => {
                    if (message.type === 'CAPTURE_START') {
                        starts.push(message.force);
                        return job;
                    }
                    return null;
                }
            }
        };

        dom.window.eval(source);
        await startIfOffered(dom);
        const state = dom.window.document.getElementById('state');
        await waitFor(() => state.textContent.includes(item.message));

        assert.equal(state.querySelector('.state-title').textContent, item.title);
        const actions = [...state.querySelectorAll('button')];
        assert.deepEqual(actions.map(action => action.textContent), ['Open Peakbagger']);
        assert.equal(actions[0].classList.contains('primary'), true);
        actions[0].click();
        await waitFor(() => opened.length === 1);
        assert.equal(opened[0].url, 'https://www.peakbagger.com/Default.aspx');
        assert.deepEqual(starts, [false]);
        dom.window.close();
    }
});

test('popup recovery actions match the shared capture error policy', async t => {
    const cases = [
        {
            code: 'provider-human-check',
            title: 'Your activity provider needs a human check',
            action: 'Return to Garmin',
            invoked: (calls: Record<string, unknown[]>) => calls.updates.length === 1,
        },
        {
            code: 'provider-response-changed',
            title: 'The activity response changed',
            action: 'Reload activity',
            invoked: (calls: Record<string, unknown[]>) => calls.reloads.length === 1,
        },
        {
            code: 'provider-unavailable',
            title: 'Your activity provider is unavailable',
            action: 'Try again',
            invoked: (calls: Record<string, unknown[]>) => calls.starts.length === 2,
        },
        {
            code: 'provider-rate-limited',
            title: 'Garmin request limit reached',
            action: null,
            retryAt: Date.now() + 60000,
            invoked: () => true,
        },
        {
            code: 'gpx-too-large',
            title: 'This GPX is too large',
            message: 'The GPX exceeds the exact safe limit.',
            action: null,
            invoked: () => true,
        },
    ];

    for (const item of cases) {
        await t.test(item.code, async () => {
            const dom = fixtureDom(html, {
                url: 'https://popup.better-peakbagger.test/popup/popup.html',
                runScripts: 'outside-only'
            });
            const calls = { updates: [] as unknown[][], reloads: [] as unknown[][], starts: [] as unknown[] };
            const job = {
                phase: 'error',
                provider: 'garmin',
                error: {
                    code: item.code,
                    message: item.message || 'UNTRUSTED_DRIFTED_COPY',
                    ...(item.retryAt ? { retryAt: item.retryAt } : {}),
                },
            };
            dom.window.chrome = {
                tabs: {
                    query: async () => [{ id: 9 }],
                    update: async (...args: unknown[]) => { calls.updates.push(args); },
                    reload: async (...args: unknown[]) => { calls.reloads.push(args); },
                    create: async () => ({ id: 10 }),
                },
                runtime: {
                    sendMessage: async (message: PopupMessage) => {
                        if (message.type === 'CAPTURE_STATUS') return null;
                        if (message.type === 'CAPTURE_START') calls.starts.push(message.force);
                        return job;
                    },
                },
            };

            dom.window.eval(source);
            await startIfOffered(dom);
            const state = dom.window.document.getElementById('state');
            await waitFor(() => state.textContent.includes(item.title));
            const actions = [...state.querySelectorAll('button')];
            assert.deepEqual(actions.map(action => action.textContent), item.action ? [item.action] : []);
            assert.doesNotMatch(state.textContent, /UNTRUSTED_DRIFTED_COPY/);
            if (item.code === 'gpx-too-large') assert.match(state.textContent, /exact safe limit/);
            if (item.retryAt) assert.match(state.textContent, /Try again after/);
            actions[0]?.click();
            await waitFor(() => item.invoked(calls));
            assert.deepEqual(calls.starts.slice(0, 1), [false]);
            dom.window.close();
        });
    }
});

test('export recovery reopens only the captured provider activity and preserves the source tab', async t => {
    for (const provider of ['garmin', 'strava']) {
        for (const code of ['provider-session-not-ready', 'provider-download-failed', 'provider-export-failed']) {
            await t.test(`${provider}: ${code}`, async () => {
                const dom = fixtureDom(html, {
                    url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only',
                });
                const created: Record<string, unknown>[] = [];
                const starts: unknown[] = [];
                const destructive: string[] = [];
                const job = { phase: 'error', provider, activityId: '777', error: { code } };
                dom.window.chrome = {
                    tabs: {
                        query: async () => [{ id: 9, windowId: 4, index: 2, url: 'https://unrelated.example/?PRIVATE_QUERY' }],
                        create: async (details: Record<string, unknown>) => { created.push(details); return { id: 10 }; },
                        reload: async () => destructive.push('reload'),
                        remove: async () => destructive.push('remove'),
                        update: async () => destructive.push('update'),
                    },
                    runtime: {
                        sendMessage: async (message: PopupMessage) => {
                            if (message.type === 'CAPTURE_START') starts.push(message);
                            return job;
                        },
                    },
                };
                dom.window.eval(source);
                const state = dom.window.document.getElementById('state');
                await waitFor(() => state.querySelector('button')?.textContent === 'Reopen activity');
                state.querySelector('button').click();
                await waitFor(() => created.length === 1);
                assert.deepEqual(JSON.parse(JSON.stringify(created)), [{
                    url: provider === 'garmin' ? 'https://connect.garmin.com/app/activity/777'
                        : 'https://www.strava.com/activities/777',
                    windowId: 4, index: 3,
                }]);
                assert.deepEqual(destructive, [], 'the source may contain unsaved notes');
                assert.equal(starts.length, 0, 'reopening cached failure does not start another capture');
                job.activityId = '777?PRIVATE_QUERY';
                state.querySelector('button').click();
                assert.equal(created.length, 1, 'unvalidated activity URLs must not be opened');
                dom.window.close();
            });
        }
    }
});

test('popup can cancel an in-progress capture without retaining track data', async () => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    const messages: PopupMessage[] = [];
    let finishStart!: (value: unknown) => void;
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: (message: PopupMessage) => {
                messages.push(message);
                if (message.type === 'CAPTURE_START') return new Promise(resolve => { finishStart = resolve; });
                if (message.type === 'CAPTURE_STATUS') return Promise.resolve(messages.filter(m => m.type === 'CAPTURE_STATUS').length === 1 ? null : { phase: 'checking-peakbagger', provider: 'strava' });
                if (message.type === 'CAPTURE_CANCEL') return Promise.resolve({ ok: true, cancelled: true, job: null });
                return Promise.resolve(null);
            }
        }
    };

    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => Array.from<HTMLElement>(dom.window.document.querySelectorAll('#state button'))
        .some(button => button.textContent === 'Cancel'));
    Array.from<HTMLElement>(dom.window.document.querySelectorAll('#state button'))
        .find(button => button.textContent === 'Cancel')!.click();
    await waitFor(() => /No track data from this capture was kept/.test(dom.window.document.getElementById('state').textContent));

    assert.ok(messages.some(message => message.type === 'CAPTURE_CANCEL' && message.tabId === 9));
    assert.ok(Array.from<HTMLElement>(dom.window.document.querySelectorAll('#state button'))
        .some(button => button.textContent === 'Start again'));
    finishStart(null);
    dom.window.close();
});

for (const obsoleteReply of ['progress', 'failure']) {
    test(`cancelled capture ignores obsolete status and start ${obsoleteReply} replies`, async t => {
        const dom = fixtureDom(html, {
            url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only',
        });
        t.after(() => dom.window.close());
        const nativeSet = dom.window.setTimeout.bind(dom.window);
        let scheduledPolls = 0;
        dom.window.setTimeout = ((fn: TimerCallback, delay: number, ...args: unknown[]) => {
            if (delay === 450) scheduledPolls++;
            return nativeSet(fn, delay === 450 ? 1 : delay, ...args);
        }) as typeof setTimeout;
        let finishStart!: (value: unknown) => void, failStart!: (reason: Error) => void, finishPoll!: (value: unknown) => void, failPoll!: (reason: Error) => void;
        const start = new Promise((resolve, reject) => { finishStart = resolve; failStart = reject; });
        const status = new Promise((resolve, reject) => { finishPoll = resolve; failPoll = reject; });
        const progress = { phase: 'exporting-gpx', provider: 'garmin' };
        let polls = 0;
        dom.window.chrome = {
            tabs: { query: async () => [{ id: 9 }] },
            runtime: { sendMessage: (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START') return start;
                if (message.type === 'CAPTURE_STATUS') return ++polls === 1 ? Promise.resolve(null) : polls === 2
                    ? Promise.resolve(progress) : status;
                return Promise.resolve({ ok: true });
            } },
        };
        dom.window.eval(source);
        await startIfOffered(dom);
        await waitFor(() => polls === 3);
        assert.equal(polls, 3);
        [...dom.window.document.querySelectorAll('#state button')]
            .find(button => button.textContent === 'Cancel')!.click();
        await waitFor(() => /Capture cancelled/.test(stateText(dom)));
        if (obsoleteReply === 'failure') {
            failStart(new Error('old start unavailable')); failPoll(new Error('old status unavailable'));
        } else { finishStart(unitsJob); finishPoll(progress); }
        await Promise.allSettled([start, status]);
        await new Promise(resolve => nativeSet(resolve, 0));
        assert.match(stateText(dom), /Capture cancelled/);
        assert.equal(dom.window.document.querySelector('.spinner'), null);
        assert.equal(scheduledPolls, 1, 'obsolete responses cannot restart polling');
    });
}

for (const action of ['clear', 'open']) {
    test(`${action} results cannot be overwritten by a late capture-start result`, async t => {
        let finishStart!: (value: unknown) => void;
        const start = new Promise(resolve => { finishStart = resolve; });
        const dom = fixtureDom(html, {
            url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only',
        });
        t.after(() => dom.window.close());
        dom.window.chrome = {
            tabs: { query: async () => [{ id: 9 }] },
            runtime: { sendMessage: async (message: PopupMessage) => {
                if (message.type === 'CAPTURE_START') return start;
                if (message.type === 'CAPTURE_STATUS') return unitsJob;
                if (message.type === 'CAPTURE_OPEN_DRAFTS') return { job: { ...unitsJob, phase: 'opened' } };
                return { ok: true };
            } },
        };
        dom.window.eval(source);
        await startIfOffered(dom);
        const doc = dom.window.document;
        await waitFor(() => doc.querySelector('.peak-row'));
        doc.getElementById(action === 'clear' ? 'clear-capture' : 'open-drafts').click();
        await waitFor(() => action === 'clear'
            ? /Captured track data deleted/.test(stateText(dom))
            : doc.getElementById('open-drafts').textContent === 'Show opened drafts');
        finishStart(unitsJob);
        await start;
        await new Promise(resolve => dom.window.setTimeout(resolve, 0));
        if (action === 'clear') {
            assert.match(stateText(dom), /Captured track data deleted/);
            assert.equal(doc.getElementById('results').hidden, true);
        } else {
            assert.equal(doc.getElementById('open-drafts').textContent, 'Show opened drafts');
            assert.equal(doc.querySelector('.peak-row input').disabled, true);
        }
    });
}

// Every popup action reaches the worker through runtime messaging, and that
// transport rejects with browser-internal text when the MV3 worker is not
// reachable ("Could not establish connection. Receiving end does not exist.").
// poll() and beginCapture() already discard it; these three action handlers
// used to render it verbatim as the explanation for a failed action. A worker
// *answer* that reports a failure is product copy and must still be shown, so
// both directions are pinned here.
const WORKER_UNREACHABLE = 'Could not establish connection. Receiving end does not exist.';

const readyJob = {
    phase: 'ready', provider: 'garmin', hasCachedGpx: true, selectedIds: [1],
    trackSummary: { originalPointCount: 2, retainedPointCount: 2, maxDeviationM: 0 },
    matches: [{
        id: 1, name: 'One Peak', classification: 'strong', confidence: 95,
        evidence: { distanceM: 5, elevationDeltaM: 2, trackQuality: 1 }
    }]
};

const mountPopup = (respond: (message: PopupMessage) => unknown, job: Record<string, unknown> | null = readyJob) => {
    const dom = fixtureDom(html, {
        url: 'https://popup.better-peakbagger.test/popup/popup.html',
        runScripts: 'outside-only'
    });
    dom.window.chrome = {
        tabs: { query: async () => [{ id: 9 }] },
        runtime: {
            sendMessage: async (message: PopupMessage) => {
                // Without a job, the case answers its own capture requests.
                if (job && (message.type === 'CAPTURE_START' || message.type === 'CAPTURE_STATUS')) return job;
                return respond(message);
            }
        }
    };
    dom.window.eval(source);
    return dom;
};

const stateText = (dom: PopupDom) => dom.window.document.getElementById('state').textContent;

test('an unreachable worker never explains a failed popup action with messaging internals', async () => {
    const actions = [
        { type: 'CAPTURE_OPEN_DRAFTS', control: 'open-drafts', ready: (node: Element) => node.textContent === 'Open 1 draft' },
        { type: 'CAPTURE_CLEAR', control: 'clear-capture', ready: (node: HTMLElement) => node.hidden === false },
    ];
    for (const { type, control: controlId, ready } of actions) {
        const dom = mountPopup((message: PopupMessage) => {
            if (message.type === type) throw new Error(WORKER_UNREACHABLE);
            return { ok: true };
        });
        const control = dom.window.document.getElementById(controlId);
        await waitFor(() => ready(control));
        control.click();
        await waitFor(() => /Try again in a moment/.test(dom.window.document.getElementById('open-note').textContent));

        assert.doesNotMatch(dom.window.document.getElementById('open-note').textContent, /Receiving end does not exist/,
            `${type}: browser messaging internals reached the popup`);
        assert.match(dom.window.document.getElementById('open-note').textContent, /The extension couldn’t be reached\. Try again in a moment\./,
            `${type}: the transport failure needs plain, recoverable copy`);
        assert.equal(dom.window.document.getElementById('results').hidden, false,
            `${type}: retain results and the original actions for recovery`);
        assert.equal(control.disabled, false);
        dom.window.close();
    }
});

test('an unreachable worker does not explain a failed cancel with messaging internals', async () => {
    const dom = mountPopup((message: PopupMessage) => {
        if (message.type === 'CAPTURE_CANCEL') throw new Error(WORKER_UNREACHABLE);
        return { ok: true };
    }, { phase: 'checking-peakbagger', provider: 'strava' });
    await waitFor(() => [...dom.window.document.querySelectorAll('#state button')]
        .some(button => button.textContent === 'Cancel'));
    [...dom.window.document.querySelectorAll('#state button')]
        .find(button => button.textContent === 'Cancel')!.click();
    await waitFor(() => /Couldn’t cancel capture/.test(stateText(dom)));

    assert.doesNotMatch(stateText(dom), /Receiving end does not exist/);
    assert.match(stateText(dom), /The extension couldn’t be reached\. Try again in a moment\./);
    dom.window.close();
});

test('a failure the worker itself reports keeps its own copy on screen', async () => {
    // The other half of the boundary: a route that answers with a public error,
    // or a job that comes back in phase 'error', is describing something the
    // user can act on. Replacing that with the transport sentence would be the
    // opposite regression.
    const dom = mountPopup((message: PopupMessage) => {
        if (message.type === 'CAPTURE_OPEN_DRAFTS') {
            return {
                phase: 'error',
                error: { code: 'job-expired', message: 'Capture results are no longer available. Capture the activity again.' }
            };
        }
        return { ok: true };
    });
    const openButton = dom.window.document.getElementById('open-drafts');
    await waitFor(() => openButton.textContent === 'Open 1 draft');
    openButton.click();
    await waitFor(() => !dom.window.document.getElementById('open-note').hidden);

    assert.match(dom.window.document.getElementById('open-note').textContent, /Capture results are no longer available/);
    assert.doesNotMatch(dom.window.document.getElementById('open-note').textContent, /couldn’t be reached/);
    dom.window.close();
});

test('a worker-reported delete failure keeps its own copy on screen', async () => {
    const dom = mountPopup((message: PopupMessage) => {
        if (message.type === 'CAPTURE_CLEAR') {
            return { ok: false, error: { code: 'capture-busy', message: 'Wait for the current capture to finish before discarding it.' } };
        }
        return { ok: true };
    });
    const clearButton = dom.window.document.getElementById('clear-capture');
    await waitFor(() => clearButton.hidden === false);
    clearButton.click();
    await waitFor(() => !dom.window.document.getElementById('open-note').hidden);

    assert.match(dom.window.document.getElementById('open-note').textContent, /Wait for the current capture to finish/);
    assert.doesNotMatch(dom.window.document.getElementById('open-note').textContent, /couldn’t be reached/);
    dom.window.close();
});

test('popup pending result actions retain focus and reject repeated activation', async t => {
    for (const [id, type] of [['open-drafts', 'CAPTURE_OPEN_DRAFTS'], ['clear-capture', 'CAPTURE_CLEAR']]) {
        let finish!: (value: unknown) => void, calls = 0;
        const dom = mountPopup((message: PopupMessage) => {
            if (message.type !== type) return { ok: true };
            calls++;
            return new Promise(resolve => { finish = resolve; });
        });
        t.after(() => dom.window.close());
        const doc = dom.window.document, action = doc.getElementById(id);
        await waitFor(() => !doc.getElementById('results').hidden);
        action.focus(); action.click();
        assert.equal(action.disabled, false, 'pending action remains focusable');
        assert.equal(action.getAttribute('aria-disabled'), 'true');
        const choice = doc.querySelector('#peak-list input');
        assert.equal(choice.disabled, true, 'selection is frozen with the pending request');
        assert.equal(doc.getElementById('include-timestamps-once').disabled, true);
        assert.equal(doc.getElementById('clear-capture').getAttribute('aria-disabled'), 'true');
        assert.equal(doc.getElementById('open-drafts').getAttribute('aria-disabled'), 'true');
        action.click();
        assert.equal(calls, 1);
        assert.equal(doc.activeElement, action);
        finish({ ok: false, phase: 'error', error: { message: 'Try again.' } });
        await waitFor(() => !doc.getElementById('open-note').hidden);
        assert.equal(doc.activeElement, action);
        assert.equal(action.getAttribute('aria-disabled'), 'false');
        assert.equal(doc.querySelector('#peak-list input').disabled, false, 'failure releases selection');
        assert.equal(doc.getElementById('include-timestamps-once').disabled, false);
    }
});

test('capture progress keeps the same focused Cancel button across status polls', async t => {
    const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    let tick: TimerCallback | undefined;
    dom.window.setTimeout = ((callback: TimerCallback) => { tick = callback; return 1; }) as typeof setTimeout;
    let completed = 0;
    const job = () => ({ phase: 'searching-summits', provider: 'garmin', progress: { completed: completed++, total: 10 } });
    dom.window.chrome = { tabs: { query: async () => [{ id: 9 }] }, runtime: { sendMessage: async () => job() } };
    dom.window.eval(source);
    await startIfOffered(dom);
    await waitFor(() => tick && dom.window.document.querySelector('#state button'));
    const cancel = dom.window.document.querySelector('#state button');
    cancel.focus(); tick?.();
    await waitFor(() => dom.window.document.querySelector('.state-detail').textContent === '2 of 10 areas checked.');
    assert.equal(dom.window.document.querySelector('#state button'), cancel);
    assert.equal(dom.window.document.activeElement, cancel);
});


test('a failed capture deletion preserves the current summit selection', async t => {
    const job = { ...readyJob, selectedIds: [1], matches: [readyJob.matches[0], { ...readyJob.matches[0], id: 2 }] };
    const dom = mountPopup(() => ({ ok: false, error: { message: 'Try again.' } }), job);
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    await waitFor(() => !doc.getElementById('results').hidden);
    doc.querySelector('#peak-list input[value="1"]').click();
    doc.querySelector('#peak-list input[value="2"]').click();
    doc.getElementById('clear-capture').click();
    await waitFor(() => !doc.getElementById('open-note').hidden);
    assert.deepEqual([...doc.querySelectorAll('#peak-list input:checked')].map(input => input.value), ['2']);
});

test('a finished Garmin activity is captured again only from its own button', async t => {
    const starts: PopupMessage[] = [];
    const message = 'You already finished or dismissed this activity.';
    const dom = mountPopup(sent => {
        if (sent.type === 'CAPTURE_STATUS') return null;
        if (sent.type !== 'CAPTURE_START') return { ok: true };
        starts.push(sent);
        return sent.recapture ? readyJob : { phase: 'error', error: { code: 'garmin-history-activity', message } };
    }, null);
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    const buttons = () => [...doc.querySelectorAll('#state button')];
    await waitFor(() => buttons().some(button => button.textContent === 'Capture this activity'));
    buttons().find(button => button.textContent === 'Capture this activity')!.click();
    await waitFor(() => /Activity already imported/.test(doc.getElementById('state').textContent));
    assert.match(doc.getElementById('state').textContent, new RegExp(message));
    assert.deepEqual(buttons().map(button => button.textContent), ['Capture again']);
    assert.equal(starts.length, 1);
    assert.equal('recapture' in starts[0]!, false, 'the first request never carries the choice');
    buttons()[0]!.click();
    await waitFor(() => !doc.getElementById('results').hidden);
    assert.equal(starts.length, 2);
    assert.equal(starts[1]!.recapture, true);
    assert.equal(doc.getElementById('results').hidden, false);
});

test('opening only ascents that are already saved offers Capture again', async t => {
    const starts: PopupMessage[] = [];
    const message = 'You already saved every ascent you selected.';
    const dom = mountPopup(sent => {
        if (sent.type === 'CAPTURE_STATUS') return readyJob;
        if (sent.type === 'CAPTURE_OPEN_DRAFTS') return { phase: 'error', error: { code: 'garmin-history-activity', message } };
        if (sent.type === 'CAPTURE_START') { starts.push(sent); return readyJob; }
        return { ok: true };
    }, null);
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    const open = doc.getElementById('open-drafts');
    await waitFor(() => !doc.getElementById('results').hidden && open.textContent === 'Open 1 draft');
    open.click();
    await waitFor(() => doc.getElementById('results').hidden);
    assert.match(doc.getElementById('state').textContent, new RegExp(message));
    assert.equal(starts.length, 0);
    const again = [...doc.querySelectorAll('#state button')];
    assert.deepEqual(again.map(button => button.textContent), ['Capture again']);
    again[0]!.click();
    await waitFor(() => !doc.getElementById('results').hidden);
    assert.equal(starts.length, 1);
    assert.equal(starts[0]!.recapture, true);
    assert.equal(open.textContent, 'Open 1 draft');
    assert.equal(open.getAttribute('aria-disabled'), 'false', 'the new results can be opened');
});

test('opening popup and inbox never starts a capture', async () => {
    const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
    const messages: PopupMessage[] = [];
    dom.window.chrome = { storage: { local: { get: async () => ({}) }, sync: { get: async () => ({ bpbSettings: {} }) }, onChanged: { addListener() {}, removeListener() {} } }, tabs: { query: async () => [{ id: 9 }] }, runtime: { sendMessage: async (message: PopupMessage) => {
        messages.push(message);
        if (message.type === 'CAPTURE_STATUS') return null;
        if (message.type === 'GARMIN_SUMMARY') return { ok: true, configured: true, pending: 5, queued: 3 };
        if (message.type === 'GARMIN_INBOX_OPEN') return { ok: false };
        return { ok: true };
    } } };
    dom.window.eval(source);
    await waitFor(() => dom.window.document.getElementById('inbox-count').textContent === '3');
    assert.equal(dom.window.document.getElementById('inbox-count').textContent, '3');
    assert.equal(messages.filter(m => m.type === 'CAPTURE_START').length, 0);
    dom.window.document.getElementById('activity-inbox').click();
    await waitFor(() => /Couldn’t open inbox/.test(dom.window.document.getElementById('activity-inbox-status').textContent));
    assert.equal(messages.filter(m => m.type === 'CAPTURE_START').length, 0);
    dom.window.close();
});

test('the master switch hides the popup inbox and blocks opening it', async () => {
    const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
    const messages: PopupMessage[] = [], listeners: ((changes: Record<string, unknown>, area: string) => void)[] = []; let settings = { enableGarminInbox: false };
    dom.window.chrome = { tabs: { query: async () => [] }, runtime: { sendMessage: async (message: PopupMessage) => {
        messages.push(message); return { ok: true, configured: true, pending: 5, queued: 2 };
    } }, storage: { local: { get: async () => ({}) }, sync: { get: async () => ({ bpbSettings: settings }) }, onChanged: { addListener: (fn: TimerCallback) => listeners.push(fn), removeListener() {} } } };
    try {
        dom.window.eval(source); await new Promise(resolve => setTimeout(resolve, 0));
        const entry = dom.window.document.querySelector('.inbox-entry');
        assert.equal(entry.hidden, true);
        dom.window.document.getElementById('activity-inbox').click();
        assert.equal(messages.filter(m => m.type.startsWith('GARMIN_')).length, 0);
        settings = { enableGarminInbox: true };
        listeners.forEach(fn => fn({ bpbSettings: { newValue: settings } }, 'sync'));
        await waitFor(() => dom.window.document.getElementById('inbox-count').textContent === '2');
        assert.equal(entry.hidden, false);
        assert.equal(dom.window.document.getElementById('inbox-count').textContent, '2');
        assert.match(dom.window.document.getElementById('activity-inbox-status').textContent, /2 waiting for peak checks/);
    } finally { dom.window.close(); }
});

test('the inbox chip counts only activities waiting for peak checks', async () => {
    const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
    // Four reviewed activities (for example "No matching summits") with an empty queue.
    dom.window.chrome = { storage: { local: { get: async () => ({}) }, sync: { get: async () => ({ bpbSettings: {} }) }, onChanged: { addListener() {}, removeListener() {} } }, tabs: { query: async () => [{ id: 9 }] }, runtime: { sendMessage: async (message: PopupMessage) => {
        if (message.type === 'CAPTURE_STATUS') return null;
        if (message.type === 'GARMIN_SUMMARY') return { ok: true, configured: true, pending: 4, queued: 0 };
        return { ok: true };
    } } };
    try {
        dom.window.eval(source);
        const button = dom.window.document.getElementById('activity-inbox');
        await waitFor(() => /0 waiting for peak checks/.test(button.getAttribute('aria-label')!));
        assert.match(button.getAttribute('aria-label')!, /0 waiting for peak checks/);
        assert.equal(dom.window.document.getElementById('inbox-count').textContent, '');
    } finally { dom.window.close(); }
});

test('the peak map button appears only while its experimental switch is on', async () => {
    let settings: Record<string, unknown> = {};
    let failRead = false;
    type Listener = (changes: Record<string, unknown>, area: string) => void;
    const listeners = new Set<Listener>();
    const open = () => {
        const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
        const record = () => ({ bpbDeviceSettings: { schemaVersion: 1, settings } });
        dom.window.chrome = { storage: {
            local: { get: async () => { if (failRead) throw new Error('unavailable'); return record(); } }, sync: { get: async () => ({}) },
            onChanged: { addListener: (listener: Listener) => { listeners.add(listener); }, removeListener: (listener: Listener) => { listeners.delete(listener); } },
        }, tabs: { query: async () => [{ id: 9 }] }, runtime: { sendMessage: async () => null } };
        dom.window.eval(source);
        const button = dom.window.document.getElementById('open-peak-map');
        return { dom, button, change: (next: Record<string, unknown>) => {
            settings = next;
            for (const listener of listeners) listener({ bpbDeviceSettings: { newValue: record().bpbDeviceSettings } }, 'local');
        } };
    };
    const popup = open();
    try {
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(popup.button.hidden, true, 'off by default');
        // The switch must not depend on the Garmin inbox, which is off here.
        popup.change({ experimentalFeatures: { peakMap: true } });
        await waitFor(() => popup.button.hidden === false);
        popup.change({ experimentalFeatures: { peakMap: false } });
        await waitFor(() => popup.button.hidden === true);
    } finally { popup.dom.window.close(); }
    listeners.clear();
    failRead = true; settings = { experimentalFeatures: { peakMap: true } };
    const unread = open();
    try {
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(unread.button.hidden, true, 'an unreadable switch counts as off');
    } finally { unread.dom.window.close(); }
});

const photoEntryPopup = (open: () => Promise<unknown>) => {
    const dom = fixtureDom(html, { url: 'https://popup.better-peakbagger.test/popup/popup.html', runScripts: 'outside-only' });
    const messages: PopupMessage[] = [];
    dom.window.chrome = { storage: { local: { get: async () => ({}) }, sync: { get: async () => ({ bpbSettings: { enableGarminInbox: false } }) }, onChanged: { addListener() {}, removeListener() {} } }, tabs: { query: async () => [{ id: 9 }] }, runtime: { sendMessage: async (message: PopupMessage) => {
        messages.push(message);
        return message.type === 'PHOTO_STANDALONE_OPEN' ? open() : null;
    } } };
    let closed = 0;
    dom.window.close = () => { closed++; };
    dom.window.eval(source);
    return { dom, messages, closed: () => closed, control: dom.window.document.getElementById('open-photo-editor'), status: dom.window.document.getElementById('header-launch-status') };
};

test('the photo editor entry stays available with the inbox off and closes the popup once opened', async () => {
    let release: (value: unknown) => void = () => {};
    const popup = photoEntryPopup(() => new Promise(resolve => { release = resolve; }));
    try {
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(popup.dom.window.document.querySelector('.inbox-entry').hidden, true);
        assert.equal(popup.control.parentElement, popup.dom.window.document.getElementById('open-settings').parentElement, 'the editor sits beside Settings');
        assert.equal(popup.dom.window.document.querySelector('.photo-entry'), null, 'the editor is not a card');
        assert.equal(popup.control.title, 'Photo editor');
        assert.equal(popup.control.getAttribute('aria-label'), 'Open photo editor');
        popup.control.focus();
        popup.control.click(); popup.control.click();
        assert.equal(popup.dom.window.document.activeElement, popup.control);
        assert.equal(popup.control.disabled, false, 'busy state must keep keyboard focus on the action');
        assert.equal(popup.control.getAttribute('aria-busy'), 'true');
        assert.equal(popup.control.getAttribute('aria-disabled'), 'true');
        assert.equal(popup.messages.filter(message => message.type === 'PHOTO_STANDALONE_OPEN').length, 1);
        release({ ok: true });
        await waitFor(() => popup.closed() === 1);
        assert.equal(popup.closed(), 1);
        assert.equal(popup.messages.filter(message => message.type === 'CAPTURE_START').length, 0);
    } finally { popup.dom.window.close(); }
});

test('a failed photo editor open keeps the popup and offers a retry', async () => {
    const answers: unknown[] = [{ ok: false }, { ok: true }];
    const popup = photoEntryPopup(async () => answers.shift());
    try {
        popup.control.click();
        await waitFor(() => /Couldn’t open the editor/.test(popup.status.textContent));
        assert.match(popup.status.textContent, /Couldn’t open the editor/);
        assert.equal(popup.closed(), 0);
        assert.equal(popup.control.hasAttribute('aria-busy'), false);
        popup.control.click();
        await waitFor(() => popup.closed() === 1);
        assert.equal(popup.closed(), 1);
    } finally { popup.dom.window.close(); }
});

test('rendering a ready job does not echo its selection back, and a changed selection is written once', async () => {
    const selections: PopupMessage[] = [];
    const rejected: unknown[] = [];
    const dom = mountPopup(message => {
        if (message.type !== 'CAPTURE_SELECTION') return { ok: true };
        selections.push(message);
        throw new Error(WORKER_UNREACHABLE);
    }, { ...readyJob, matches: [...readyJob.matches, { ...readyJob.matches[0], id: 2, name: 'Two Peak' }] });
    // An unhandled rejection is reported on the realm owning the promise: the
    // stubbed sendMessage's own lives in this test page, the popup's in its frame.
    const onRejection = (event: PromiseRejectionEvent) => { event.preventDefault(); rejected.push(event.reason); };
    window.addEventListener('unhandledrejection', onRejection);
    dom.window.addEventListener('unhandledrejection', onRejection);
    try {
        await startIfOffered(dom);
        const openButton = dom.window.document.getElementById('open-drafts')!;
        await waitFor(() => openButton.textContent === 'Open 1 draft');
        assert.equal(selections.length, 0, 'the initial render must not write the worker its own selection');
        const second = dom.window.document.querySelectorAll('#peak-list input')[1];
        second.checked = true;
        second.dispatchEvent(new dom.window.Event('change'));
        await waitFor(() => openButton.textContent === 'Open 2 drafts');
        assert.deepEqual(selections.map(message => [...(message.selectedIds as number[])]), [[1, 2]]);
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(rejected, [], 'a refused selection write is handled');
    } finally { window.removeEventListener('unhandledrejection', onRejection); dom.window.close(); }
});
