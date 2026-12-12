// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { photoLibrary as Library } from '../../src/photos/photo-library.ts';
import { required } from '../helpers/required.mts';

const TIME = '2026-07-27T18:00:00.000Z';
const LATER = '2026-07-27T18:10:00.000Z';
const HASH = 'a'.repeat(64);
const EXPORT_HASH = 'b'.repeat(64);
const source = {
    fileName: 'north face.jpg',
    mime: 'image/jpeg',
    bytes: 8_000_000,
    width: 4000,
    height: 3000,
    sha256: HASH,
};
const exported = {
    mime: 'image/jpeg',
    bytes: 7_000_000,
    width: 4000,
    height: 3000,
    sha256: EXPORT_HASH,
};
const remote = {
    providerId: 'abc123',
    url: 'https://i.ibb.co/a/topo.jpg',
    displayUrl: 'https://i.ibb.co/a/topo.jpg',
    viewerUrl: 'https://ibb.co/abc123',
    thumbnailUrl: 'https://i.ibb.co/a/topo-thumb.jpg',
    mediumUrl: null,
    uploadedAt: LATER,
    expiresAt: null,
};

const draft = () => required(Library.createDraft({
    localId: 'photo-1',
    title: 'North face topo',
    alt: 'North face with the Northeast Ridge marked in red',
    source,
    now: TIME,
}));

test('latest versions group by source bytes, independent of titles and later report use', () => {
    const older = required(Library.cleanPhoto({ ...draft(), updatedAt: '2026-08-01T00:00:00Z' }));
    const latest = required(Library.createDraft({ localId: 'photo-2', title: 'New title', source, now: LATER }));
    const other = Library.createDraft({ localId: 'photo-3', title: latest.title,
        source: { ...source, sha256: 'c'.repeat(64) }, now: TIME });
    const deleted = required(Library.markDeleted(Library.createDraft({
        localId: 'photo-4', title: 'Deleted', source, now: TIME,
    })));
    assert.deepEqual(Library.latestPhotos([older, other, latest, deleted]).map(photo => photo.localId),
        ['photo-2', 'photo-3']);
    assert.deepEqual(Library.latestPhotos([latest, older])[0], latest);
});

test('removing the latest version does not reveal its superseded history', () => {
    const latest = Library.markDeleted(Library.createDraft({
        localId: 'latest', title: 'Latest', source, now: LATER,
    }));
    assert.deepEqual(Library.latestPhotos([draft(), latest]), []);
    assert.equal(Library.latestPhotos([draft(), Library.restoreDeleted(latest)])[0].localId, 'latest');
});

test('captions are bounded metadata without turning legacy alt text into visible captions', () => {
    const legacy = draft();
    assert.equal(legacy.caption, undefined);
    const photo = required(Library.cleanPhoto({ ...legacy, caption: '  North ridge  ' }));
    assert.equal(photo.caption, 'North ridge');
    assert.equal(photo.alt, legacy.alt);
    assert.equal(Library.search([photo], 'North ridge').length, 1);
    assert.equal(required(required(Library.cleanPhoto({ ...photo, caption: 'x'.repeat(600) })).caption).length, Library.ALT_LIMIT);
    assert.equal(required(Library.cleanPhoto({ ...photo, caption: '' })).caption, undefined);
});

test('creates and idempotently cleans a local draft record', () => {
    const photo = draft();
    assert.equal(photo.remote.state, 'draft');
    assert.equal(photo.export, null);
    assert.equal(photo.assets.originalRetained, true);
    assert.deepEqual(Library.cleanPhoto(photo), photo);
});

// Alt text is optional — an empty description is the decorative-image
// convention — but a record still needs the title that names it in the library.
test('keeps alt text optional and still normalizes what is supplied', () => {
    assert.equal(required(Library.createDraft({
        localId: 'photo-1', title: 'Topo', source, now: TIME,
    })).alt, '');
    assert.equal(required(Library.createDraft({
        localId: 'photo-1', title: 'Topo', alt: '   ', source, now: TIME,
    })).alt, '');
    assert.equal(required(Library.cleanPhoto({ ...draft(), alt: '' })).alt, '');
    assert.equal(required(Library.createDraft({
        localId: 'photo-1', title: 'Topo', alt: '  North   face ', source, now: TIME,
    })).alt, 'North face');
    assert.equal(required(Library.createDraft({
        localId: 'photo-1', title: 'Topo', alt: 'o'.repeat(Library.ALT_LIMIT + 10), source, now: TIME,
    })).alt.length, Library.ALT_LIMIT);
});

test('still requires a title on every record', () => {
    assert.equal(Library.createDraft({
        localId: 'photo-1', alt: 'North face', source, now: TIME,
    }), null);
    assert.equal(Library.cleanPhoto({ ...draft(), title: '   ' }), null);
});

test('moves through upload, ambiguous, completed, and observed-health states', () => {
    const photo = draft();
    const uploading = required(Library.beginUpload(photo, exported, LATER));
    assert.equal(uploading.remote.state, 'uploading');
    assert.equal(uploading.export, null, 'pending export belongs to the operation journal');

    const unknown = required(Library.markOutcomeUnknown(uploading, LATER));
    assert.equal(unknown.remote.state, 'outcome-unknown');
    assert.equal(required(Library.resetUpload(unknown, LATER)).remote.state, 'draft');

    const complete = required(Library.completeUpload(unknown, exported, remote, LATER));
    assert.ok(complete.remote.state === 'uploaded');
    assert.deepEqual(complete.export, exported);
    assert.equal(complete.remote.url, remote.url);

    const unreachable = required(Library.markUnreachable(complete, true, LATER));
    assert.equal(unreachable.remote.state, 'unreachable');
    assert.equal(required(Library.markUnreachable(unreachable, false, LATER)).remote.state, 'uploaded');
});

test('adds bounded references and separates local deletion from remote state', () => {
    const complete = required(Library.completeUpload(draft(), exported, remote, LATER));
    const referenced = required(Library.addReference(complete, {
        kind: 'ascent-draft',
        cid: 22,
        aid: null,
        pid: 33,
        insertedAt: LATER,
    }, LATER));
    assert.equal(referenced.references.length, 1);
    assert.equal(referenced.remote.state, 'uploaded');

    const deleted = required(Library.markDeleted(referenced, LATER));
    assert.equal(deleted.deletedAt, LATER);
    assert.equal(deleted.remote.state, 'uploaded');
    assert.equal(required(Library.restoreDeleted(deleted, LATER)).deletedAt, null);
});

test('recovery mutations invalidate a confirmed stamp while asset cleanup does not', () => {
    const uploaded = Library.completeUpload(draft(), exported, remote, LATER);
    const current = required(Library.cleanPhoto({
        ...required(uploaded),
        backup: {
            state: 'current',
            signature: 'c'.repeat(64),
            backedUpAt: LATER,
            commitUrl: 'https://github.com/example/photos/commit/abc',
        },
    }));
    const reference = {
        kind: 'ascent', cid: 1, aid: 2, pid: 3, insertedAt: LATER,
    };

    for (const changed of [
        Library.addReference(current, reference, LATER),
        Library.markUnreachable(current, true, LATER),
        Library.markDeleted(current, LATER),
        Library.restoreDeleted(Library.markDeleted(current, LATER), LATER),
    ]) {
        assert.deepEqual(required(changed).backup,
            { state: 'pending', signature: null, backedUpAt: null, commitUrl: null });
    }

    assert.equal(current.assets.thumbnailRetained, true);
    const assets = required(Library.updateAssets(current, { thumbnailRetained: false }));
    assert.equal(assets.assets.thumbnailRetained, false);
    assert.deepEqual(assets.backup, current.backup);
    assert.equal(assets.updatedAt, current.updatedAt);
});

test('treats the exact deleted-asset deadline as record-only recovery', () => {
    const deleted = required(Library.markDeleted(draft(), TIME));
    const expiresAt = new Date(Date.parse(TIME) + Library.DELETED_EDITING_RECOVERY_MS).toISOString();

    assert.deepEqual(Library.deletedRecovery(deleted, Date.parse(expiresAt) - 1), {
        deletedAt: TIME,
        expiresAt,
        editingDataRetained: true,
        editingDataRecoverable: true,
    });
    assert.equal(required(Library.deletedRecovery(deleted, Date.parse(expiresAt))).editingDataRecoverable, false);
    assert.equal(required(Library.deletedRecovery(deleted, Date.parse(expiresAt) + 1)).editingDataRecoverable, false);

    const pruned = Library.updateAssets(deleted, {
        originalRetained: false,
        projectRetained: false,
        thumbnailRetained: false,
    });
    assert.deepEqual(Library.deletedRecovery(pruned, Date.parse(expiresAt) - 1), {
        deletedAt: TIME,
        expiresAt,
        editingDataRetained: false,
        editingDataRecoverable: false,
    });
    assert.equal(Library.deletedRecovery(draft(), Date.parse(expiresAt)), null);
    assert.equal(Library.deletedRecovery(deleted, Number.NaN), null);
});

test('search and filters use catalog state without inferring provider contents', () => {
    const complete = required(Library.completeUpload(draft(), exported, remote, LATER));
    const other = Library.createDraft({
        localId: 'photo-2',
        title: 'South face',
        alt: 'South face',
        source: { ...source, fileName: 'south.png' },
        now: TIME,
    });
    assert.deepEqual(Library.search([other, complete], 'north').map(photo => photo.localId), ['photo-1']);
    assert.deepEqual(Library.search([other, complete], '', 'drafts').map(photo => photo.localId), ['photo-2']);
    assert.deepEqual(Library.search([other, complete], '', 'not-inserted')
        .map(photo => photo.localId), ['photo-1']);
});

test('rejects malformed provider URLs and impossible uploaded shapes', () => {
    const complete = Library.completeUpload(draft(), exported, {
        ...remote,
        url: 'http://i.ibb.co/a/topo.jpg',
    }, LATER);
    assert.equal(complete, null);
    assert.equal(Library.cleanPhoto({
        ...draft(),
        remote: { provider: 'imgbb', state: 'uploaded', ...remote },
        export: null,
    }), null);
});

test('age cleanup clamps missing calendar days without including more recent photos', () => {
    for (const [period, now, expected] of [
        ['6m', new Date(2026, 7, 31, 12), new Date(2026, 1, 28, 12)],
        ['6m', new Date(2024, 7, 31, 12), new Date(2024, 1, 29, 12)],
        ['1y', new Date(2024, 1, 29, 12), new Date(2023, 1, 28, 12)],
    ] as const) {
        const cutoff = required(Library.ageCutoff(period, now));
        assert.deepEqual(Library.changedBefore([{ updatedAt: expected.toISOString() }], cutoff), []);
        assert.equal(cutoff.getTime(), expected.getTime());
    }
});

test('age cleanup selects by the last-changed date every card shows', () => {
    const now = new Date(2026, 10, 25, 12);
    assert.equal(Library.ageCutoff('30d', now)?.getTime(), new Date(2026, 9, 26, 12).getTime());
    assert.equal(Library.ageCutoff('90d', now)?.getTime(), new Date(2026, 7, 27, 12).getTime());
    assert.equal(Library.ageCutoff('6m', now)?.getTime(), new Date(2026, 4, 25, 12).getTime(),
        'six months is a calendar step, not 180 days');
    assert.equal(Library.ageCutoff('1y', now)?.getTime(), new Date(2025, 10, 25, 12).getTime());
    for (const unknown of ['', '7d', 'all', null, 30]) assert.equal(Library.ageCutoff(unknown, now), null);
    assert.equal(Library.ageCutoff('30d', Number.NaN), null);

    const cutoff = required(Library.ageCutoff('30d', now));
    const at = (localId: string, updatedAt: string) => ({ localId, updatedAt });
    const photos = [
        at('old', new Date(2026, 8, 1).toISOString()),
        at('edge', cutoff.toISOString()),
        at('recent', new Date(2026, 10, 20).toISOString()),
        at('broken', 'not a date'),
    ];
    assert.deepEqual(Library.changedBefore(photos, cutoff).map(photo => photo.localId), ['old'],
        'strictly older only; an unreadable date is never selected for removal');
});
