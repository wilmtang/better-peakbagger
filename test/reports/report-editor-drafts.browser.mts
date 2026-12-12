// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { fireTrustedEvent, waitFor } from '../helpers/fixture-page.mts';
import { loadEditor, editorReady, editors, typeRich, typeMarkdown, modeButton, DRAFT_KEY, type EditorPage, type LoadEditorOptions } from '../helpers/report-editor-page.mts';
import type { StubMessage } from '../helpers/page-types.mts';
import { createReportDraftRoutes } from '../../src/background/report-draft-routes.ts';

// A stored or patched report draft, as these tests read and write it.
interface DraftRecord {
    text?: string;
    mode?: string;
    deletedGeneration?: string;
    label?: { peak?: unknown };
    pendingSave?: { attemptId?: string; identity?: unknown };
}
const draftIn = (patch: Record<string, unknown>, key = DRAFT_KEY) => patch[key] as DraftRecord | undefined;
const pendingSaveOf = (dom: EditorPage, key = DRAFT_KEY) => (dom.chrome._localStore[key] as DraftRecord).pendingSave!;
// A worker reply, as these tests read it.
type WorkerReply = { ok?: boolean; written?: boolean; reason?: string; generation?: string; finalized?: boolean };
type TimerCallback = (...args: unknown[]) => void;

const sharedEditor = (first: EditorPage, options: LoadEditorOptions = {}) => loadEditor({ ...options, prepare: second => {
    second.chrome.storage.local = first.chrome.storage.local;
    second.chrome._localStore = first.chrome._localStore;
    // Both documents must use one production worker queue, as real tabs do.
    Object.defineProperty(second.chrome.runtime, 'sendMessage', { value: first.chrome.runtime.sendMessage });
} });

test('startup pruning of an unrelated expired draft does not reject this editor’s first save', async () => {
    const expiredKey = 'bpbReportDraft:900001:a123';
    const dom = await loadEditor({ settings: { addReportCredit: false }, accelerateAutosave: true,
        drafts: { [expiredKey]: { text: 'Expired unrelated report', mode: 'rich', savedAt: Date.now() - 15 * 86400000 } } });
    try {
        await editorReady(dom); await waitFor(dom, () => editors(dom).rich);
        await waitFor(dom, () => !dom.chrome._localStore[expiredKey]);
        typeRich(dom, '<p>Work in the only open editor</p>');
        await waitFor(dom, () => /Draft saved|saved this draft|draft changed|Draft not saved/.test(
            dom.window.document.querySelector('.bpb-re-status').textContent));
        assert.match(dom.window.document.querySelector('.bpb-re-status').textContent, /Draft saved on this device/);
        assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'Work in the only open editor');
        assert.equal(dom.window.document.querySelector('.bpb-re-save-recovery').hidden, true);
    } finally { dom.window.close(); }
});

test('an untouched old editor leaves another editor’s newer draft intact on page exit', async () => {
    for (const report of ['', 'Old report']) for (const persisted of [false, true]) {
        const first = await loadEditor({ report, settings: { addReportCredit: false } });
        let second: EditorPage | undefined;
        try {
            await editorReady(first); await waitFor(first, () => editors(first).rich);
            second = await sharedEditor(first, { report, settings: { addReportCredit: false }, accelerateAutosave: true });
            await editorReady(second!); await waitFor(second!, () => editors(second!).rich);
            typeRich(second, '<p>Newer work</p>');
            await waitFor(second, () => first.chrome._localStore[DRAFT_KEY]?.text === 'Newer work');
            const saved = structuredClone(first.chrome._localStore[DRAFT_KEY]);
            first.window.dispatchEvent(new first.window.PageTransitionEvent('pagehide', { persisted }));
            await first.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
            assert.deepEqual(first.chrome._localStore[DRAFT_KEY], saved);
        } finally { first.window.close(); second?.window.close(); }
    }
});

test('conflicting edits preserve the other editor’s version and expose a recovery copy', async () => {
    const first = await loadEditor({ report: 'Original', settings: { addReportCredit: false }, accelerateAutosave: true });
    let second: EditorPage | undefined;
    try {
        await editorReady(first); await waitFor(first, () => editors(first).rich);
        second = await sharedEditor(first, { report: 'Original', settings: { addReportCredit: false }, accelerateAutosave: true });
        await editorReady(second!); await waitFor(second!, () => editors(second!).rich);
        typeRich(second, '<p>Other editor wins</p>');
        await waitFor(second, () => first.chrome._localStore[DRAFT_KEY]?.text === 'Other editor wins');
        for (const html of ['<p>Keep my conflicting text</p>', '<p></p>']) {
            typeRich(first, html);
            await waitFor(first, () => /The saved draft changed/.test(first.window.document.querySelector('.bpb-re-status').textContent));
            assert.equal(first.chrome._localStore[DRAFT_KEY].text, 'Other editor wins');
            assert.equal(first.window.document.querySelector('.bpb-re-save-recovery').hidden, false);
        }
    } finally { first.window.close(); second?.window.close(); }
});

test('queued edits in one editor adopt the completing writer’s version', async () => {
    let release: (() => void) | undefined;
    const dom = await loadEditor({ accelerateAutosave: true, prepare: page => {
        const set = page.chrome.storage.local.set;
        page.chrome.storage.local.set = async patch => {
            if (draftIn(patch)?.text === 'First snapshot') await new Promise<void>(resolve => { release = resolve; });
            return set(patch);
        };
    } });
    try {
        await editorReady(dom);
        typeRich(dom, '<p>First snapshot</p>');
        await waitFor(dom, () => release);
        typeRich(dom, '<p>Latest snapshot</p>');
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
        release!();
        await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.text === 'Latest snapshot');
        assert.doesNotMatch(dom.window.document.querySelector('.bpb-re-status').textContent, /The saved draft changed/);
    } finally { dom.window.close(); }
});

test('retired deletion barriers still reject an older editor that originally saw no draft', async () => {
    const dom = await loadEditor({ settings: { addReportCredit: false }, accelerateAutosave: true });
    try {
        await editorReady(dom); await waitFor(dom, () => editors(dom).rich);
        const removal = await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_REMOVE', draftKey: DRAFT_KEY }) as WorkerReply;
        const managerRoutes = createReportDraftRoutes({ ext: dom.chrome, now: Date.now,
            isPeakbaggerSender: () => false, isExtensionPage: () => true,
            // Finalizing a deletion never reaches the shared map.
            mutateMap: (() => {}) as unknown as Parameters<typeof createReportDraftRoutes>[0]['mutateMap'] });
        const finalized = await managerRoutes.handlers.REPORT_DRAFT_FINALIZE_DELETE({ draftKey: DRAFT_KEY, generation: removal.generation }, {}) as WorkerReply;
        assert.equal(finalized.finalized, true);
        typeRich(dom, '<p>Work from the older tab</p>');
        await waitFor(dom, () => /The saved draft changed/.test(dom.window.document.querySelector('.bpb-re-status').textContent));
        assert.equal(dom.chrome._localStore[DRAFT_KEY], undefined);
        assert.equal(dom.window.document.querySelector('.bpb-re-save-recovery').hidden, false);
    } finally { dom.window.close(); }
});

test('editor expiry cleanup cannot remove a save newer than its read', async () => {
    let releaseRead: (() => void) | undefined;
    let reads = 0;
    const fresh = { text: 'newer report from another tab', mode: 'rich', savedAt: Date.now() };
    const dom = await loadEditor({
        drafts: { [DRAFT_KEY]: { text: 'expired report', savedAt: Date.now() - 15 * 86400000 } },
        prepare: d => {
            const get = d.chrome.storage.local.get;
            let held = false;
            d.chrome.storage.local.get = async keys => {
                const result = await get(keys);
                const readsDraft = keys === DRAFT_KEY || (Array.isArray(keys) && keys.includes(DRAFT_KEY));
                if (readsDraft) reads++;
                if (readsDraft && !held) {
                    held = true;
                    await new Promise<void>(resolve => { releaseRead = resolve; });
                }
                return result;
            };
        },
    });
    await waitFor(dom, () => releaseRead);
    await dom.chrome.storage.local.set({ [DRAFT_KEY]: fresh });
    releaseRead!();
    await waitFor(dom, () => reads >= 2);
    // Drain the worker mutation queue after cleanup has re-read its expectation.
    await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, fresh.text);
});

test('edits autosave a local draft keyed to this climber and form', async () => {
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => {
            const doc = d.window.document;
            const select = doc.getElementById('PeakListBox');
            const option = doc.createElement('option');
            option.value = '1234';
            option.textContent = 'Glacier Peak';
            select.append(option);
            select.value = '1234';
            doc.getElementById('DateText').value = '7/12/2026';
        }
    });
    await editorReady(dom);

    typeRich(dom, '<p>autosave me</p>');
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);
    const draft = dom.chrome._localStore[DRAFT_KEY];
    assert.equal(draft.text, 'autosave me');
    assert.equal(draft.mode, 'rich');
    assert.equal(typeof draft.savedAt, 'number');
    assert.deepEqual([...new Set(dom.autosaveDelays)], [800]);
    assert.deepEqual(JSON.parse(JSON.stringify(draft.label)), { peak: 'Glacier Peak', date: '7/12/2026' });
    assert.match(dom.window.document.querySelector('.bpb-re-status').textContent,
        /Draft saved on this device · \d{1,2}:\d{2}:\d{2}(?:\s[AP]M)?$/);
});

test('page fixtures enforce worker identity and reject stale writes after removal', async () => {
    const dom = await loadEditor();
    await editorReady(dom);
    const record = { text: 'stale draft', mode: 'rich', savedAt: Date.now() - 1000 };
    const wrongKey = 'bpbReportDraft:900001:a999';
    const denied = await dom.chrome.runtime.sendMessage({
        type: 'REPORT_DRAFT_WRITE', draftKey: wrongKey, record,
    }) as WorkerReply;
    assert.equal(denied.ok, false);
    assert.equal(dom.chrome._localStore[wrongKey], undefined);
    const removed = await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_REMOVE', draftKey: DRAFT_KEY }) as WorkerReply;
    assert.equal(removed.ok, true);
    const stale = await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_WRITE', draftKey: DRAFT_KEY, record }) as WorkerReply;
    assert.equal(stale.written, false);
    assert.equal(stale.reason, 'superseded');
    assert.ok(dom.chrome._localStore[DRAFT_KEY].deletedGeneration);
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, undefined);
});

test('autosave does not depend on the optional peak label control', async () => {
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => d.window.document.getElementById('PeakListBox').remove()
    });
    await editorReady(dom);

    typeRich(dom, '<p>safe without a peak select</p>');
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);
    const draft = dom.chrome._localStore[DRAFT_KEY];
    assert.equal(draft.text, 'safe without a peak select');
    assert.equal((draft as DraftRecord).label?.peak, undefined);
});

test('autosave reports Unsaved, Saving, failure, and recovery for the latest edit', async () => {
    let releaseFirst: (() => void) | undefined;
    let writeCount = 0;
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => {
            const nativeSet = d.chrome.storage.local.set;
            d.chrome.storage.local.set = async patch => {
                if (typeof draftIn(patch)?.text === 'string') {
                    writeCount++;
                    if (writeCount === 1) await new Promise<void>(resolve => { releaseFirst = resolve; });
                    if (writeCount === 2) throw new Error('QUOTA_BYTES quota exceeded');
                }
                return nativeSet(patch);
            };
        },
    });
    await editorReady(dom);
    const status = dom.window.document.querySelector('.bpb-re-status');
    const recovery = dom.window.document.querySelector('.bpb-re-save-recovery');

    typeRich(dom, '<p>first saved version</p>');
    assert.equal(status.textContent, 'Unsaved changes');
    await waitFor(dom, () => releaseFirst);
    assert.equal(status.textContent, 'Saving…');
    releaseFirst!();
    await waitFor(dom, () => /^Draft saved on this device/.test(status.textContent));
    assert.equal(recovery.hidden, true);

    typeRich(dom, '<p>newer unsaved version</p>');
    assert.equal(status.textContent, 'Unsaved changes');
    await waitFor(dom, () => status.textContent === 'Draft not saved — keep this page open');
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'first saved version');
    assert.equal(dom.window.document.getElementById('JournalText').value, 'newer unsaved version');
    assert.equal(recovery.hidden, false);
    assert.match(recovery.textContent, /Keep this page open.*Copy Markdown/);

    typeRich(dom, '<p>recovered save</p>');
    assert.equal(status.textContent, 'Unsaved changes');
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.text === 'recovered save'
        && /^Draft saved on this device/.test(status.textContent));
    assert.equal(recovery.hidden, true);
});

test('a first autosave failure keeps live content and exposes selected Markdown recovery', async () => {
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => {
            d.chrome.storage.local.set = async () => { throw new Error('storage unavailable'); };
            // A real browser may grant or prompt for the clipboard; this case
            // covers the clipboard refusing.
            Object.defineProperty(d.window.navigator, 'clipboard', { configurable: true,
                value: { writeText: async () => { throw new DOMException('Write permission denied.', 'NotAllowedError'); } } });
        },
    });
    await editorReady(dom);
    typeRich(dom, '<p>copy this <strong>recovery</strong></p>');
    await waitFor(dom, () => dom.window.document.querySelector('.bpb-re-save-recovery')?.hidden === false);
    assert.equal(dom.chrome._localStore[DRAFT_KEY], undefined);
    assert.equal(dom.window.document.getElementById('JournalText').value,
        'copy this [b]recovery[/b]');

    dom.window.document.querySelector('.bpb-re-save-copy').click();
    const manual = dom.window.document.querySelector('.bpb-re-save-manual');
    await waitFor(dom, () => manual.hidden === false);
    assert.equal(manual.value, 'copy this **recovery**');
    assert.equal(dom.window.document.activeElement, manual);
    assert.equal(manual.selectionStart, 0);
    assert.equal(manual.selectionEnd, manual.value.length);
    assert.match(dom.window.document.querySelector('.bpb-re-save-feedback').textContent,
        /Clipboard unavailable/);
});

test('a failed empty-draft removal discloses that the older device copy remains', async () => {
    const older = { text: 'older saved copy', mode: 'rich', savedAt: Date.now() - 1000 };
    const dom = await loadEditor({
        report: 'Current report to clear',
        accelerateAutosave: true,
        drafts: { [DRAFT_KEY]: older },
        prepare: d => {
            const nativeSet = d.chrome.storage.local.set;
            let failed = false;
            d.chrome.storage.local.set = async patch => {
                if (!failed && draftIn(patch)?.deletedGeneration) {
                    failed = true;
                    throw new Error('storage unavailable');
                }
                return nativeSet(patch);
            };
        },
    });
    await editorReady(dom);
    typeRich(dom, '<p></p>');
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await waitFor(dom, () => dom.window.document.querySelector('.bpb-re-status').textContent
        === 'Older saved draft couldn’t be removed');
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'older saved copy');
    assert.match(dom.window.document.querySelector('.bpb-re-save-recovery').textContent,
        /older saved copy is still on this device/i);
});

test('switching saved draft modes marks and persists the latest recovery mode', async () => {
    let releaseMarkdownWrite: (() => void) | undefined;
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => {
            const nativeSet = d.chrome.storage.local.set;
            d.chrome.storage.local.set = async patch => {
                if (draftIn(patch)?.mode === 'markdown') {
                    await new Promise<void>(resolve => { releaseMarkdownWrite = resolve; });
                }
                return nativeSet(patch);
            };
        },
    });
    await editorReady(dom);
    typeRich(dom, '<p>mode recovery</p>');
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.mode === 'rich');

    modeButton(dom.window.document, 'Markdown').click();
    assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, 'Unsaved changes');
    await waitFor(dom, () => releaseMarkdownWrite);
    assert.equal(dom.chrome._localStore[DRAFT_KEY].mode, 'rich',
        'the prior saved draft is still Rich until the new mode write finishes');
    assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, 'Saving…');
    releaseMarkdownWrite!();
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.mode === 'markdown'
        && /^Draft saved on this device/.test(
            dom.window.document.querySelector('.bpb-re-status').textContent));
});

test('mode changes leave an offered recovery copy intact through page exit', async () => {
    for (const report of ['', 'Server text']) for (const addReportCredit of [false, true]) {
        const saved = { text: 'Local [b]work[/b]', source: 'Local **work**', mode: 'markdown', savedAt: Date.now() - 1000 };
        const dom = await loadEditor({ report, settings: { addReportCredit, reportEditorMode: 'rich' },
            drafts: { [DRAFT_KEY]: structuredClone(saved) }, accelerateAutosave: true });
        try {
            const ui = await editorReady(dom);
            await waitFor(dom, () => ui.dataset.mode === 'rich' && !ui.querySelector('.bpb-re-draft').hidden);
            const doc = dom.window.document;
            for (const label of ['Markdown', 'Rich text']) {
                modeButton(doc, label).click();
                assert.equal(ui.dataset.mode, label === 'Markdown' ? 'markdown' : 'rich');
                dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
                await Promise.resolve();
                await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
                assert.deepEqual(dom.chrome._localStore[DRAFT_KEY], saved);
                assert.equal(ui.querySelector('.bpb-re-status').textContent, '');
            }
            ui.querySelector('.bpb-re-draft-restore').click();
            assert.equal(editors(dom).markdown.getValue(), saved.source);
            typeMarkdown(dom, 'Continued work');
            await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.source === 'Continued work');
        } finally { dom.window.close(); }
    }
});

test('deleting an offered draft after switching mode stays deleted until a real edit', async () => {
    const dom = await loadEditor({ report: 'Server text', settings: { reportEditorMode: 'rich' }, accelerateAutosave: true,
        drafts: { [DRAFT_KEY]: { text: 'Local work', mode: 'rich', savedAt: Date.now() - 1000 } } });
    try {
        const ui = await editorReady(dom);
        await waitFor(dom, () => ui.dataset.mode === 'rich' && !ui.querySelector('.bpb-re-draft').hidden);
        modeButton(dom.window.document, 'Markdown').click();
        ui.querySelector('.bpb-re-draft-discard').click();
        await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.deletedGeneration);
        const deleted = structuredClone(dom.chrome._localStore[DRAFT_KEY]);
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide', { persisted: true }));
        await Promise.resolve();
        await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
        assert.deepEqual(dom.chrome._localStore[DRAFT_KEY], deleted);
        typeMarkdown(dom, 'New text');
        await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.source === 'New text');
    } finally { dom.window.close(); }
});

test('an untouched whitespace-only editor cannot consume an offered recovery copy', async () => {
    for (const reportEditorMode of ['rich', 'markdown']) {
        const dom = await loadEditor({
            settings: { reportEditorMode },
            report: ' \r\n\t \n',
            drafts: {
                [DRAFT_KEY]: { text: 'older recovery copy', mode: reportEditorMode, savedAt: Date.now() }
            }
        });
        await editorReady(dom);

        dom.window.dispatchEvent(new dom.window.Event('pagehide'));
        await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
        assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'older recovery copy');
        assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, '',
            `${reportEditorMode} should not report an empty draft as saved`);
    }
});

test('an untouched credit scaffold cannot consume an offered recovery copy', async () => {
    for (const reportEditorMode of ['rich', 'markdown']) {
        const dom = await loadEditor({
            settings: { addReportCredit: true, reportEditorMode },
            drafts: {
                [DRAFT_KEY]: { text: 'older recovery copy', mode: reportEditorMode, savedAt: Date.now() }
            }
        });
        await editorReady(dom);

        dom.window.dispatchEvent(new dom.window.Event('pagehide'));
        await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
        assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'older recovery copy');
        assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, '',
            `${reportEditorMode} should not report a credit scaffold as saved`);
    }
});

test('Rich autosave keeps content plus the generated credit, then removes the credit-only remainder', async () => {
    const dom = await loadEditor({ settings: { addReportCredit: true }, accelerateAutosave: true });
    await editorReady(dom);
    const creditOnlyHtml = editors(dom).rich.getHTML();

    typeRich(dom, `<p>Recover this report.</p>${creditOnlyHtml}`);
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);
    assert.match(dom.chrome._localStore[DRAFT_KEY].text, /^Recover this report\./);

    typeRich(dom, creditOnlyHtml);
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.deletedGeneration);
    assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, '');
});

test('Markdown autosave keeps content plus the generated credit, then removes the credit-only remainder', async () => {
    const dom = await loadEditor({
        settings: { addReportCredit: true, reportEditorMode: 'markdown' },
        accelerateAutosave: true
    });
    await editorReady(dom);
    const creditOnlySource = editors(dom).markdown.getValue();

    typeMarkdown(dom, `Recover this report.\n\n${creditOnlySource}`);
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);
    assert.equal(dom.chrome._localStore[DRAFT_KEY].source, `Recover this report.\n\n${creditOnlySource}`);

    typeMarkdown(dom, ` \n\n${creditOnlySource}\n\t`);
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.deletedGeneration);
    assert.equal(dom.window.document.querySelector('.bpb-re-status').textContent, '');
});

test('a differing stored draft offers management, and Restore applies it in its saved mode', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadEditor({
        report: 'server copy',
        drafts: {
            [DRAFT_KEY]: {
                text: 'draft copy with **md**',
                source: 'draft copy with **md**',
                mode: 'markdown',
                savedAt: Date.now() - 60000
            }
        },
        prepare: d => { d.chrome.runtime.sendMessage = async message => {
            messages.push(message);
            return message.type === 'TRUSTED_ACTION_ISSUE'
                ? { ok: true, token: 'draft-token' }
                : { ok: true };
        }; }
    });
    await editorReady(dom);
    const doc = dom.window.document;

    const draftBar = doc.querySelector('.bpb-re-draft');
    assert.equal(draftBar.hidden, false, 'the draft offer should be visible');
    const actions = [...draftBar.querySelectorAll('button')];
    assert.deepEqual(actions.map(button => button.textContent), [
        'Restore draft', 'Delete draft', 'Manage drafts'
    ]);
    await fireTrustedEvent(actions[2]);
    await waitFor(dom, () => messages.length === 2);
    assert.equal(messages[0].action, 'draft-manager');
    assert.equal(messages[1].type, 'OPEN_DRAFTS_MANAGER');
    assert.equal(messages[1].activationToken, 'draft-token');

    actions[0].click();
    assert.equal(doc.getElementById('bpb-report-editor').dataset.mode, 'markdown');
    assert.equal(editors(dom).markdown.getValue(), 'draft copy with **md**');
    assert.equal(doc.getElementById('JournalText').value, 'draft copy with **md**');
});

test('restoring a lossy draft keeps it in Plain until conversion is explicit', async () => {
    const source = '[iframe src="https://example.com/embed"][/iframe]';
    const dom = await loadEditor({
        report: 'server copy',
        drafts: {
            [DRAFT_KEY]: {
                text: source,
                source,
                mode: 'markdown',
                savedAt: Date.now() - 1000,
            },
        },
    });
    const ui = await editorReady(dom);
    const doc = dom.window.document;
    const restore = [...doc.querySelectorAll('.bpb-re-draft button')]
        .find(button => button.textContent === 'Restore draft');

    restore!.click();
    assert.equal(doc.getElementById('JournalText').value, source);
    assert.equal(ui.dataset.mode, 'plain');
    assert.equal(ui.querySelector('.bpb-re-conversion').hidden, false);

    modeButton(doc, 'Markdown').click();
    assert.equal(ui.dataset.mode, 'plain');
    ui.querySelector('.bpb-re-convert').click();
    assert.equal(ui.dataset.mode, 'markdown');
});

test('Delete draft removes it without touching the form content', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadEditor({
        report: 'server copy',
        drafts: { [DRAFT_KEY]: { text: 'stale draft', mode: 'rich', savedAt: Date.now() - 1000 } },
        prepare: d => {
            d.chrome.runtime.sendMessage = async message => {
                messages.push(structuredClone(message));
                return { ok: true };
            };
        },
    });
    await editorReady(dom);
    const doc = dom.window.document;

    const draftBar = doc.querySelector('.bpb-re-draft');
    [...draftBar.querySelectorAll('button')].find(b => b.textContent === 'Delete draft')!.click();
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.deletedGeneration);
    assert.equal(draftBar.hidden, true);
    assert.equal(doc.getElementById('JournalText').value, 'server copy');
    assert.deepEqual(messages.filter(message => message.type === 'REPORT_DRAFT_SAVE_CANCEL'), [{
        type: 'REPORT_DRAFT_SAVE_CANCEL',
        draftKey: DRAFT_KEY,
    }]);
});

test('a draft equal to the server copy is not offered; its markdown source is adopted', async () => {
    const dom = await loadEditor({
        report: 'Same [b]content[/b].\r\n\r\n- item',   // server echo with CRLF
        drafts: {
            [DRAFT_KEY]: {
                text: 'Same [b]content[/b].\n\n- item',
                source: 'Same **content**.\n\n- item',
                mode: 'markdown',
                savedAt: Date.now() - 1000
            }
        }
    });
    await editorReady(dom);
    const doc = dom.window.document;
    assert.equal(doc.querySelector('.bpb-re-draft').hidden, true);

    modeButton(doc, 'Markdown').click();
    assert.equal(editors(dom).markdown.getValue(), 'Same **content**.\n\n- item');
});

test('a whitespace-only stored draft is deleted instead of silently retained', async () => {
    const dom = await loadEditor({
        drafts: { [DRAFT_KEY]: { text: ' \r\n\t ', mode: 'rich', savedAt: Date.now() - 1000 } }
    });
    await editorReady(dom);

    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.deletedGeneration);
    assert.equal(dom.window.document.querySelector('.bpb-re-draft').hidden, true);
});

for (const saveId of ['SaveButton', 'SaveButton2']) {
    test(`${saveId} retains a tab-bound pending draft through page exit`, async () => {
        const report = 'about to be saved';
        const messages: StubMessage[] = [];
        const dom = await loadEditor({
            report,
            drafts: { [DRAFT_KEY]: { text: report, mode: 'rich', savedAt: Date.now() } },
            prepare: d => {
                d.chrome.runtime.sendMessage = async message => {
                    messages.push(structuredClone(message));
                    return { ok: true };
                };
            },
        });
        await editorReady(dom);

        dom.window.document.getElementById(saveId).click();
        dom.window.dispatchEvent(new dom.window.Event('pagehide'));
        await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.pendingSave);

        assert.equal(dom.chrome._localStore[DRAFT_KEY].text, report);
        assert.deepEqual(JSON.parse(JSON.stringify(pendingSaveOf(dom).identity)), {
            cid: '900001', aid: null, pid: null,
        });
        const pending = messages.filter(message => message.type === 'REPORT_DRAFT_SAVE_PENDING');
        assert.equal(pending.length, 1, 'the ordinary click + submit path must register once');
        assert.equal(pending[0].draftKey, DRAFT_KEY);
        assert.deepEqual(pending[0].identity, { cid: '900001', aid: null, pid: null });
        assert.equal(pending[0].attemptId, pendingSaveOf(dom).attemptId);
        dom.window.close();
    });
}

test('an implicit Save submission retains recovery when no success arrives', async () => {
    const report = 'save by pressing Enter';
    const messages: StubMessage[] = [];
    const dom = await loadEditor({
        report,
        drafts: { [DRAFT_KEY]: { text: report, mode: 'rich', savedAt: Date.now() } },
        prepare: d => {
            d.chrome.runtime.sendMessage = async message => {
                messages.push(structuredClone(message));
                return { ok: true };
            };
        },
    });
    await editorReady(dom);
    const form = dom.window.document.getElementById('JournalText').form!;

    form.dispatchEvent(new dom.window.SubmitEvent('submit', { bubbles: true, cancelable: true }));
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.pendingSave);

    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, report);
    assert.equal(messages.filter(message => message.type === 'REPORT_DRAFT_SAVE_PENDING').length, 1);
    dom.window.close();
});

test('a server validation round-trip offers the still-pending recovery copy', async () => {
    const dom = await loadEditor({ report: 'locally submitted report' });
    await editorReady(dom);
    dom.window.document.getElementById('SaveButton').click();
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.pendingSave);
    const retained = structuredClone(dom.chrome._localStore[DRAFT_KEY]);
    dom.window.close();

    const messages: StubMessage[] = [];
    const returned = await loadEditor({
        report: 'server copy after validation failure',
        drafts: { [DRAFT_KEY]: retained },
        prepare: d => {
            d.chrome.runtime.sendMessage = async message => {
                messages.push(structuredClone(message));
                return { ok: true };
            };
        },
    });
    await editorReady(returned);
    await waitFor(returned, () => !returned.chrome._localStore[DRAFT_KEY]?.pendingSave);
    const draftBar = returned.window.document.querySelector('.bpb-re-draft');

    assert.equal(draftBar.hidden, false);
    assert.match(draftBar.textContent, /locally saved draft/i);
    assert.equal(returned.chrome._localStore[DRAFT_KEY].text, 'locally submitted report');
    assert.equal(messages.some(message => message.type === 'REPORT_DRAFT_SAVE_CANCEL'), true);
    returned.window.close();
});

test('Delete draft removes the recovery copy after pending Save metadata is detached', async () => {
    const dom = await loadEditor({
        report: 'server copy after validation failure',
        drafts: { [DRAFT_KEY]: {
            text: 'locally submitted report', mode: 'rich', savedAt: Date.now() - 1000,
            pendingSave: { attemptId: 'previous-save' },
        } },
    });
    await editorReady(dom);
    await waitFor(dom, () => !dom.chrome._localStore[DRAFT_KEY]?.pendingSave);
    const doc = dom.window.document;
    await waitFor(dom, () => !doc.querySelector('.bpb-re-draft').hidden);
    [...doc.querySelectorAll('.bpb-re-draft button')]
        .find(button => button.textContent === 'Delete draft')!.click();
    await dom.chrome.runtime.sendMessage({ type: 'REPORT_DRAFT_PRUNE', keepKey: DRAFT_KEY });
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, undefined);
    assert.ok(dom.chrome._localStore[DRAFT_KEY].deletedGeneration);
    assert.equal(doc.getElementById('JournalText').value, 'server copy after validation failure');
    dom.window.close();
});

test('a Save flushes a pending autosave and even a late callback retains recovery', async () => {
    const AUTOSAVE_TIMER_ID = 8675309;
    let autosaveCallback: (() => void) | undefined;
    let autosaveCancelled = false;
    const dom = await loadEditor({
        prepare: d => {
            const originalSetTimeout = d.window.setTimeout.bind(d.window);
            const originalClearTimeout = d.window.clearTimeout.bind(d.window);
            d.window.setTimeout = ((callback: TimerCallback, delay = 0, ...args: unknown[]) => {
                if (delay === 800) {
                    autosaveCallback = () => callback(...args);
                    return AUTOSAVE_TIMER_ID;
                }
                return originalSetTimeout(callback, delay, ...args);
            }) as typeof d.window.setTimeout;
            d.window.clearTimeout = timer => {
                if (timer === AUTOSAVE_TIMER_ID) {
                    autosaveCancelled = true;
                    return;
                }
                originalClearTimeout(timer);
            };
        }
    });
    await editorReady(dom);

    typeRich(dom, '<p>timer still pending</p>');
    await waitFor(dom, () => autosaveCallback);
    dom.window.document.getElementById('SaveButton').click();
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    autosaveCallback!(); // Simulate a queued callback delivered despite cancellation.
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.pendingSave);

    assert.equal(autosaveCancelled, true);
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'timer still pending');
    dom.window.close();
});

test('only worker-confirmed success makes in-flight autosaves terminal', async () => {
    const releases: (() => void)[] = [];
    const completions: number[] = [];
    let cleanupCount = 0;
    const dom = await loadEditor({
        accelerateAutosave: true,
        prepare: d => {
            const originalSet = d.chrome.storage.local.set;
            d.chrome.storage.local.set = async patch => {
                if (typeof draftIn(patch)?.text === 'string') {
                    const index = releases.length;
                    await new Promise<void>(resolve => { releases[index] = resolve; });
                    await originalSet(patch);
                    completions.push(index);
                } else {
                    await originalSet(patch);
                    if (draftIn(patch)?.deletedGeneration && completions.length) cleanupCount++;
                }
            };
        }
    });
    await editorReady(dom);

    typeRich(dom, '<p>first in-flight write</p>');
    await waitFor(dom, () => releases.length === 1);
    typeRich(dom, '<p>second in-flight write</p>');
    await new Promise(resolve => dom.window.setTimeout(resolve, 5));
    dom.window.document.getElementById('SaveButton').click();

    await dom.chrome.storage.local.remove(DRAFT_KEY);
    dom.window.document.dispatchEvent(new dom.window.CustomEvent('bpb:report-draft-saved', {
        detail: { draftKey: DRAFT_KEY },
    }));
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));

    releases[0]!();
    await waitFor(dom, () => cleanupCount >= 1);
    assert.deepEqual(completions, [0],
        'the worker-owned draft queue must serialize writes before terminal cleanup');
    assert.ok(dom.chrome._localStore[DRAFT_KEY].deletedGeneration);
    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, undefined);
    dom.window.close();
});

test('a mismatched success event cannot consume or suppress this draft', async () => {
    const report = 'still belongs to this ascent';
    const dom = await loadEditor({ report });
    await editorReady(dom);
    dom.window.document.getElementById('SaveButton').click();
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.pendingSave);

    dom.window.document.dispatchEvent(new dom.window.CustomEvent('bpb:report-draft-saved', {
        detail: { draftKey: 'bpbReportDraft:900001:a999' },
    }));
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);

    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, report);
    dom.window.close();
});

test('a named non-Save submission keeps page-exit draft recovery active', async () => {
    const dom = await loadEditor({ report: 'original' });
    await editorReady(dom);
    typeRich(dom, '<p>keep this after cancelling</p>');
    const doc = dom.window.document;
    const form = doc.getElementById('JournalText').form!;

    form.dispatchEvent(new dom.window.SubmitEvent('submit', {
        bubbles: true,
        cancelable: true,
        submitter: doc.getElementById('CancelButton')
    }));
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]);

    assert.equal(dom.chrome._localStore[DRAFT_KEY].text, 'keep this after cancelling');
    dom.window.close();
});

test('expired and excess drafts are pruned, current key kept', async () => {
    const old = Date.now() - 20 * 24 * 60 * 60 * 1000;
    const dom = await loadEditor({
        drafts: {
            unrelatedCache: { text: 'not a draft', savedAt: old },
            'bpbReportDraft:900001:a1': { text: 'ancient', mode: 'rich', savedAt: old },
            'bpbReportDraft:900001:a2': { text: 'recent other', mode: 'rich', savedAt: Date.now() - 5000 }
        }
    });
    await editorReady(dom);
    await waitFor(dom, () => !dom.chrome._localStore['bpbReportDraft:900001:a1']);
    assert.ok(dom.chrome._localStore['bpbReportDraft:900001:a2'], 'fresh drafts must survive pruning');
    assert.equal(dom.chrome._localStore.unrelatedCache.text, 'not a draft');
});

test('the editor stays out of the way when disabled in settings', async () => {
    const dom = await loadEditor({ settings: { enableReportEditor: false } });
    await new Promise(resolve => setTimeout(resolve, 120));
    const doc = dom.window.document;
    assert.equal(doc.getElementById('bpb-report-editor'), null);
    assert.equal(doc.getElementById('JournalText').classList.contains('bpb-re-hidden'), false);
});

test('page exit cannot write a mode-less draft while the editor is disabled', async () => {
    const dom = await loadEditor({
        settings: { enableReportEditor: false },
        report: 'Peakbagger owns this native report.'
    });
    await new Promise(resolve => setTimeout(resolve, 120));

    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(dom.chrome._localStore[DRAFT_KEY], undefined);
});

test('disabling the setting live hands the form back to the native textarea', async () => {
    const dom = await loadEditor();
    await editorReady(dom);
    const doc = dom.window.document;

    const current = dom.chrome._store.bpbSettings || {};
    await dom.chrome.storage.sync.set({ bpbSettings: { ...current, enableReportEditor: false } });
    await waitFor(dom, () => !doc.getElementById('bpb-report-editor'));
    assert.equal(doc.getElementById('JournalText').classList.contains('bpb-re-hidden'), false);
});

for (const reportEditorMode of ['rich', 'markdown']) {
    test(`live disable makes native text authoritative after ${reportEditorMode} editing`, async () => {
        const AUTOSAVE_TIMER_ID = 20260913;
        const messages: StubMessage[] = [];
        let autosaveCallback: (() => void) | undefined;
        let autosaveCancelled = false;
        const dom = await loadEditor({
            settings: { reportEditorMode, enableGithubBackup: true },
            prepare: d => {
                const originalSetTimeout = d.window.setTimeout.bind(d.window);
                const originalClearTimeout = d.window.clearTimeout.bind(d.window);
                d.window.setTimeout = ((callback: TimerCallback, delay = 0, ...args: unknown[]) => {
                    if (delay === 800) {
                        autosaveCallback = () => callback(...args);
                        return AUTOSAVE_TIMER_ID;
                    }
                    return originalSetTimeout(callback, delay, ...args);
                }) as typeof d.window.setTimeout;
                d.window.clearTimeout = timer => {
                    if (timer === AUTOSAVE_TIMER_ID) {
                        autosaveCancelled = true;
                        return;
                    }
                    originalClearTimeout(timer);
                };
                d.chrome.runtime.getManifest = () => ({ version: '1.2.3' });
                d.chrome.runtime.sendMessage = async message => {
                    messages.push(structuredClone(message));
                    return { ok: true };
                };
            },
        });
        await editorReady(dom);
        if (reportEditorMode === 'rich') typeRich(dom, '<p><strong>old rich</strong></p>');
        else typeMarkdown(dom, '**old markdown**');
        await waitFor(dom, () => autosaveCallback);

        const current = dom.chrome._store.bpbSettings || {};
        await dom.chrome.storage.sync.set({ bpbSettings: { ...current, enableReportEditor: false } });
        await waitFor(dom, () => !dom.window.document.getElementById('bpb-report-editor'));
        assert.equal(autosaveCancelled, true);

        const textarea = dom.window.document.getElementById('JournalText');
        textarea.value = 'NEW NATIVE [b]TEXT[/b]';
        textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        autosaveCallback!(); // A queued callback after cancellation must also use native ownership.
        dom.window.document.getElementById('SaveButton').click();
        dom.window.dispatchEvent(new dom.window.Event('pagehide'));
        await waitFor(dom, () => dom.chrome._localStore[DRAFT_KEY]?.text === textarea.value
            && dom.chrome._localStore[DRAFT_KEY]?.pendingSave);

        const stored = structuredClone(dom.chrome._localStore[DRAFT_KEY]);
        assert.equal(stored.mode, 'plain');
        assert.equal(stored.source, undefined);
        assert.equal(stored.text, 'NEW NATIVE [b]TEXT[/b]');
        const snapshot = messages.find(message => message.type === 'GITHUB_BACKUP_SNAPSHOT') as
            (StubMessage & { snapshot: { report: { markdown: string } } }) | undefined;
        assert.equal(snapshot?.snapshot.report.markdown, 'NEW NATIVE **TEXT**');
        dom.window.close();

        const restored = await loadEditor({
            report: 'server copy',
            drafts: { [DRAFT_KEY]: stored },
        });
        const ui = await editorReady(restored);
        await waitFor(restored, () => !restored.chrome._localStore[DRAFT_KEY]?.pendingSave);
        const restore = [...restored.window.document.querySelectorAll('.bpb-re-draft button')]
            .find(button => button.textContent === 'Restore draft');
        restore!.click();
        assert.equal(ui.dataset.mode, 'plain');
        assert.equal(restored.window.document.getElementById('JournalText').value,
            'NEW NATIVE [b]TEXT[/b]');
        restored.window.close();
    });
}

test('draft keys distinguish editing an ascent from adding one', async () => {
    const messages: StubMessage[] = [];
    const dom = await loadEditor({
        url: 'https://www.peakbagger.com/climber/ascentedit.aspx?aid=123456&cid=900001',
        accelerateAutosave: true,
        prepare: d => {
            d.chrome.runtime.sendMessage = async message => {
                messages.push(structuredClone(message));
                return { ok: true };
            };
        },
    });
    await editorReady(dom);
    typeRich(dom, '<p>edit of an existing ascent</p>');
    await waitFor(dom, () => dom.chrome._localStore['bpbReportDraft:900001:a123456']);
    dom.window.document.getElementById('SaveButton').click();
    await waitFor(dom, () => messages.some(message => message.type === 'REPORT_DRAFT_SAVE_PENDING'));
    await waitFor(dom, () => dom.chrome._localStore['bpbReportDraft:900001:a123456']?.pendingSave);
    const pending = messages.find(message => message.type === 'REPORT_DRAFT_SAVE_PENDING');
    assert.ok(pending, 'the pending save was announced');
    assert.equal(pending.draftKey, 'bpbReportDraft:900001:a123456');
    assert.deepEqual(pending.identity, { cid: '900001', aid: '123456', pid: null });
    assert.equal(pending.attemptId,
        pendingSaveOf(dom, 'bpbReportDraft:900001:a123456').attemptId);
});
