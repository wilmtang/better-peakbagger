// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://peakbagger.com

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { FixtureDom, builtBundle } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import type { StubMessage } from '../helpers/page-types.mts';

// The built ascent-editor bundle (draft filling + report markup + editor); the
// editor stays dormant without a JournalText field, so it exercises draft fill.
const source = await builtBundle('content/ascent-editor.js');
const editorCss = await fs.readFile(new URL('../../src/reports/report-editor.css', import.meta.url), 'utf8');

const formHtml = `<!doctype html><body><form>
  <input id="DateText"><input id="SuffixText"><input id="URLTB"><input id="StartFt"><input id="StartM"><input id="EndFt"><input id="EndM">
  <input id="GainFt" value="300"><input id="GainM" value="91"><input id="ExUpFt"><input id="ExUpM"><input id="ExDnFt"><input id="ExDnM">
  <input id="UpMi"><input id="UpKm"><input id="DnMi"><input id="DnKm"><input id="UpDay"><input id="UpHr"><input id="UpMin">
  <input id="DnDay"><input id="DnHr"><input id="DnMin"><input id="GPXUpload" type="file">
  <select id="TripDD"><option value="existing">Existing Trip</option><option value="new">**Add New Trip</option></select>
  <input id="TripSeqText"><input id="TripNameText"><input id="TripNightsText">
  <select id="AscentNightsDD">${Array.from({ length: 101 }, (_, value) => `<option value="${value}">${value}</option>`).join('')}</select>
  <span id="GPXStatusLabel">No GPS Data for this Ascent</span>
  <button id="GPXPreview" type="button">Preview</button><button id="SaveButton" type="button">Save</button>
</form></body>`;

const waitForAsync = () => new Promise(resolve => setTimeout(resolve, 30));
const waitForCondition = (condition: () => unknown) => waitFor({ window }, condition);

type DraftResponse = Record<string, unknown> | null | undefined;
type DraftResponder = (message: StubMessage) => DraftResponse | Promise<DraftResponse>;

const loadDraft = (responseFactory: DraftResponder, { statusText = 'No GPS Data for this Ascent', html = formHtml } = {}) => {
    const dom = new FixtureDom(html, {
        url: 'https://peakbagger.com/climber/ascentedit.aspx?pid=12&cid=34',
    });
    const messages: StubMessage[] = [];
    const runtimeListeners: ((message: StubMessage) => void)[] = [];
    const errors: unknown[][] = [];
    dom.window.console.error = (...args: unknown[]) => { errors.push(args); };
    dom.window.document.getElementById('GPXStatusLabel').textContent = statusText;
    dom.window.chrome = {
        runtime: {
            sendMessage: async (message: StubMessage) => {
                messages.push(message);
                const response = await responseFactory(message);
                return message.type === 'DRAFT_READY' && response?.action === 'apply'
                    ? { applyLeaseToken: 'test-draft-apply-lease', ...response }
                    : response;
            },
            onMessage: { addListener: (listener: (message: StubMessage) => void) => runtimeListeners.push(listener) },
        },
    };
    dom.window.eval(source);
    const dispatchRuntimeMessage = (message: StubMessage) => runtimeListeners.forEach(listener => listener(message));
    return { dom, messages, dispatchRuntimeMessage, errors };
};

test('fills the expected fields, attaches reduced GPX with elevation and time, previews once, and never saves', async () => {
    let previewClicks = 0;
    let saveClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        peakName: 'Test Peak',
        preserveExistingFields: true,
        fields: {
            date: '2026-07-01', time: '08:45', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="47" lon="-121"><ele>1000.5</ele><time>2026-07-01T15:45:00Z</time></trkpt></trkseg></trk></gpx>',
    };
    const { dom, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    dom.window.document.getElementById('SaveButton').addEventListener('click', () => { saveClicks++; });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('DateText').value, '2026-07-01');
    assert.equal(dom.window.document.getElementById('SuffixText').value, 'a');
    assert.equal(dom.window.document.getElementById('UpMi').value, '3.11');
    assert.equal(dom.window.document.getElementById('UpKm').value, '5.00');
    assert.equal(dom.window.document.getElementById('StartM').value, '1000');
    assert.equal(dom.window.document.getElementById('UpHr').value, '2');
    assert.equal(dom.window.document.querySelector('form').dataset.bpbDraftPeakId, '12');
    assert.equal(dom.window.document.querySelector('form').dataset.bpbDraftPeakName, 'Test Peak');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 1);
    assert.equal(previewClicks, 1);
    assert.equal(saveClicks, 0);
    assert.deepEqual(messages.map(message => message.type), ['DRAFT_READY', 'DRAFT_PREVIEW_STARTED']);
    assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /91% confidence/);
    dom.window.close();
});

test('unavailable draft measurements preserve existing fields and never write zero substitutes', async () => {
    let previewClicks = 0;
    const html = formHtml
        .replace('<input id="StartM">', '<input id="StartM" value="777">')
        .replace('<input id="UpMi">', '<input id="UpMi" value="9.5">')
        .replace('<input id="UpHr">', '<input id="UpHr" value="4">');
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34',
        classification: 'probable', confidence: 69,
        fields: {
            date: '', suffix: '', startElevationM: null, endElevationM: null,
            upDistanceM: null, downDistanceM: null,
            upGainM: null, downGainM: null,
            upDuration: null, downDuration: null,
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"/></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(
        message => message.type === 'DRAFT_READY' ? payload : { ok: true },
        { html },
    );
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => {
        previewClicks++;
    });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('StartM').value, '777');
    assert.equal(dom.window.document.getElementById('StartFt').value, '');
    assert.equal(dom.window.document.getElementById('UpMi').value, '9.5');
    assert.equal(dom.window.document.getElementById('UpKm').value, '');
    assert.equal(dom.window.document.getElementById('UpHr').value, '4');
    assert.equal(dom.window.document.getElementById('UpDay').value, '');
    assert.equal(dom.window.document.getElementById('ExUpM').value, '');
    assert.equal(dom.window.document.getElementById('ExDnM').value, '');
    dom.window.close();
});

test('unexpected draft exceptions are logged without entering the page banner', async () => {
    const sentinel = 'RAW_DRAFT_SENTINEL: chrome.runtime.lastError';
    const { dom, errors } = loadDraft(() => {
        throw new Error(sentinel);
    });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));

    const banner = dom.window.document.getElementById('bpb-draft-banner');
    assert.match(banner.textContent ?? '', /Draft preparation stopped unexpectedly/);
    assert.doesNotMatch(banner.textContent ?? '', /RAW_DRAFT_SENTINEL|chrome\.runtime/);
    assert.match(errors.flat().map(String).join('\n'), /RAW_DRAFT_SENTINEL/);
    dom.window.close();
});

test('a rejected apply lease rolls back owned fields and GPX without clobbering a newer user edit', async () => {
    let previewClicks = 0;
    let saveClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"><ele>1000</ele></trkpt></trkseg></trk></gpx>',
    };
    const context = loadDraft(message => {
        if (message.type === 'DRAFT_READY') return payload;
        if (message.type === 'DRAFT_PREVIEW_STARTED') {
            context.dom.window.document.getElementById('DateText').value = 'user correction';
            return { ok: false };
        }
        return { ok: true };
    }, {
        html: formHtml.replace('<input id="SuffixText">', '<input id="SuffixText" value="original">'),
    });
    const { dom, messages } = context;
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    dom.window.document.getElementById('SaveButton').addEventListener('click', () => { saveClicks++; });
    await waitForCondition(() => /identity changed/.test(
        dom.window.document.getElementById('bpb-draft-banner')?.textContent || ''));

    assert.equal(dom.window.document.getElementById('DateText').value, 'user correction');
    assert.equal(dom.window.document.getElementById('SuffixText').value, 'original');
    assert.equal(dom.window.document.getElementById('StartM').value, '');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
    assert.equal(previewClicks, 0);
    assert.equal(saveClicks, 0);
    const confirmation = messages.find(message => message.type === 'DRAFT_PREVIEW_STARTED')!;
    assert.equal(confirmation.applyLeaseToken, 'test-draft-apply-lease');
    dom.window.close();
});

test('clearing a claimed draft during field application stops and rolls back the transaction', async () => {
    let dispatchRuntimeMessage!: (message: StubMessage) => void;
    let previewClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"/></trkseg></trk></gpx>',
    };
    const context = loadDraft(message => {
        if (message.type === 'DRAFT_READY') {
            setTimeout(() => dispatchRuntimeMessage({ type: 'DRAFT_CLEARED' }), 0);
            return payload;
        }
        return { ok: true };
    }, {
        html: formHtml.replace('<input id="SuffixText">', '<input id="SuffixText" value="original">'),
    });
    ({ dispatchRuntimeMessage } = context);
    const { dom, messages } = context;
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => /no longer connected/.test(
        dom.window.document.getElementById('bpb-draft-banner')?.textContent || ''));
    await waitForAsync();

    assert.equal(dom.window.document.getElementById('SuffixText').value, 'original');
    assert.equal(dom.window.document.getElementById('StartFt').value, '');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
    assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), false);
    assert.equal(previewClicks, 0);
    dom.window.close();
});

test('fills the external trip report URL only when the field is empty', async () => {
    const base = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: '', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };

    // Empty field → filled with the captured activity link.
    let previewClicks = 0;
    const filled = { ...base, fields: { ...base.fields, externalUrl: 'https://www.strava.com/activities/456' } };
    let ctx = loadDraft(message => message.type === 'DRAFT_READY' ? filled : { ok: true });
    ctx.dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);
    assert.equal(ctx.dom.window.document.getElementById('URLTB').value, 'https://www.strava.com/activities/456');
    ctx.dom.window.close();

    // Pre-filled field → the user's URL is never clobbered.
    previewClicks = 0;
    const prefilled = formHtml.replace('<input id="URLTB">', '<input id="URLTB" value="https://example.com/mine">');
    ctx = loadDraft(message => message.type === 'DRAFT_READY' ? filled : { ok: true }, { html: prefilled });
    ctx.dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);
    assert.equal(ctx.dom.window.document.getElementById('URLTB').value, 'https://example.com/mine');
    ctx.dom.window.close();

    // null externalUrl (setting off, or local GPX) → field untouched.
    previewClicks = 0;
    const none = { ...base, fields: { ...base.fields, externalUrl: null } };
    ctx = loadDraft(message => message.type === 'DRAFT_READY' ? none : { ok: true });
    ctx.dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);
    assert.equal(ctx.dom.window.document.getElementById('URLTB').value, '');
    ctx.dom.window.close();
});

test('a processed upload preserves every populated ascent field', async () => {
    let previewClicks = 0;
    const protectedValues = {
        DateText: '2025-12-31', SuffixText: 'manual',
        StartFt: '4321', StartM: '1317', EndFt: '4000', EndM: '1219',
        ExUpFt: '900', ExUpM: '274', ExDnFt: '800', ExDnM: '244',
        UpMi: '9.5', UpKm: '15.3', DnMi: '8.2', DnKm: '13.2',
        UpDay: '1', UpHr: '4', UpMin: '30', DnDay: '1', DnHr: '3', DnMin: '15',
        TripSeqText: '7', TripNameText: 'Existing Traverse', TripNightsText: '4',
    };
    let html = formHtml;
    for (const [id, value] of Object.entries(protectedValues)) {
        html = html.replace(`<input id="${id}">`, `<input id="${id}" value="${value}">`);
    }
    html = html.replace('<option value="4">4</option>', '<option value="4" selected>4</option>');
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        preserveExistingFields: true,
        fields: {
            date: '2026-07-01', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
            tripInfo: { sequence: 2, name: 'Generated Trip', nightsOut: 1 },
            wildernessNightsOut: 2,
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true }, { html });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);

    for (const [id, value] of Object.entries(protectedValues)) {
        assert.equal(dom.window.document.getElementById(id).value, value, `${id} must keep its existing value`);
    }
    assert.equal(dom.window.document.getElementById('TripDD').value, 'existing');
    assert.equal(dom.window.document.getElementById('AscentNightsDD').value, '4');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 1,
        'the privacy-cleaned GPX still replaces the selected source file');
    dom.window.close();
});

test('fills multi-peak Trip Info and accepts allowlisted waypoint names when capture permits them', async () => {
    let previewClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        allowWaypoints: true,
        fields: {
            date: '2026-07-01', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
            tripInfo: { sequence: 2, name: 'Afternoon Hike', nightsOut: 1 },
            wildernessNightsOut: null,
        },
        gpx: '<?xml version="1.0"?><gpx><wpt lat="47.1" lon="-121.2"><name>Camp &amp; Water</name></wpt><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('TripDD').value, 'new');
    assert.equal(dom.window.document.getElementById('TripSeqText').value, '2');
    assert.equal(dom.window.document.getElementById('TripNameText').value, 'Afternoon Hike');
    assert.equal(dom.window.document.getElementById('TripNightsText').value, '1');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 1);
    dom.window.close();
});

const tripInfoFailures: [string, (html: string) => string, Record<string, unknown>?][] = [
    ['its trip selector', html => html.replace(/<select id="TripDD">.*?<\/select>/, '')],
    ['the add-new option', html => html.replace('<option value="new">**Add New Trip</option>', '')],
    ['an unambiguous add-new option', html => html.replace('</select>', '<option value="other">**Add New Trip</option></select>')],
    ['a unique add-new option value', html => html.replace('value="new"', 'value="existing"')],
    ['an enabled add-new option', html => html.replace('value="new"', 'value="new" disabled')],
    ['an enabled trip selector', html => html.replace('id="TripDD"', 'id="TripDD" disabled')],
    ['its sequence field', html => html.replace('<input id="TripSeqText">', '')],
    ['its name field', html => html.replace('<input id="TripNameText">', '')],
    ['its nights field', html => html.replace('<input id="TripNightsText">', '')],
    ['an editable sequence field', html => html.replace('<input id="TripSeqText">', '<input id="TripSeqText" readonly>')],
    ['an enabled name field', html => html.replace('<input id="TripNameText">', '<input id="TripNameText" disabled>')],
    ['a text sequence field', html => html.replace('<input id="TripSeqText">', '<input id="TripSeqText" type="checkbox">')],
    ['a sequence field on the ascent form', html => html.replace('<input id="TripSeqText">', '<input id="TripSeqText" form="other">')
        .replace('</form>', '</form><form id="other"></form>')],
    ['a sequence field on a shared trip', html => html.replace('value="existing"', 'value="44"')
        .replace('<input id="TripSeqText">', ''), { id: '44', sequence: 2, name: '2026-07-01', nightsOut: 0 }],
];

for (const [name, transform, tripInfo = { sequence: 1, name: '2026-07-01', nightsOut: 0 }] of tripInfoFailures) {
    test(`fails closed when requested Trip Info lacks ${name}`, async () => {
        const { dom, messages, errors } = loadDraft(message => message.type === 'DRAFT_READY' ? {
            action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
            fields: { date: '2026-07-01', suffix: 'a', fillAscentDetails: false, tripInfo },
            gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="2" lon="3"/></trkseg></trk></gpx>',
        } : { ok: true }, { html: transform(formHtml
            .replace('<input id="DateText">', '<input id="DateText" value="2026-06-30">')
            .replace('<input id="SuffixText">', '<input id="SuffixText" value="z">')) });
        let previews = 0;
        dom.window.document.getElementById('GPXPreview').addEventListener('click', () => previews++);
        try {
            await waitForCondition(() => previews > 0 || errors.length > 0);
            const doc = dom.window.document;
            assert.equal(previews, 0, 'an incomplete trip must never reach GPS Preview');
            assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), false);
            assert.equal(doc.getElementById('GPXUpload').files!.length, 0);
            assert.equal(doc.getElementById('DateText').value, '2026-06-30', 'the failed draft leaves native fields intact');
            assert.equal(doc.getElementById('SuffixText').value, 'z');
            assert.equal(doc.getElementById('SaveButton').disabled, true);
            assert.match(doc.getElementById('bpb-draft-banner').textContent ?? '', /Trip Info/);
            assert.equal(doc.querySelector('.bpb-draft-banner-action')?.textContent, 'Reload ascent form');
        } finally { dom.window.close(); }
    });
}

test('a saved shared trip does not require the new-trip-only fields', async () => {
    const html = formHtml.replace('value="existing"', 'value="44"')
        .replace('<input id="TripNameText">', '').replace('<input id="TripNightsText">', '');
    const { dom, errors, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        fields: { fillAscentDetails: false, tripInfo: { id: '44', sequence: 2 } },
        gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="2" lon="3"/></trkseg></trk></gpx>',
    } : { ok: true }, { html });
    let previews = 0;
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => previews++);
    try {
        await waitForCondition(() => previews > 0 || errors.length > 0);
        assert.equal(previews, 1);
        assert.deepEqual(errors, []);
        assert.equal(dom.window.document.getElementById('TripDD').value, '44');
        assert.equal(dom.window.document.getElementById('TripSeqText').value, '2');
        assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), true);
    } finally { dom.window.close(); }
});

const changeMutations: [string, (doc: FixtureDom['window']['document']) => void][] = [
    ['removed sequence', doc => doc.getElementById('TripSeqText')?.remove()],
    ['disabled sequence', doc => { doc.getElementById('TripSeqText').disabled = true; }],
    ['reset trip selection', doc => { doc.getElementById('TripDD').value = 'existing'; }],
];

for (const [name, mutate] of changeMutations) test(`a native change handler with ${name} rolls back before Preview`, async () => {
    const { dom, errors, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        fields: { suffix: 'a', fillAscentDetails: false,
            tripInfo: { sequence: 1, name: '2026-07-01', nightsOut: 0 } },
        gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="2" lon="3"/></trkseg></trk></gpx>',
    } : { ok: true });
    let previews = 0;
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => previews++);
    dom.window.document.getElementById('TripDD').addEventListener('change', () => {
        mutate(dom.window.document);
    });
    try {
        await waitForCondition(() => previews > 0 || errors.length > 0);
        assert.equal(previews, 0);
        assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), false);
        assert.equal(dom.window.document.getElementById('SuffixText').value, '');
        assert.equal(dom.window.document.getElementById('TripDD').value, 'existing');
        assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
        assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /Trip Info/);
    } finally { dom.window.close(); }
});

test('fills single-ascent wilderness nights without firing Peakbagger’s AutoPostBack change', async () => {
    let previewClicks = 0;
    let nightsChanges = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: '', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 1, hours: 2, minutes: 5 },
            downDuration: { days: 1, hours: 1, minutes: 55 },
            tripInfo: null, wildernessNightsOut: 2,
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true });
    dom.window.document.getElementById('AscentNightsDD').addEventListener('change', () => { nightsChanges++; });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('AscentNightsDD').value, '2');
    assert.equal(nightsChanges, 0);
    dom.window.close();
});

test('the ascent-details setting leaves optional route fields untouched while Preview still runs', async () => {
    let previewClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: '', fillAscentDetails: false,
            startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('DateText').value, '2026-07-01');
    assert.equal(dom.window.document.getElementById('StartM').value, '');
    assert.equal(dom.window.document.getElementById('UpMi').value, '');
    assert.equal(previewClicks, 1);
    dom.window.close();
});

test('missing optional Peakbagger fields do not block Preview when Trip Info is not requested', async () => {
    let previewClicks = 0;
    const minimalHtml = `<!doctype html><body><form>
      <input id="DateText"><input id="GPXUpload" type="file">
      <span id="GPXStatusLabel">No GPS Data for this Ascent</span>
      <button id="GPXPreview" type="button">Preview</button>
    </form></body>`;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: 'a', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
            tripInfo: null,
            wildernessNightsOut: 1,
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true }, {
        html: minimalHtml,
    });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => previewClicks === 1);

    assert.equal(dom.window.document.getElementById('DateText').value, '2026-07-01');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 1);
    assert.equal(previewClicks, 1);
    assert.doesNotMatch(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /stopped/i);
    dom.window.close();
});

test('post-Preview day rows are filled once and acknowledged without another Preview', async () => {
    const dayRows = Array.from({ length: 2 }, (_, index) => {
        const sequence = index + 1;
        return `<input id="Date${sequence}"><input id="GainFt${sequence}"><input id="GainM${sequence}" value="${sequence === 1 ? '999' : ''}">
          <input id="LossFt${sequence}"><input id="LossM${sequence}"><input id="DistMi${sequence}"><input id="DistKm${sequence}">
          <input id="MaxFt${sequence}"><input id="MaxM${sequence}"><input id="CampFt${sequence}"><input id="CampM${sequence}">`;
    }).join('');
    const html = formHtml.replace('<span id="GPXStatusLabel">', `${dayRows}<span id="GPXStatusLabel">`);
    const response = {
        action: 'banner', classification: 'strong', confidence: 91,
        jobId: 'job', pid: '12', cid: '34', dayStatsPending: true,
        dayStats: [
            { date: '2026-07-11', gainM: 400, lossM: 50, distanceM: 1609.344, maxElevationM: 1400, campElevationM: 1200 },
            { date: '2026-07-12', gainM: 600, lossM: 900, distanceM: 8046.72, maxElevationM: 2100, campElevationM: null },
        ],
    };
    const { dom, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? response : { ok: true }, {
        html,
        statusText: 'Your file is now successfully uploaded.',
    });
    await waitForCondition(() => messages.some(message => message.type === 'DRAFT_DAY_STATS_APPLIED'));

    assert.equal(dom.window.document.getElementById('Date1').value, '2026-07-11');
    assert.equal(dom.window.document.getElementById('GainFt1').value, '1312');
    assert.equal(dom.window.document.getElementById('GainM1').value, '999', 'existing server/user values must not be overwritten');
    assert.equal(dom.window.document.getElementById('LossFt1').value, '164');
    assert.equal(dom.window.document.getElementById('DistMi1').value, '1.000');
    assert.equal(dom.window.document.getElementById('MaxM2').value, '2100');
    assert.equal(dom.window.document.getElementById('CampM1').value, '1200');
    assert.equal(dom.window.document.getElementById('CampM2').value, '');
    assert.deepEqual(messages.map(message => message.type), ['DRAFT_READY', 'DRAFT_DAY_STATS_APPLIED']);
    assert.deepEqual({ ...messages[1] }, {
        type: 'DRAFT_DAY_STATS_APPLIED', jobId: 'job', pid: '12', cid: '34',
    });
    assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /Preview is ready/);
    dom.window.close();
});

test('a post-preview reload shows a dismissible, short-lived confidence toast without another submission', async () => {
    const { dom, messages } = loadDraft(
        () => ({ action: 'banner', peakName: 'Test Peak', classification: 'probable', confidence: 71 }),
        { statusText: 'Your file is now successfully uploaded.' });
    let previewClicks = 0;
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
    await waitForAsync();
    assert.equal(previewClicks, 0);
    assert.equal(messages.length, 1);
    assert.deepEqual({ ...(messages[0]!.previewResult as Record<string, unknown>) }, {
        state: 'success', message: 'Your file is now successfully uploaded.',
    });
    const banner = dom.window.document.getElementById('bpb-draft-banner');
    assert.match(banner.textContent ?? '', /Probable match · 71% confidence/);
    assert.match(banner.textContent ?? '', /Preview is ready/);
    assert.ok(banner.classList.contains('bpb-draft-banner-probable'));
    assert.equal(dom.window.document.querySelector('form').dataset.bpbDraftPeakName, 'Test Peak');
    assert.equal(banner.style.position, '', 'layout and colors belong to the theme-aware stylesheet');
    assert.equal(banner.dataset.autoDismissMs, '4000');
    const dismiss = banner.querySelector('button[aria-label="Dismiss notification"]');
    assert.ok(dismiss);
    dismiss.click();
    assert.equal(dom.window.document.getElementById('bpb-draft-banner'), null);
    dom.window.close();
});

test('draft banner CSS covers semantic states in explicit light and dark themes', () => {
    for (const theme of ['light', 'dark']) {
        for (const kind of ['strong', 'probable', 'off', 'waiting', 'error']) {
            assert.match(editorCss, new RegExp(`html\\[data-bpb-theme="${theme}"\\] \\.bpb-draft-banner-${kind}\\s*\\{`));
        }
    }
    assert.match(editorCss, /prefers-color-scheme:\s*dark/);
    assert.match(editorCss, /prefers-reduced-motion:\s*reduce/);
});

// The bound-peak closest-approach fallback is the one path that carries a
// below-bar classification to this form. The picker calls that peak "Off
// track"; the banner used to answer "Probable match" seconds later, on the
// strength of a `classification === 'strong' ? … : 'Probable'` ternary.
test('a closest-approach fallback draft is never announced as a Probable match', async () => {
    for (const classification of ['possible', 'weak']) {
        const payload = {
            action: 'apply', jobId: 'job', pid: '12', cid: '34', classification, confidence: 41,
            peakName: 'Brushed Peak',
            fields: {
                date: '2026-07-01', suffix: '', startElevationM: 1000, endElevationM: 900,
                upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
                upDuration: { days: 0, hours: 2, minutes: 5 },
                downDuration: { days: 0, hours: 1, minutes: 55 },
            },
            gpx: '<?xml version="1.0"?><gpx><trk><trkseg>'
                + '<trkpt lat="47" lon="-121"></trkpt><trkpt lat="47.1" lon="-121.1"></trkpt>'
                + '</trkseg></trk></gpx>',
        };
        const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? payload : { ok: true });
        let previewClicks = 0;
        dom.window.document.getElementById('GPXPreview')
            .addEventListener('click', () => { previewClicks++; });
        await waitForCondition(() => previewClicks === 1);
        const banner = dom.window.document.getElementById('bpb-draft-banner');
        assert.match(banner.textContent ?? '', /Off track match · 41% confidence/);
        assert.doesNotMatch(banner.textContent ?? '', /Probable|Strong/);
        // The tone must be one the stylesheet declares in every theme block;
        // an unmatched class takes the block's light-mode defaults, which put
        // a light amber banner on a dark page.
        assert.ok(banner.classList.contains('bpb-draft-banner-off'));
        assert.equal(banner.className.includes(`bpb-draft-banner-${classification}`), false);
        dom.window.close();
    }
});

test('a post-preview reload names a below-bar match the same way the picker did', async () => {
    const { dom } = loadDraft(
        () => ({ action: 'banner', peakName: 'Brushed Peak', classification: 'possible', confidence: 38 }),
        { statusText: 'Your file is now successfully uploaded.' });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
    const banner = dom.window.document.getElementById('bpb-draft-banner');
    assert.match(banner.textContent ?? '', /Off track match · 38% confidence/);
    assert.ok(banner.classList.contains('bpb-draft-banner-off'));
    dom.window.close();
});

test('a rejected Preview reports Peakbagger’s error and retries only after the user asks', async () => {
    let readyCalls = 0;
    let previewClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 91,
        fields: {
            date: '2026-07-01', suffix: '', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"><ele>1000</ele><time>2026-07-01T15:45:00Z</time></trkpt></trkseg></trk></gpx>',
    };
    const { dom, messages } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        readyCalls++;
        return readyCalls === 1
            ? { action: 'preview-error', message: 'Peakbagger rejected GPS Preview: Invalid GPX file. The GPX and draft were kept.' }
            : payload;
    }, { statusText: 'Invalid GPX file.' });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));

    assert.deepEqual({ ...(messages[0]!.previewResult as Record<string, unknown>) }, { state: 'error', message: 'Invalid GPX file.' });
    assert.equal(previewClicks, 0);
    const retry = [...dom.window.document.querySelectorAll('#bpb-draft-banner button')]
        .find(button => button.textContent === 'Retry GPS Preview');
    assert.ok(retry);
    retry.click();
    await waitForCondition(() => previewClicks === 1);
    assert.deepEqual(messages.map(message => message.type),
        ['DRAFT_READY', 'DRAFT_READY', 'DRAFT_PREVIEW_STARTED']);
    assert.equal(previewClicks, 1);
    dom.window.close();
});

test('a queued draft waits persistently and starts when the background releases it', async () => {
    let readyCalls = 0;
    let previewClicks = 0;
    const payload = {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'probable', confidence: 71,
        fields: {
            date: '2026-07-01', suffix: 'b', startElevationM: 1000, endElevationM: 900,
            upDistanceM: 5000, downDistanceM: 6000, upGainM: 1200, downGainM: 80,
            upDuration: { days: 0, hours: 2, minutes: 5 },
            downDuration: { days: 0, hours: 1, minutes: 55 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"></trkpt></trkseg></trk></gpx>',
    };
    const { dom, dispatchRuntimeMessage } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        readyCalls++;
        return readyCalls === 1
            ? { action: 'wait', message: 'Waiting for the previous GPS Preview to finish.' }
            : payload;
    });
    dom.window.document.getElementById('GPXPreview').addEventListener('click', () => { previewClicks++; });
    await waitForCondition(() => /Waiting/.test(dom.window.document.getElementById('bpb-draft-banner')?.textContent || ''));
    assert.equal(dom.window.document.getElementById('bpb-draft-banner').dataset.autoDismissMs, undefined);

    dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
    await waitForCondition(() => previewClicks === 1);
    assert.equal(readyCalls, 2);
    assert.equal(previewClicks, 1);

    dispatchRuntimeMessage({ type: 'DRAFT_CLEARED' });
    assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /no longer connected/);
    dom.window.close();
});

test('ordinary Peakbagger editor tabs get only the fresh-form date autofill', async () => {
    const { dom, messages } = loadDraft(() => ({ action: 'ignore' }));
    await waitForAsync();
    assert.equal(messages.length, 1);
    assert.equal(dom.window.document.getElementById('bpb-draft-banner'), null);
    // The bundled ascent-upload module deliberately fills an empty Ascent Date
    // with the local today; the draft machinery must fill nothing else.
    const pad = (value: number) => String(value).padStart(2, '0');
    const today = new Date();
    assert.equal(dom.window.document.getElementById('DateText').value,
        `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
    for (const id of ['SuffixText', 'StartM', 'EndM', 'UpMi', 'TripNameText']) {
        assert.equal(dom.window.document.getElementById(id).value, '', `${id} must stay untouched`);
    }
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
    assert.equal(dom.window.document.getElementById('SaveButton').disabled, false);
    dom.window.close();
});

for (const action of ['ignore', 'wait', 'error', 'banner', 'unknown', null]) {
    test(`the initial handshake blocks native Save until its ${action} response settles`, async () => {
        let release!: (value: DraftResponse) => void;
        const html = formHtml.replace('<button id="SaveButton" type="button">Save</button>',
            '<button id="SaveButton" type="submit" title="Native title">Save</button><button id="SaveButton2" type="submit" disabled>Save</button>');
        const { dom } = loadDraft(() => new Promise(resolve => { release = resolve; }), { html });
        try {
            const doc = dom.window.document;
            let saves = 0;
            doc.querySelector('form').addEventListener('submit', event => { saves++; event.preventDefault(); });
            doc.getElementById('SaveButton').click();
            doc.querySelector('form').dispatchEvent(new dom.window.SubmitEvent('submit', { bubbles: true, cancelable: true }));
            assert.equal(saves, 0, 'an unresolved handshake must never reach the native submit handler');
            assert.equal(doc.getElementById('SaveButton').disabled, true);
            await waitForCondition(() => release);
            release(action ? { action, classification: 'strong', confidence: 90 } : null);
            if (action === 'ignore' || action === 'banner') {
                await waitForCondition(() => !doc.getElementById('SaveButton').disabled);
                assert.equal(doc.getElementById('SaveButton').disabled, false);
                assert.equal(doc.getElementById('SaveButton').title, 'Native title');
                assert.equal(doc.getElementById('SaveButton2').disabled, true, 'native disabled state is preserved');
                if (action === 'ignore') assert.equal(doc.getElementById('bpb-draft-banner'), null);
            } else {
                await waitForCondition(() => doc.getElementById('bpb-draft-banner'));
                assert.equal(doc.getElementById('SaveButton').disabled, true);
            }
        } finally { dom.window.close(); }
    });
}

for (const response of [null, { action: 'error', message: 'The previous summit’s saved GPX and trip have not been checked.' }]) {
    test(`a fresh form blocks Save after ${response ? 'a worker recovery error' : 'a missing worker response'} until explicit discard`, async () => {
        const html = formHtml.replace('<button id="SaveButton" type="button">Save</button>',
            '<button id="SaveButton" type="submit">Save</button><button id="SaveButton2" type="submit">Save</button>');
        const { dom, messages, dispatchRuntimeMessage } = loadDraft(() => response, { html });
        try {
            const doc = dom.window.document;
            let saves = 0;
            doc.querySelector('form').addEventListener('submit', event => { saves++; event.preventDefault(); });
            await waitForCondition(() => doc.querySelector('.bpb-draft-banner-error'));
            for (let repeat = 0; repeat < 2; repeat++) {
                for (const id of ['SaveButton', 'SaveButton2']) {
                    assert.equal(doc.getElementById(id).disabled, true, 'an unprepared captured ascent cannot be saved');
                    doc.getElementById(id).click();
                    assert.equal(doc.getElementById(id).dispatchEvent(new dom.window.MouseEvent('click',
                        { bubbles: true, cancelable: true })), false);
                    const submit = new dom.window.SubmitEvent('submit',
                        { bubbles: true, cancelable: true, submitter: doc.getElementById(id) });
                    assert.equal(doc.querySelector('form').dispatchEvent(submit), false);
                }
                assert.equal(doc.querySelector('form').dispatchEvent(new dom.window.SubmitEvent('submit',
                    { bubbles: true, cancelable: true })), false, 'implicit Enter submission stays blocked');
                dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
                await waitForCondition(() => messages.filter(message => message.type === 'DRAFT_READY').length >= repeat + 2);
                assert.equal(messages.filter(message => message.type === 'DRAFT_READY').length, repeat + 2);
            }
            assert.equal(saves, 0);
            assert.equal(doc.getElementById('SuffixText').value, '');
            assert.equal(doc.getElementById('TripSeqText').value, '');
            assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), false);
            dispatchRuntimeMessage({ type: 'DRAFT_CLEARED' });
            for (const id of ['SaveButton', 'SaveButton2']) {
                assert.equal(doc.getElementById(id).disabled, false, 'explicit discard restores the native form');
                doc.getElementById(id).click();
            }
            assert.equal(saves, 2);
        } finally { dom.window.close(); }
    });
}

test('a reloaded form without its GPS track keeps Save blocked until an explicit Preview retry succeeds', async () => {
    let previews = 0;
    let previewed = false;
    const html = formHtml.replace('<button id="SaveButton" type="button">Save</button>',
        '<button id="SaveButton" type="submit">Save</button><button id="SaveButton2" type="submit">Save</button>');
    const { dom, messages, dispatchRuntimeMessage } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        if (previewed) return { action: 'banner', classification: 'strong', confidence: 90 };
        if (!message.retryPreview) return { action: 'preview-missing', canRetry: true, message: 'This form was reloaded.' };
        return { action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90, preserveExistingFields: true,
            fields: { date: '2026-07-01', suffix: 'b', fillAscentDetails: false },
            gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"/><trkpt lat="47.1" lon="-121.1"/></trkseg></trk></gpx>' };
    }, { html });
    try {
        const doc = dom.window.document;
        let saves = 0;
        doc.querySelector('form').addEventListener('submit', event => { saves++; event.preventDefault(); });
        doc.getElementById('GPXPreview').addEventListener('click', () => { previews++; });
        const retry = () => [...doc.querySelectorAll('#bpb-draft-banner button')].find(button => button.textContent === 'Retry GPS Preview');
        await waitForCondition(retry);
        assert.match(doc.getElementById('bpb-draft-banner').textContent ?? '', /This form was reloaded\./);
        for (const id of ['SaveButton', 'SaveButton2']) {
            assert.equal(doc.getElementById(id).disabled, true);
            doc.getElementById(id).click();
        }
        assert.equal(doc.querySelector('form').dispatchEvent(new dom.window.SubmitEvent('submit', { bubbles: true, cancelable: true })), false);
        assert.ok(retry(), 'a blocked Save keeps the recovery action');
        dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
        await waitForCondition(() => messages.length === 2);
        assert.equal(previews, 0, 'Preview is never replayed without the user');
        assert.equal(messages.some(message => 'retryPreview' in message), false);

        doc.getElementById('SuffixText').value = 'mine';
        retry()!.click();
        await waitForCondition(() => previews === 1);
        assert.equal(doc.getElementById('SuffixText').value, 'mine');
        assert.equal(doc.getElementById('SaveButton').disabled, true, 'starting Preview does not release Save');
        previewed = true;
        dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
        await waitForCondition(() => !doc.getElementById('SaveButton').disabled);
        assert.equal(doc.getElementById('SaveButton2').disabled, false);
        assert.equal(saves, 0);
    } finally { dom.window.close(); }
});

test('losing the cached capture does not release a form that has no GPS track', async () => {
    const { dom, dispatchRuntimeMessage } = loadDraft(message => message.retryPreview
        ? { action: 'error', message: 'Remove GPX timestamps was turned on.' }
        : { action: 'preview-missing', canRetry: true, message: 'This form was reloaded.' });
    try {
        const doc = dom.window.document;
        const banner = () => doc.getElementById('bpb-draft-banner')?.textContent ?? '';
        await waitForCondition(() => /This form was reloaded/.test(banner()));
        [...doc.querySelectorAll('#bpb-draft-banner button')].find(button => button.textContent === 'Retry GPS Preview')!.click();
        await waitForCondition(() => /timestamps was turned on/.test(banner()));
        dispatchRuntimeMessage({ type: 'DRAFT_CLEARED' });
        await waitForCondition(() => /cached capture was discarded, and this form has no GPS track/.test(banner()));
        assert.equal(doc.getElementById('SaveButton').disabled, true);
        assert.equal([...doc.querySelectorAll('#bpb-draft-banner button')].some(button => button.textContent === 'Retry GPS Preview'), false);
    } finally { dom.window.close(); }
});

test('Peakbagger’s save result is not mistaken for a form that lost its GPS track', async () => {
    const { dom, messages } = loadDraft(() => ({ action: 'preview-missing', canRetry: true, message: 'This form was reloaded.' }),
        { html: formHtml.replace('<form>', '<form><span id="SubTitle">Ascent Added/Saved Successfully!</span>') });
    try {
        await waitForCondition(() => messages.length === 1 && !dom.window.document.getElementById('SaveButton').disabled);
        assert.equal(dom.window.document.getElementById('SaveButton').disabled, false);
        assert.equal(dom.window.document.getElementById('bpb-draft-banner'), null);
    } finally { dom.window.close(); }
});

test('queued summits cannot save until their suffix, shared trip, and GPS Preview are ready', async () => {
    let readyCalls = 0;
    let previews = 0;
    let saves = 0;
    const html = formHtml
        .replace(/<select id="TripDD">.*?<\/select>/, '<select id="TripDD"><option value="0">**Single Ascent Trip</option><option value="44">2026-07-01</option></select>')
        .replace('<button id="SaveButton" type="button">Save</button>', '<button id="SaveButton" type="submit">Save</button><button id="SaveButton2" type="submit">Save</button>');
    const { dom, dispatchRuntimeMessage } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        readyCalls++;
        if (readyCalls === 1) return { action: 'wait', message: 'Save the previous ascent to prepare this summit with its GPX and trip.' };
        if (readyCalls === 2) return {
            action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
            fields: { date: '2026-07-01', suffix: 'b', fillAscentDetails: false,
                tripInfo: { id: '44', sequence: 2, name: '2026-07-01', nightsOut: 0 } },
            gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"/><trkpt lat="47.1" lon="-121.1"/></trkseg></trk></gpx>',
        };
        return { action: 'banner', classification: 'strong', confidence: 90 };
    }, { html });
    const doc = dom.window.document;
    doc.getElementById('GPXPreview').addEventListener('click', () => previews++);
    doc.querySelector('form').addEventListener('submit', event => { saves++; event.preventDefault(); });
    await waitForCondition(() => doc.getElementById('SaveButton2').disabled);
    assert.equal(doc.getElementById('SuffixText').value, '');
    assert.equal(doc.getElementById('TripDD').value, '0');
    for (const id of ['SaveButton', 'SaveButton2']) {
        assert.equal(doc.getElementById(id).disabled, true);
        doc.getElementById(id).click();
        const click = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
        assert.equal(doc.getElementById(id).dispatchEvent(click), false, 'native postback clicks are intercepted');
    }
    const implicitSave = new dom.window.SubmitEvent('submit', { bubbles: true, cancelable: true });
    assert.equal(doc.querySelector('form').dispatchEvent(implicitSave), false, 'Enter cannot bypass disabled Save');
    assert.equal(saves, 0);

    // An UpdatePanel may replace native controls while the draft is queued.
    doc.getElementById('SaveButton2').outerHTML = '<button id="SaveButton2" type="submit">Save</button>';
    await waitForCondition(() => doc.getElementById('SaveButton2').disabled);
    assert.equal(doc.getElementById('SaveButton2').disabled, true);
    dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
    await waitForCondition(() => previews === 1);
    assert.equal(doc.getElementById('SuffixText').value, 'b');
    assert.equal(doc.getElementById('TripDD').value, '44');
    assert.equal(doc.getElementById('TripSeqText').value, '2');
    assert.equal(doc.getElementById('SaveButton').disabled, true, 'sending Preview alone does not enable Save');
    doc.getElementById('GPXStatusLabel').textContent = 'GPX file successfully uploaded.';
    dispatchRuntimeMessage({ type: 'DRAFT_PROCEED' });
    await waitForCondition(() => !doc.getElementById('SaveButton').disabled);
    for (const id of ['SaveButton', 'SaveButton2']) {
        assert.equal(doc.getElementById(id).disabled, false);
        doc.getElementById(id).click();
    }
    assert.equal(saves, 2, 'both Save controls become available for manual review');
    assert.equal(previews, 1);
    dom.window.close();
});

test('disconnecting a queued capture restores native Save state and allows ordinary form submission', async () => {
    const html = formHtml.replace('<button id="SaveButton" type="button">Save</button>',
        '<button id="SaveButton" type="submit" title="Original title">Save</button><button id="SaveButton2" type="submit" disabled>Save</button>');
    const { dom, dispatchRuntimeMessage } = loadDraft(() => ({ action: 'wait', message: 'Save the previous ascent first.' }), { html });
    const doc = dom.window.document;
    await waitForCondition(() => doc.getElementById('SaveButton').disabled);
    dispatchRuntimeMessage({ type: 'DRAFT_CLEARED' });
    assert.equal(doc.getElementById('SaveButton').disabled, false);
    assert.equal(doc.getElementById('SaveButton').title, 'Original title');
    assert.equal(doc.getElementById('SaveButton2').disabled, true, 'native disabled state is preserved');
    let submitted = false;
    doc.querySelector('form').addEventListener('submit', event => { submitted = true; event.preventDefault(); });
    doc.getElementById('SaveButton').click();
    assert.equal(submitted, true);
    dom.window.close();
});

test('privacy guard still blocks non-allowlisted GPX extensions', async () => {
    const { dom, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        fields: {
            date: '2026-01-01', time: '', startElevationM: 1, endElevationM: 1,
            upDistanceM: 1, downDistanceM: 1, upGainM: 1, downGainM: 0,
            upDuration: { days: 0, hours: 0, minutes: 0 }, downDuration: { days: 0, hours: 0, minutes: 0 },
        },
        gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"><ele>1</ele><time>2026-01-01T00:00:00Z</time><extensions><hr>120</hr></extensions></trkpt></trkseg></trk></gpx>',
    } : { ok: true });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
    assert.deepEqual(messages.map(message => message.type), ['DRAFT_READY']);
    const banner = dom.window.document.getElementById('bpb-draft-banner');
    assert.ok(banner);
    assert.match(banner.textContent ?? '', /privacy check/);
    assert.equal(dom.window.document.getElementById('StartM').value, '');
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
    dom.window.close();
});

test('privacy guard rejects waypoint data when capture disabled retention', async () => {
    const { dom, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        allowWaypoints: false,
        fields: {
            date: '2026-01-01', suffix: '', startElevationM: 1, endElevationM: 1,
            upDistanceM: 1, downDistanceM: 1, upGainM: 1, downGainM: 0,
            upDuration: { days: 0, hours: 0, minutes: 0 }, downDuration: { days: 0, hours: 0, minutes: 0 },
        },
        gpx: '<gpx><wpt lat="1" lon="2"><name>Camp</name></wpt><trk><trkseg><trkpt lat="1" lon="2"></trkpt></trkseg></trk></gpx>',
    } : { ok: true });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
    assert.deepEqual(messages.map(message => message.type), ['DRAFT_READY']);
    assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /privacy check/);
    dom.window.close();
});

test('later summits select the saved trip id and refuse a stale native trip list', async () => {
    for (const available of [true, false]) {
        const html = available ? formHtml.replace('value="existing"', 'value="44"') : formHtml;
        const { dom } = loadDraft(message => message.type === 'DRAFT_READY' ? {
            action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
            fields: { date: '2026-01-01', fillAscentDetails: false, tripInfo: { id: '44', sequence: 2, name: 'Shared trip', nightsOut: 0 } },
            gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="2" lon="3"/></trkseg></trk></gpx>',
        } : { ok: true }, { html });
        let previews = 0;
        dom.window.document.getElementById('GPXPreview').addEventListener('click', () => previews++);
        await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
        assert.equal(previews, available ? 1 : 0);
        if (available) {
            assert.equal(dom.window.document.getElementById('TripDD').value, '44');
            assert.equal(dom.window.document.getElementById('TripSeqText').value, '2');
            assert.equal(dom.window.document.getElementById('TripNameText').value, '');
        } else {
            assert.match(dom.window.document.getElementById('bpb-draft-banner').textContent ?? '', /shared trip is missing/);
        }
        dom.window.close();
    }
});

test('empty GPX cannot reach Preview even if it passes the element allowlist', async () => {
    const { dom, messages } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        fields: { date: '2026-01-01', fillAscentDetails: false }, gpx: '<gpx><trk><trkseg/></trk></gpx>',
    } : { ok: true });
    await waitForCondition(() => dom.window.document.getElementById('bpb-draft-banner'));
    assert.equal(messages.some(message => message.type === 'DRAFT_PREVIEW_STARTED'), false);
    assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
    dom.window.close();
});

test('preparation rollback replaces stale busy feedback with explicit reload recovery', async () => {
    const { dom, errors } = loadDraft(message => message.type === 'DRAFT_READY' ? {
        action: 'apply', jobId: 'job', pid: '12', cid: '34', classification: 'strong', confidence: 90,
        fields: { date: '2026-07-01', suffix: 'b', fillAscentDetails: false },
        gpx: '<gpx><trk><trkseg><trkpt lat="1" lon="2"><extensions/></trkpt></trkseg></trk></gpx>',
    } : { ok: true });
    try {
        await waitForCondition(() => errors.length > 0);
        const doc = dom.window.document;
        assert.equal(doc.getElementById('SuffixText').value, '');
        assert.equal(doc.getElementById('GPXUpload').files!.length, 0);
        assert.equal(doc.getElementById('SaveButton').disabled, true);
        assert.match(doc.getElementById('SaveButton').title, /Reload this ascent form/);
        assert.equal(doc.querySelector('.bpb-draft-banner-action')?.textContent, 'Reload ascent form');
        assert.match(doc.getElementById('bpb-draft-banner').textContent ?? '', /privacy check/);
    } finally { dom.window.close(); }
});

test('a lease wait retries at its expiry and keeps Save blocked until the final banner', async () => {
    let readyCalls = 0;
    const { dom } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        readyCalls++;
        return readyCalls === 1
            ? { action: 'wait', message: 'This draft is already being prepared.', retryAt: Date.now() + 10 }
            : { action: 'banner', classification: 'strong', confidence: 90 };
    });
    try {
        await waitForCondition(() => readyCalls === 2);
        assert.equal(readyCalls, 2);
        assert.equal(dom.window.document.getElementById('SaveButton').disabled, false);
    } finally { dom.window.close(); }
});

for (const action of ['banner', 'error', 'ignore']) {
    test(`a parked lease revalidates on persisted restoration before accepting ${action}`, async () => {
        let readyCalls = 0;
        let deadline = 0;
        const { dom } = loadDraft(message => {
            if (message.type !== 'DRAFT_READY') return { ok: true };
            if (++readyCalls === 1) {
                deadline = Date.now() + 60_000;
                return { action: 'wait', message: 'Waiting for the lease.', retryAt: deadline };
            }
            return { action, classification: 'strong', confidence: 90 };
        });
        try {
            const transition = (type: string, persisted: boolean) => dom.window.dispatchEvent(new dom.window.PageTransitionEvent(type, { persisted }));
            const doc = dom.window.document;
            await waitForCondition(() => /Waiting for the lease/.test(doc.getElementById('bpb-draft-banner')?.textContent ?? ''));
            transition('pagehide', true);
            dom.window.Date.now = () => deadline + 1;
            assert.equal(readyCalls, 1, 'parked timers must not run');
            transition('pageshow', true);
            assert.equal(doc.getElementById('SaveButton').disabled, true, 'restoring never authorizes Save itself');
            transition('pageshow', true);
            await waitForCondition(() => readyCalls === 2);
            assert.equal(readyCalls, 2, 'a persisted restore requests exactly one fresh handshake');
            await waitForCondition(() => doc.getElementById('SaveButton').disabled === (action === 'error'));
            assert.equal(doc.getElementById('SaveButton').disabled, action === 'error');
            transition('pagehide', true);
            transition('pageshow', true);
            await waitForCondition(() => readyCalls === 3);
            assert.equal(readyCalls, 3, 'later traversals revalidate independently');
        } finally { dom.window.close(); }
    });
}

test('persisted restoration bypasses an unresolved old handshake and ignores its later reply', async () => {
    let release!: (value: DraftResponse) => void;
    let readyCalls = 0;
    const { dom } = loadDraft(message => {
        if (message.type !== 'DRAFT_READY') return { ok: true };
        return ++readyCalls === 1 ? new Promise(resolve => { release = resolve; }) : { action: 'wait' };
    });
    try {
        await waitForCondition(() => release);
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true }));
        await waitForCondition(() => readyCalls === 2);
        assert.equal(readyCalls, 2, 'the abandoned runtime promise must not hold the new queue');
        release({ action: 'ignore' });
        await waitForAsync();
        assert.equal(dom.window.document.getElementById('SaveButton').disabled, true, 'the old reply cannot authorize Save');
    } finally { dom.window.close(); }
});

test('suspending an in-flight Preview acknowledgment rolls back owned fields without replaying it', async () => {
    let release!: (value: DraftResponse) => void;
    let readyCalls = 0;
    let previews = 0;
    const { dom, messages } = loadDraft(message => {
        if (message.type === 'DRAFT_PREVIEW_STARTED') return new Promise(resolve => { release = resolve; });
        if (message.type !== 'DRAFT_READY') return { ok: true };
        return ++readyCalls === 1 ? {
            action: 'apply', jobId: 'job', pid: '12', cid: '34',
            fields: { date: '2026-07-01', suffix: 'b', fillAscentDetails: false },
            gpx: '<gpx><trk><trkseg><trkpt lat="47" lon="-121"/></trkseg></trk></gpx>',
        } : { action: 'preview-error' };
    });
    try {
        dom.window.document.getElementById('GPXPreview').addEventListener('click', () => previews++);
        await waitForCondition(() => release);
        dom.window.document.getElementById('DateText').value = 'user correction';
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true }));
        await waitForCondition(() => readyCalls === 2);
        assert.equal(readyCalls, 2);
        release({ ok: true });
        await waitForAsync();
        assert.equal(previews, 0);
        assert.equal(dom.window.document.getElementById('DateText').value, 'user correction');
        assert.equal(dom.window.document.getElementById('SuffixText').value, '');
        assert.equal(dom.window.document.getElementById('GPXUpload').files!.length, 0);
        assert.equal(dom.window.document.getElementById('SaveButton').disabled, true);
        assert.equal(messages.filter(message => message.type === 'DRAFT_PREVIEW_STARTED').length, 1);
    } finally { dom.window.close(); }
});
