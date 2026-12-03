// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeTestedUpdates } from '../../scripts/dependabot-merge.mts';

const main = 'a'.repeat(40), head = 'b'.repeat(40), merged = 'c'.repeat(40);
const repo = { full_name: 'wilmtang/better-peakbagger' };
function scenario() {
    const pull = { number: 87, state: 'open', draft: false, user: { login: 'dependabot[bot]' },
        base: { ref: 'main', sha: main, repo }, head: { ref: 'dependabot/npm_and_yarn/pkg', sha: head, repo },
        mergeable_state: 'clean', commits: 1, changed_files: 1, merged_at: '', merge_commit_sha: '', merged_by: { login: '' } };
    const commit = { sha: head, author: { login: 'dependabot[bot]' }, parents: [{ sha: main }], files: [{ filename: 'package-lock.json', status: 'modified' }] };
    const run = { id: 123, path: '.github/workflows/test.yml', event: 'pull_request', status: 'completed', conclusion: 'success',
        head_sha: head, head_repository: repo, pull_requests: [{ number: 87, head: { sha: head }, base: { sha: main, ref: 'main' } }] };
    const state = { pull, commit, signedByGitHub: true, runs: [run],
        main: { sha: main, parents: [{ sha: 'd'.repeat(40) }] }, open: [87], mainCi: false,
        mergeReply: { sha: merged, merged: true }, dispatchError: false };
    const writes: string[][] = [];
    const api = (endpoint: string, args: string[] = []) => {
        if (args.includes('--method')) writes.push([endpoint, ...args]);
        if (endpoint === 'commits/main') return state.main;
        if (endpoint.startsWith('commits/') && endpoint.includes('/pulls?')) return [87];
        if (endpoint.startsWith('pulls?state=open&base=main')) return state.open;
        if (endpoint === 'pulls/87') return state.pull;
        if (endpoint === `commits/${head}?per_page=3`) return state.commit;
        if (endpoint === 'graphql') {
            assert.ok(args.includes(`oid=${head}`) && args.some(arg => arg.includes('.wasSignedByGitHub == true') && arg.includes('"web-flow"')));
            return state.signedByGitHub;
        }
        if (endpoint === `actions/workflows/test.yml/runs?event=pull_request&head_sha=${head}&branch=dependabot%2Fnpm_and_yarn%2Fpkg&per_page=100`) return state.runs;
        if (endpoint === 'pulls/87/merge') {
            if (state.mergeReply.merged) state.pull = { ...state.pull, state: 'closed', merged_at: 'today', merge_commit_sha: merged };
            return state.mergeReply;
        }
        if (endpoint === `actions/workflows/test.yml/runs?branch=main&head_sha=${merged}&per_page=100`) return state.mainCi;
        if (endpoint === 'dispatches') {
            if (state.dispatchError) throw new Error('dispatch failed');
            return null;
        }
        throw new Error(`unexpected call to ${endpoint}`);
    };
    return { state, api, writes };
}

test('merges a verified current lockfile-only update at its tested SHA and dispatches main CI', () => {
    const { api, writes } = scenario();
    assert.equal(mergeTestedUpdates(api), 87);
    assert.deepEqual(writes, [
        ['pulls/87/merge', '--method', 'PUT', '-f', 'merge_method=merge', '-f', `sha=${head}`, '-f',
            'commit_title=Merge dependabot/npm_and_yarn/pkg into main (#87)'],
        ['dispatches', '--method', 'POST', '-f', 'event_type=dependabot-merged'],
    ]);
});

test('ineligible updates never reach either write endpoint', async t => {
    const mutations: Record<string, (s: ReturnType<typeof scenario>['state']) => void> = {
        fork: s => { s.pull.head.repo = { full_name: 'other/fork' }; },
        otherAuthor: s => { s.pull.user.login = 'maintainer'; }, actions: s => { s.pull.head.ref = 'dependabot/github_actions/group'; },
        draft: s => { s.pull.draft = true; }, blocked: s => { s.pull.mergeable_state = 'blocked'; },
        retargeted: s => { s.pull.base.ref = 'release'; }, behind: s => { s.commit.parents[0]!.sha = merged; },
        secondCommit: s => { s.pull.commits++; }, unsigned: s => { s.signedByGitHub = false; },
        wrongAuthor: s => { s.commit.author.login = 'maintainer'; }, wrongCommit: s => { s.commit.sha = merged; },
        extraFile: s => { s.pull.changed_files = 2; }, renamed: s => { s.commit.files[0]!.status = 'renamed'; },
        workflowFile: s => { s.commit.files[0]!.filename = '.github/workflows/test.yml'; },
        noRun: s => { s.runs = []; }, wrongWorkflow: s => { s.runs[0]!.path = '.github/workflows/other.yml'; },
        wrongEvent: s => { s.runs[0]!.event = 'push'; }, staleResult: s => { s.runs[0]!.head_sha = merged; },
        wrongBase: s => { s.runs[0]!.pull_requests[0]!.base.sha = merged; },
        wrongPr: s => { s.runs[0]!.pull_requests[0]!.number++; }, foreignRun: s => { s.runs[0]!.head_repository = { full_name: 'other/repo' }; },
        failed: s => { s.runs[0]!.conclusion = 'failure'; }, pendingRerun: s => { s.runs[0]!.status = 'in_progress'; },
    };
    for (const [name, mutate] of Object.entries(mutations)) await t.test(name, () => {
        const { api, state, writes } = scenario();
        mutate(state);
        assert.equal(mergeTestedUpdates(api), null);
        assert.deepEqual(writes, []);
    });
});

test('uses the newest run for this PR even when another PR tests the same git object', () => {
    const { api, state } = scenario();
    const passed = state.runs[0]!;
    state.runs.unshift({ ...passed, id: 125, conclusion: 'failure', pull_requests: [] });
    assert.equal(mergeTestedUpdates(api), 87);
    state.pull = { ...state.pull, state: 'open', merged_at: '', merge_commit_sha: '' };
    state.runs.push({ ...passed, id: 124, conclusion: 'failure' });
    assert.equal(mergeTestedUpdates(api), null);
});

test('a retarget or draft change during verification prevents the merge', () => {
    for (const change of ['retarget', 'draft']) {
        const { api, state, writes } = scenario();
        let reads = 0;
        const result = mergeTestedUpdates((endpoint, args) => {
            if (endpoint === 'pulls/87' && ++reads === 2) {
                if (change === 'retarget') state.pull.base = { ...state.pull.base, ref: 'other' };
                else state.pull.draft = true;
            }
            return api(endpoint, args);
        });
        assert.equal(result, null);
        assert.deepEqual(writes, []);
    }
});

test('a concurrent head change leaves the new revision to its own tests', () => {
    const { api, state, writes } = scenario();
    const result = mergeTestedUpdates((endpoint, args) => {
        if (endpoint === 'pulls/87/merge') {
            assert.ok(args?.includes(`sha=${head}`));
            state.pull = { ...state.pull, head: { ...state.pull.head, sha: merged } };
            throw new Error('409 head changed');
        }
        return api(endpoint, args);
    });
    assert.equal(result, null);
    assert.deepEqual(writes, []);
});

test('requires GitHub merge confirmation and reports API failures', () => {
    const { api, state, writes } = scenario();
    state.mergeReply.merged = false;
    assert.throws(() => mergeTestedUpdates(api), /did not confirm/);
    assert.equal(writes.length, 1);
    assert.throws(() => mergeTestedUpdates((endpoint, args) => {
        if (endpoint === 'pulls/87/merge') throw new Error('403 denied');
        return api(endpoint, args);
    }), /403 denied/);
});

test('a later sweep recovers a lost main dispatch without replaying a merged PR', () => {
    const { api, state, writes } = scenario();
    state.dispatchError = true;
    assert.throws(() => mergeTestedUpdates(api), /dispatch failed/);
    state.main = { sha: merged, parents: [{ sha: main }, { sha: head }] };
    state.pull = { ...state.pull, state: 'closed', merged_at: 'today', merge_commit_sha: merged, merged_by: { login: 'github-actions[bot]' } };
    state.open = [];
    state.dispatchError = false;
    writes.length = 0;
    mergeTestedUpdates(api);
    assert.deepEqual(writes.map(args => args[0]), ['dispatches']);
    state.mainCi = true;
    writes.length = 0;
    mergeTestedUpdates(api);
    assert.deepEqual(writes, []);
});
