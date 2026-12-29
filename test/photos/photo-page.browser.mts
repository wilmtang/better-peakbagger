// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { marked } from 'marked';
import { COPY_FILES, ENTRIES } from '../../scripts/build-config.mts';
import { photoProject as Project } from '../../src/photos/photo-project.ts';

const html = await fs.readFile(new URL('../../photos/photos.html', import.meta.url), 'utf8');
const source = await fs.readFile(new URL('../../photos/photos.ts', import.meta.url), 'utf8');
const styles = await fs.readFile(new URL('../../photos/photos.css', import.meta.url), 'utf8');
const panelStyles = await fs.readFile(new URL('../../src/theme/panel.css', import.meta.url), 'utf8');
const dom = fixtureDom(html);
const doc = dom.window.document;
// The settings page is a separate document, so its section ids can only be
// checked against the photo page's deep links by parsing both.
const optionsHtml = await fs.readFile(new URL('../../options/options.html', import.meta.url), 'utf8');
const optionsDoc = fixtureDom(optionsHtml).window.document;
const guideHtml = await fs.readFile(new URL('../../photos/guide.html', import.meta.url), 'utf8');
const readme = await fs.readFile(new URL('../../README.md', import.meta.url), 'utf8');
// The README is an overview, not another copy of the detailed photo contract.
const detailedPhotoDocs = Object.fromEntries(await Promise.all([
    ['PRIVACY.md', '../../PRIVACY.md'],
    ['docs/architecture.md', '../../docs/architecture.md'],
    ['docs/photo-topo-editor.md', '../../docs/photo-topo-editor.md'],
].map(async ([name, relative]) => [
    name,
    await fs.readFile(new URL(relative, import.meta.url), 'utf8'),
])));

const assertReadmePhotoOverview = (contents: string) => {
    const base = 'https://readme.invalid/', targets = new Set();
    marked.walkTokens(marked.lexer(contents), token => {
        if (token.type !== 'link') return;
        const target = new URL(token.href, base);
        if (target.origin === new URL(base).origin) targets.add(target.pathname);
    });
    for (const target of ['/docs/photo-topo-editor.md', '/PRIVACY.md'])
        assert.ok(targets.has(target), `README.md must link to ${target}`);
    const normalized = contents.replace(/\s+/g, ' ');
    assert.doesNotMatch(normalized,
        /images follow ImgBB's 32 MiB|refuses source or export blobs over 32 MiB|through exactly 32 MiB/i,
        'README.md must not restore the obsolete local upload limit');
    assert.doesNotMatch(normalized, /no page can read it back|neither page can read a saved key back/i,
        'README.md must not restore the false key disclosure');
};

test('the packaged photo page exposes the editor, library, and credential boundaries', () => {
    const entry = ENTRIES.find(candidate => candidate.out === 'photos/photos.js');
    assert.deepEqual(entry?.sources, [
        'settings/settings-schema.ts',
        'settings/settings.ts',
        'photos/photo-project.ts',
        'photos/photo-renderer.ts',
        'photos/photo-library.ts',
        'photos/photo-store.ts',
        'photos/photo-archive.ts',
        'photos/imgbb-client.ts',
        'photos/photo-report-size.ts',
        'photos/photo-upload-transaction.ts',
        'photos/report-photo.ts',
        'photos-main.js',
    ]);
    assert.ok(COPY_FILES.some(([from, to]) =>
        from === 'photos/photos.html' && to === 'photos/photos.html'));
    assert.ok(COPY_FILES.some(([from, to]) =>
        from === 'photos/photos.css' && to === 'photos/photos.css'));
    assert.equal(doc.querySelector('script[src="photos.js"]')?.hasAttribute('defer'), true);
    assert.deepEqual([...doc.querySelectorAll('script')].map(node => node.getAttribute('src')),
        ['photos-head.js', 'photos.js'],
        'the extension page must not use inline scripts, and must resolve its theme first');
    // The head bundle runs before the stylesheet so the stored Light/Dark
    // preference is on the root element before anything can paint.
    const head = doc.querySelector('script[src="photos-head.js"]');
    assert.equal(head.hasAttribute('defer'), false);
    assert.equal(head.compareDocumentPosition(doc.querySelector('link[rel="stylesheet"]'))
        & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.deepEqual(ENTRIES.find(candidate => candidate.out === 'photos/photos-head.js')?.sources,
        ['settings/settings-schema.ts', 'settings/settings.ts', 'theme/panel-theme.ts'],
        'the photo page must reuse the shared panel theme bootstrap');
    const manualCopy = doc.getElementById('toast-copy-value');
    assert.equal(manualCopy?.readOnly, true);
    assert.ok(manualCopy?.hasAttribute('hidden'),
        'the complete URL appears only when copy recovery owns the toast');
});

// The photo editor and Settings each used to own a :root palette, and they
// drifted into two different-looking products — cool grey and blue against warm
// grey and green. The panel design language now has one home, loaded first by
// every extension page; a page stylesheet that re-declares a token has started
// a third.
test('every extension panel paints from the one shared design language', async () => {
    assert.ok(COPY_FILES.some(([from, to]) =>
        from === 'src/theme/panel.css' && to === 'css/panel.css'));
    for (const page of [doc, fixtureDom(await fs.readFile(
        new URL('../../photos/guide.html', import.meta.url), 'utf8')).window.document, optionsDoc]) {
        assert.deepEqual(
            [...page.querySelectorAll('link[rel="stylesheet"]')].map(node => node.getAttribute('href'))[0],
            '../css/panel.css',
            'the shared stylesheet loads before the page stylesheet that overrides it');
    }
    assert.doesNotMatch(styles, /:root\[data-bpb-theme/);
    assert.doesNotMatch(styles, /^\s*--(bg|card|border|text|sub|accent|link|danger|shadow):/m);

    // One palette follows the root color scheme, including explicit overrides.
    assert.match(panelStyles, /color-scheme:\s*light dark/);
    assert.match(panelStyles, /--bg:\s*light-dark\(var\(--light-bg\),\s*var\(--dark-bg\)\)/);
    assert.match(panelStyles, /:root\[data-bpb-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/);
    assert.match(panelStyles, /:root\[data-bpb-theme="light"\]\s*\{[^}]*color-scheme:\s*light/);
    assert.match(panelStyles,
        /\[hidden\]\s*\{\s*display:\s*none\s*!important/,
        'author layout rules must not override the native hidden state');
});

test('the API key is a password field inside a modal outside the editor, and finish actions share one group', () => {
    const key = doc.getElementById('imgbb-key');
    const credentialForm = doc.getElementById('credential-form');
    const credentialHelp = doc.getElementById('credential-help');
    const credentialNote = doc.getElementById('credential-note');
    assert.equal(key.type, 'password');
    assert.equal(key.autocomplete, 'off');
    assert.equal(key.getAttribute('aria-describedby'), 'credential-help credential-note');
    assert.equal(credentialForm.firstElementChild, credentialHelp,
        'key setup should come before the credential controls and storage details');
    assert.equal(credentialHelp.querySelector('a')?.textContent, 'How to get your key');
    assert.equal(credentialHelp.querySelector('a')?.getAttribute('href'), 'guide.html#key');
    assert.match(credentialHelp.textContent,
        /about 15 seconds with\s+Google or another third-party sign-in/i);
    const credentialText = credentialNote.textContent.replace(/\s+/g, ' ');
    assert.match(credentialText,
        /never exposed to\s+Peakbagger, another website, GitHub, browser sync, or status UI/i);
    assert.match(credentialText,
        /packaged photo page for the direct ImgBB upload/i);
    const dialog = doc.getElementById('imgbb-dialog');
    assert.equal(dialog.tagName, 'DIALOG');
    assert.equal(dialog.parentElement, doc.body, 'editor shortcuts never see keys typed into the dialog');
    assert.ok(dialog.contains(credentialForm));
    assert.equal(doc.getElementById('credential-card'), null, 'no key form sits above the editor');
    assert.equal(doc.getElementById('forget-key').textContent.trim(), 'Forget');
    const finish = doc.getElementById('finish-actions');
    assert.equal(finish.getAttribute('role'), 'group');
    assert.ok(finish.closest('.editor-topbar'), 'finish actions stay in the top bar');
    assert.deepEqual([...finish.querySelectorAll('button')].map(button => button.textContent.trim()),
        ['Upload to ImgBB…', 'Copy image', 'Export image']);
    assert.equal(doc.querySelectorAll('#upload-insert').length, 1);
});

test('file format, JPEG quality, and the encoded size are summarized beside the canvas', () => {
    const format = doc.getElementById('upload-format');
    assert.deepEqual([...format.options].map(option => [option.value, option.textContent.trim()]), [
        ['original', 'Original format'],
        ['png', 'PNG · lossless'],
        ['jpeg', 'JPEG · smaller file'],
    ]);
    const quality = doc.getElementById('jpeg-quality');
    assert.equal(quality.type, 'range');
    assert.equal(quality.min, '10');
    assert.equal(quality.max, '100');
    assert.equal(quality.getAttribute('aria-describedby'), 'jpeg-quality-note');
    assert.match(doc.getElementById('jpeg-quality-note').textContent, /smaller file/i);
    assert.equal(doc.getElementById('jpeg-quality-control').hidden, true,
        'quality only appears when the effective output is JPEG');
    const estimate = doc.getElementById('upload-estimate').parentElement;
    assert.equal(estimate!.getAttribute('role'), 'status');
    assert.equal(estimate!.getAttribute('aria-live'), 'polite');
    assert.match(estimate!.textContent, /full resolution.+annotations included/is);
    assert.ok(format.closest('.editor-sidebar .file-options'), 'file options sit in the inspector');
    assert.match(doc.querySelector('label.upload-option > span').textContent, /^File format$/);
    const summary = doc.getElementById('output-summary');
    assert.ok(summary.closest('.viewport-actions'), 'the format summary stays in view beside the photo');
    assert.equal(summary.tagName, 'BUTTON');
    assert.match(source, /ascentBackupEnabled\s+&& cachedExport\.encoded\.bytes > GITHUB_CAMO_PREVIEW_BYTES/);
    assert.doesNotMatch(styles, /\.upload-estimate\.is-warning/,
        'a GitHub preview limitation is descriptive context, not an upload error');
});

test('report sizing is contextual, synchronized, and explicit about full-resolution upload', () => {
    const controls = [...doc.querySelectorAll('[data-report-width-control]')];
    const selects = [...doc.querySelectorAll('[data-report-width]')];
    assert.equal(controls.length, 2, 'Editor and Library each expose the same insertion choice');
    assert.equal(selects.length, 2);
    assert.ok(controls.every(control => control.hidden),
        'the choice stays out of Photo Topos unless a report is waiting');
    assert.ok(controls.every(control => /upload stays full resolution/i.test(control.textContent)));
    assert.match(source, /ReportSize\.displayWidth\(inserting\.export!\.width, reportImageWidth\)/);
    assert.match(source, /ReportSize\.displayWidth\(item\.export!?\.width, reportImageWidth\)/);
    assert.match(source, /\{ displayWidth \}/);
});

test('all planned topo tools and accessible editor controls are present', () => {
    assert.deepEqual(
        [...doc.querySelectorAll('[data-tool]')].map(button => button.dataset.tool),
        ['select', 'route', 'drawing', 'bolt', 'anchor', 'piton', 'rappel', 'belay', 'pitch', 'text'],
    );
    for (const id of [
        'photo-file',
        'photo-title',
        'photo-caption',
        'photo-viewport',
        'photo-overlay',
        'add-at-center',
        'annotation-list',
        'route-points',
        'route-point-list',
        'finish-route',
        'object-color',
        'object-opacity',
        'object-rotation',
        'route-width',
        'route-width-value',
        'route-stroke',
        'route-arrow',
        'route-smooth',
        'object-scale',
        'object-scale-value',
        'pitch-number',
        'object-text',
        'text-align',
        'label-background',
        'library-search',
        'library-filter',
        'library-pagination',
        'library-previous',
        'library-page-status',
        'library-next',
        'import-project',
        'photo-backup-status',
        'backup-library',
    ]) assert.ok(doc.getElementById(id), id);
    assert.equal(doc.getElementById('photo-viewport').tabIndex, 0);
    assert.equal(doc.getElementById('photo-overlay').getAttribute('aria-hidden'), 'true');
    assert.equal(doc.getElementById('annotation-list').tagName, 'OL');
    assert.equal(doc.getElementById('route-point-list').tagName, 'OL');
    assert.ok(doc.getElementById('editor-status').hasAttribute('aria-live'));
    assert.equal(doc.getElementById('library-pagination').getAttribute('aria-label'),
        'Photo library pages');
    assert.equal(doc.getElementById('library-page-status').getAttribute('aria-live'), 'polite');
});

test('desktop annotation panels scroll inside a stable editor body', () => {
    assert.match(styles, /\.editor-body\s*\{[^}]*height:\s*calc\(var\(--photo-viewport-height,[^;]+;[^}]*min-height:\s*0;/s,
        'selection-specific inspector controls must not resize and recenter the photo viewport');
    assert.match(styles,
        /@media \(max-width:\s*900px\)[\s\S]*?\.editor-body\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*600px;/,
        'the stacked narrow layout should grow naturally instead of clipping its panels');
    assert.match(source, /renderOverlaySvg\(project, \{ interactive: true \}\)/,
        'the editor must request hit targets without adding them to flattened exports');
});

test('history actions use recognizable mirrored icons with accessible names', () => {
    const undo = doc.getElementById('undo');
    const redo = doc.getElementById('redo');
    assert.equal(undo.getAttribute('aria-label'), 'Undo');
    assert.equal(redo.getAttribute('aria-label'), 'Redo');
    assert.equal(undo.textContent.trim(), '');
    assert.equal(redo.textContent.trim(), '');
    assert.equal(undo.querySelector('svg')?.getAttribute('aria-hidden'), 'true');
    assert.equal(redo.querySelector('svg')?.getAttribute('aria-hidden'), 'true');
    assert.notEqual(
        undo.querySelector('path')?.getAttribute('d'),
        redo.querySelector('path')?.getAttribute('d'),
        'undo and redo should point in opposite directions',
    );
});

test('every climbing symbol is painted from the renderer and reachable by keyboard', () => {
    // A hand-drawn glyph on the button is a symbol that can disagree with the
    // one the export paints, so the marker tools declare a slot the page fills
    // from photo-renderer instead of carrying their own artwork.
    const symbolTools = [...doc.querySelectorAll('[data-tool]')]
        .filter(button => button.querySelector('[data-symbol]'))
        .map(button => button.dataset.tool);
    assert.deepEqual(symbolTools, [...Project.MARKER_TYPES]);
    for (const button of doc.querySelectorAll('[data-tool] [data-symbol]')) {
        assert.equal(button.dataset.symbol, button.closest('[data-tool]')!.dataset.tool);
        assert.equal(button.childElementCount, 0, 'the slot must be filled at runtime');
    }
    // The rail's own hints are what the page reads to build its shortcut map,
    // so a key printed on a button is always a key that arms it.
    const keys = [...doc.querySelectorAll('[data-tool]')].map(button => ({
        tool: button.dataset.tool,
        key: button.querySelector('kbd')?.textContent.trim().toLowerCase(),
        title: button.getAttribute('title'),
    }));
    assert.ok(keys.every(entry => entry.key?.length === 1), 'every tool needs a shortcut hint');
    assert.equal(new Set(keys.map(entry => entry.key)).size, keys.length, 'shortcuts must be unique');
    assert.ok(keys.every(entry => entry.title), 'every tool needs a plain-language title');
});

test('placing a symbol leaves its tool armed and the route shows its first point', () => {
    // Reverting to Select after one symbol made a pitch of protection a
    // click-a-tool-per-mark chore; Esc is the documented way back out.
    assert.doesNotMatch(source, /setTool\('select'\);\s*\n\s*if \(type === 'text'\)/);
    assert.match(source, /activeTool !== 'select'\) setTool\('select'\)/);
    assert.match(source, /renderRoutePreview/);
    // An armed placement tool must not have its click taken by the vertex
    // handles of the route the user just drew, which is exactly where the
    // belays and bolts go.
    assert.match(source, /activeTool === 'select' && selected\?\.type === 'route'/);
    assert.match(source, /activeTool === 'select' \? \(event\.target as Element\)\.closest\?\.<HTMLElement>\('\[data-vertex\]'\) : null/);
    // The curve is an intent on the style, not handles the editor has to
    // rebuild, so adding a point cannot silently drop it.
    assert.match(source, /const style = \(object \? object\.style : toolPreferences\[type\]!\.style\)/);
    assert.match(source, /ui\.routeSmooth\.checked = style\.smooth/);
    assert.doesNotMatch(source, /routeHasCurves/);
});

test('a downloaded project can come back in, and a duplicate cannot claim one asset twice', () => {
    const input = doc.getElementById('import-project');
    assert.equal(input.type, 'file');
    assert.match(input.accept, /\.bpb-photo/);
    // Reuniting a bundle with its own id is the point — that is how a restored
    // GitHub record finds its pixels — but two records must never end up
    // claiming one published ImgBB asset.
    assert.match(source, /readProjectArchive/);
    assert.match(source, /existing \? crypto\.randomUUID\(\) : imported\.localId/);
    assert.match(source, /sha256 !== importedProject\.image\.sourceSha256/);
    assert.match(source, /Project\.matchingImageDimensions\(importedProject\.image, imported\.source\)/);
    assert.match(source, /Project\.matchingImageDimensions\(importedProject\.image, bitmap\)/);
    assert.match(source, /Archive\.projectArchiveSize/);
    assert.match(source, /archiveBytes > Archive\.MAX_ARCHIVE_BYTES/);
});

test('the photo chooser states decode bounds separately from provider and project limits', () => {
    const zone = doc.getElementById('editor-empty');
    assert.ok(zone.closest('#editor-workspace .viewport-column'), 'the chooser is the empty canvas');
    assert.match(zone.querySelector('h2').textContent, /drop a photo here/i);
    assert.match(zone.querySelector('.photo-import-hint').textContent, /paste one/i);
    assert.equal(doc.getElementById('photo-file').accept, 'image/*');
    const limits = doc.querySelector('.viewport-actions .photo-drop-limits').textContent;
    assert.match(limits, /128 MiB/);
    assert.match(limits, /64 MP and\s+16,384 px per side/);
    assert.match(limits, /never changes your file/);
    assert.doesNotMatch(limits, /32 MB/);
    assert.match(source, /above the 40 MiB project limit/);
});

test('README points to detailed photo and privacy documentation without duplicating their copy', () => {
    assertReadmePhotoOverview(readme);
});

test('README overview checks accept rewording, renamed links and section anchors', () => {
    for (const summary of [
        'Edit photos with your own ImgBB key. [Help](docs/photo-topo-editor.md) · [Privacy](PRIVACY.md)',
        'Your saved ImgBB key stays on this device. [Photo details](./docs/photo-topo-editor.md#limits) and [Data handling](./PRIVACY.md#photos)',
    ]) assertReadmePhotoOverview(summary);
});

test('README overview checks still reject missing guides and known false claims', () => {
    const links = '[Photos](docs/photo-topo-editor.md) [Privacy](PRIVACY.md)';
    for (const target of ['docs/photo-topo-editor.md', 'PRIVACY.md']) {
        assert.throws(() => assertReadmePhotoOverview(links.replace(target, `https://elsewhere.invalid/${target}`)), /must link to/);
    }
    assert.throws(() => assertReadmePhotoOverview(`${links} Better Peakbagger refuses source or export blobs over 32 MiB.`), /obsolete local upload limit/);
    assert.throws(() => assertReadmePhotoOverview(`${links} No page can read it back.`), /false key disclosure/);
});

test('detailed photo documentation separates decode, upload, and project-archive bounds', () => {
    for (const [name, contents] of Object.entries(detailedPhotoDocs) as [string, string][]) {
        assert.match(contents, /128 MiB/i, `${name} must state the encoded-source budget`);
        assert.match(contents, /64 megapixels/i, `${name} must state the decoded-pixel budget`);
        assert.match(contents, /16,384 pixels/i, `${name} must state the per-axis budget`);
        assert.match(contents, /40 MiB/i, `${name} must state the project-bundle budget`);
        assert.match(contents, /ImgBB.{0,40}(?:applies|decides)/i,
            `${name} must leave the upload-size decision with ImgBB`);
        assert.doesNotMatch(contents,
            /images follow ImgBB's 32 MiB|refuses source or export blobs over 32 MiB|through exactly 32 MiB/i,
            `${name} must not restore the obsolete local upload limit`);
    }
});

test('every detailed photo surface states the exact saved-key disclosure boundary', () => {
    const surfaces = {
        ...detailedPhotoDocs,
        'photos/photos.html': html,
        'photos/guide.html': guideHtml,
    };
    for (const [name, contents] of Object.entries(surfaces) as [string, string][]) {
        const normalized = contents.replace(/\s+/g, ' ');
        assert.match(normalized, /saved key remains in device-local extension storage/i,
            `${name} must say where the saved key remains`);
        assert.match(normalized,
            /never exposed to Peakbagger, another website, GitHub, browser sync, or status UI/i,
            `${name} must name every excluded consumer`);
        assert.match(normalized, /exact packaged photo page/i,
            `${name} must name the only extension-page recipient`);
        assert.match(normalized, /direct (?:ImgBB )?upload(?: to ImgBB)?/i,
            `${name} must explain why that photo page receives the key`);
        assert.doesNotMatch(normalized, /no page can read it back|neither page can read a saved key back/i,
            `${name} must not restore the false disclosure`);
    }
});

test('page orchestration avoids page-owned storage sync and raw HTML assignment', () => {
    assert.doesNotMatch(source, /storage\.sync/);
    assert.doesNotMatch(source, /\.innerHTML\s*=/);
    assert.doesNotMatch(source, /from ['"]jszip['"]/);
    assert.match(source, /PHOTO_IMGBB_LEASE_KEY/);
    assert.match(source, /PHOTO_INSERT_COMMIT/);
    assert.match(source, /Settings\.set\(\{ reportImageWidth: choice\.width \}\)/);
    assert.match(source, /outcome-unknown/);
    assert.match(source, /GITHUB_PHOTOS_BACKUP/);
    // Settings owns the same device-local key, so this page cannot keep
    // reporting the state it read when the tab first loaded.
    assert.match(source, /window\.addEventListener\('focus'[\s\S]{0,240}refreshCredential\(\)/);
});

test('the library renders one bounded thumbnail page and debounces catalog search', () => {
    assert.match(source, /const LIBRARY_PAGE_SIZE = 48/);
    assert.match(source, /store\.getThumbnails\(pageItems\.map/);
    assert.doesNotMatch(source, /cardFor[\s\S]{0,240}store\.getBundle/);
    assert.match(source, /LIBRARY_SEARCH_DELAY_MS = 180/);
    assert.match(source, /store\.pruneDeletedAssets\(\{/);
    assert.match(source, /image\.replaceWith\(element\('div', 'photo-placeholder', 'Preview unavailable'\)\)/);
    assert.doesNotMatch(source, /addEventListener\('error'[\s\S]{0,240}(putPhoto|markUnreachable|notifyBackupChanged)/);
});

test('GitHub recovery copy states the metadata-only boundary beside its actions', () => {
    const card = doc.querySelector('.backup-card');
    assert.match(card.textContent, /photo-library\.json/);
    assert.match(card.textContent, /Original images, API keys, and remote deletion links stay on this device/);
    assert.equal(card.querySelector('#photo-backup-settings').getAttribute('href'),
        '../options/options.html#github-photos-backup');
    // The library keeps the one action worth having while looking at photos.
    // Restore replaces local records and the automatic toggle is a stored
    // preference, so both belong with every other backup, in Settings.
    assert.ok(card.querySelector('#backup-library'));
    assert.equal(doc.getElementById('restore-library'), null);
    assert.equal(doc.getElementById('auto-backup-library'), null);
    assert.ok(optionsDoc.getElementById('photos-restore'));
    assert.ok(optionsDoc.getElementById('photos-auto-backup'));
    // Restoring is preview-first in an in-page panel, not a confirm() the
    // browser can suppress after the first one.
    assert.equal(optionsDoc.getElementById('photos-restore-confirmation').hidden, true);
    assert.match(optionsDoc.getElementById('github-photos-backup').textContent,
        /does not store the images themselves, your ImgBB API key, or the links that delete/);
});

test('settings deep links land on section ids the settings page actually defines', () => {
    // A fragment that names nothing scrolls nowhere: the browser silently
    // leaves the reader at the top of Settings instead of the control the
    // link promised. Resolve every link so renaming a section breaks a test
    // rather than the navigation.
    const targets = [...doc.querySelectorAll('a[href]')]
        .map(link => link.getAttribute('href'))
        .filter(href => !/^[a-z][a-z0-9+.-]*:/i.test(href!))
        .map(href => ({ href, id: /^(?:\.{1,2}\/)*options\/options\.html#(.+)$/.exec(href!)?.[1] }))
        .filter(target => target.id);
    assert.ok(targets.length, 'the photo page should deep-link into the settings page');
    for (const { href, id } of targets) {
        assert.ok(optionsDoc.getElementById(id!),
            `${href} points at a section id options.html does not define`);
    }
});
