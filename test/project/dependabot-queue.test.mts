// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeTestedUpdates, waitForRun } from '../../scripts/dependabot-merge.mts';

const main = 'a'.repeat(40), head = 'b'.repeat(40), merged = 'c'.repeat(40);
const repo = { full_name: 'wilmtang/better-peakbagger' };
function scenario() {
    const pull = { number: 87, state: 'open', draft: false, user: { login: 'dependabot[bot]' },
        base: { ref: 'main', sha: main, repo }, head: { ref: 'dependabot/npm_and_yarn/pkg', sha: head, repo },
        mergeable_state: 'clean', commits: 1, changed_files: 1, merged_at: '', merge_commit_sha: '', merged_by: { login: '' } };
    const commit = { sha: head, author: { login: 'dependabot[bot]' }, parents: [{ sha: main }] };
    const comparison = { behind_by: 0, total_commits: 1, commits: [commit], files: [{ filename: 'package-lock.json', status: 'modified' }] };
    const run = { id: 123, html_url: 'https://example.test/run/123', path: '.github/workflows/test.yml', event: 'pull_request', status: 'completed', conclusion: 'success',
        head_sha: head, head_branch: 'dependabot/npm_and_yarn/pkg', head_repository: repo, pull_requests: [{ number: 87, head: { sha: head }, base: { sha: main, ref: 'main' } }] };
    const state = { pull, comparison, unsigned: '', runs: [run],
        main: { sha: main, parents: [{ sha: 'd'.repeat(40) }] }, open: [87], mainCi: false,
        mergeReply: { sha: merged, merged: true }, dispatchError: false, rollup: true,
        jobs: ['Node tests and lint', 'Scale tests', 'Something else'] };
    const writes: string[][] = [];
    const api = (endpoint: string, args: string[] = []) => {
        if (args.includes('--method')) writes.push([endpoint, ...args]);
        if (endpoint === 'commits/main') return state.main;
        if (endpoint.startsWith('commits/') && endpoint.includes('/pulls?')) return [87];
        if (endpoint.startsWith('pulls?state=open&base=main')) return state.open;
        if (endpoint === 'pulls/87') return state.pull;
        if (endpoint === `compare/${main}...${head}?per_page=100`) return state.comparison;
        if (endpoint === 'graphql') {
            if (args.some(arg => arg.includes('statusCheckRollup.state == "SUCCESS"'))) return state.rollup;
            assert.ok(args.some(arg => arg.includes('.wasSignedByGitHub == true') && arg.includes('"web-flow"')));
            return !args.includes(`oid=${state.unsigned}`);
        }
        if (endpoint === `actions/workflows/test.yml/runs?head_sha=${head}&branch=dependabot%2Fnpm_and_yarn%2Fpkg&per_page=100`) return state.runs;
        if (endpoint === 'rules/branches/main') return ['Node tests and lint', 'Scale tests'];
        if (endpoint === 'actions/runs/123/jobs?filter=latest&per_page=100') return state.jobs;
        if (endpoint === `statuses/${head}`) {
            // As GitHub does: every required context unblocks it, but the held run leaves it unstable.
            if (writes.filter(call => call[0] === endpoint).length === 2) state.pull.mergeable_state = 'unstable';
            return null;
        }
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
        draft: s => { s.pull.draft = true; }, unstable: s => { s.pull.mergeable_state = 'unstable'; }, blocked: s => { s.pull.mergeable_state = 'blocked'; },
        retargeted: s => { s.pull.base.ref = 'release'; }, behind: s => { s.comparison.behind_by = 1; },
        secondCommit: s => { s.pull.commits++; }, unsigned: s => { s.unsigned = head; },
        wrongAuthor: s => { s.comparison.commits[0]!.author.login = 'maintainer'; }, wrongCommit: s => { s.comparison.commits[0]!.sha = merged; },
        extraFile: s => { s.pull.changed_files = 2; }, renamed: s => { s.comparison.files[0]!.status = 'renamed'; },
        workflowFile: s => { s.comparison.files[0]!.filename = '.github/workflows/test.yml'; },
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

// The sweep merged main into the branch: update <- refresh, tested by dispatch.
function refreshed() {
    const s = scenario(), update = 'e'.repeat(40), old = 'f'.repeat(40);
    s.state.pull.commits = 2;
    // GitHub does not count a dispatched run towards the ruleset.
    s.state.pull.mergeable_state = 'blocked';
    s.state.comparison.total_commits = 2;
    s.state.comparison.commits = [
        { sha: update, author: { login: 'dependabot[bot]' }, parents: [{ sha: old }] },
        { sha: head, author: { login: 'github-actions[bot]' }, parents: [{ sha: update }, { sha: main }] },
    ];
    s.state.runs = [{ ...s.state.runs[0]!, event: 'workflow_dispatch', pull_requests: [] }];
    return { ...s, update, old };
}

test('merges an update the sweep brought up to date, on its dispatched run', () => {
    const { api, state, writes } = refreshed();
    // GitHub may also hold a pull_request run for approval; it executes nothing.
    state.runs.push({ ...state.runs[0]!, id: 999, event: 'pull_request', conclusion: 'action_required' });
    assert.equal(mergeTestedUpdates(api), 87);
    assert.deepEqual(writes.slice(0, 2), ['Node tests and lint', 'Scale tests'].map(context => [`statuses/${head}`, '--method', 'POST',
        '-f', 'state=success', '-f', `context=${context}`, '-f', 'target_url=https://example.test/run/123',
        '-f', 'description=Passed in the dispatched Test run']));
    assert.deepEqual(writes.slice(2).map(call => call[0]), ['pulls/87/merge', 'dispatches']);
});

test('a refreshed branch may contain nothing but the update and merges of main', async t => {
    const mutations: Record<string, (s: ReturnType<typeof refreshed>) => void> = {
        unsignedMerge: s => { s.state.unsigned = head; }, unsignedUpdate: s => { s.state.unsigned = s.update; },
        mergedByPerson: s => { s.state.comparison.commits[1]!.author.login = 'maintainer'; },
        plainBotCommit: s => { s.state.comparison.commits[1]!.parents.pop(); },
        noUpdate: s => { s.state.comparison.commits[0]!.author.login = 'github-actions[bot]'; },
        twoUpdates: s => { s.state.comparison.commits[1] = { sha: head, author: { login: 'dependabot[bot]' }, parents: [{ sha: s.update }] }; },
        foreignFirstParent: s => { s.state.comparison.commits[1]!.parents[0]!.sha = s.old; },
        otherCheckFailing: s => { s.state.pull.mergeable_state = 'unstable'; s.state.rollup = false; },
        requiredJobMissing: s => { s.state.jobs = ['Node tests and lint']; },
        ordinaryRunBlocked: s => { Object.assign(s.state.runs[0]!, { event: 'pull_request', pull_requests: scenario().state.runs[0]!.pull_requests }); },
        otherBranchRun: s => { s.state.runs[0]!.head_branch = 'main'; },
        failedRun: s => { s.state.runs[0]!.conclusion = 'failure'; },
        extraFile: s => { s.state.comparison.files.push({ filename: 'src/x.ts', status: 'modified' }); },
    };
    for (const [name, mutate] of Object.entries(mutations)) await t.test(name, () => {
        const s = refreshed();
        mutate(s);
        assert.equal(mergeTestedUpdates(s.api), null);
        assert.deepEqual(s.writes, []);
    });
});

test('waits for lazily computed mergeability and for the run that woke it', () => {
    const { api, state } = scenario();
    state.pull.mergeable_state = 'unknown';
    assert.equal(mergeTestedUpdates(api, () => { state.pull.mergeable_state = 'clean'; }), 87);
    const statuses = ['in_progress', 'completed'];
    let pauses = 0;
    waitForRun('5', endpoint => { assert.equal(endpoint, 'actions/runs/5'); return { status: statuses.shift() }; }, () => { pauses++; });
    assert.equal(pauses, 1);
    assert.throws(() => waitForRun('5/../6', () => null), /numeric/);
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
