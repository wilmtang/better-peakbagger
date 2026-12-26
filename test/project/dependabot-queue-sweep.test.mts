// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
// @ts-expect-error js-yaml ships no declarations; parsed workflows are typed below.
import yaml from 'js-yaml';
import {
    ISSUE_TITLE,
    planSweep,
    sweep,
    type QueuedPullRequest,
    type TestRun,
} from '../../scripts/dependabot-queue-sweep.mts';

const now = Date.parse('2026-11-10T00:00:00Z');
const steps = (pulls: QueuedPullRequest[]) => planSweep(pulls, now).steps.map(step => `${step.action} ${step.pull.number}`);
const tested = (jobs: Record<string, string> = {}, extra: Partial<TestRun> = {}): TestRun => ({
    databaseId: 42, attempt: 1, status: 'completed', conclusion: Object.keys(jobs).length ? 'failure' : 'success',
    jobs: Object.entries(jobs).map(([name, conclusion]) => ({ name, conclusion })), ...extra,
});
const pull = (number: number, extra: Partial<QueuedPullRequest> = {}): QueuedPullRequest => ({
    number,
    title: `bump ${number}`,
    url: `https://example.test/${number}`,
    createdAt: '2026-11-09T12:00:00Z',
    mergeStateStatus: 'BLOCKED',
    mergeable: 'MERGEABLE',
    headRefName: 'dependabot/npm_and_yarn/pkg', headRefOid: 'a'.repeat(40), isDraft: false, isCrossRepository: false,
    author: { login: 'app/dependabot' },
    test: tested(),
    ...extra,
});

test('updates the oldest behind update only', () => {
    assert.deepEqual(steps([pull(9, { mergeStateStatus: 'BEHIND' }), pull(7, { mergeStateStatus: 'BEHIND' })]), ['update 7', 'update 9'],
        'the second is only a fallback for when GitHub refuses the first');
});

test('waits while any queued update is still running checks', () => {
    for (const status of ['in_progress', 'queued', 'waiting']) {
        assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND' }), pull(8, { test: tested({}, { status, conclusion: '' }) })]), []);
    }
});

test('starts Test on a current update whose dispatch was lost, before touching another', () => {
    const untested = pull(8, { test: undefined });
    assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND' }), untested]), ['test 8']);
    assert.deepEqual(steps([{ ...untested, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }]), []);
});

test('retries only failures caused by jobs that never got a runner', () => {
    const lost = { 'SNOTEL map GPU (chrome)': 'cancelled', 'Chrome extension smoke': 'failure' };
    assert.deepEqual(steps([pull(7, { test: tested(lost) }), pull(8, { mergeStateStatus: 'BEHIND' })]), ['retry 7', 'update 8']);
    assert.deepEqual(steps([pull(7, { test: tested(lost, { attempt: 8 }) }), pull(8, { mergeStateStatus: 'BEHIND' })]), ['update 8'],
        'an exhausted retry must not hold up the next update');
    assert.deepEqual(steps([pull(7, { test: tested({ ...lost, 'Browser DOM tier (firefox)': 'failure' }) })]), []);
    assert.deepEqual(steps([pull(7, { test: tested({ 'Chrome extension smoke': 'failure' }) })]), []);
    assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND', test: tested(lost) })]), ['update 7']);
});

test('leaves hand-managed updates and other authors alone', () => {
    const pulls = [
        pull(7, { mergeStateStatus: 'BEHIND', headRefName: 'dependabot/github_actions/actions', createdAt: '2026-10-01T00:00:00Z' }),
        pull(5, { mergeStateStatus: 'BEHIND', isCrossRepository: true }),
        pull(6, { mergeStateStatus: 'BEHIND', isDraft: true }),
        pull(8, { mergeStateStatus: 'BEHIND', author: { login: 'someone' }, createdAt: '2026-10-01T00:00:00Z' }),
    ];
    assert.deepEqual(planSweep(pulls, now), { steps: [], problems: [] });
});

test('does not touch a current update whose checks really failed, and reports it once stuck', () => {
    const failed = pull(7, {
        createdAt: '2026-11-01T00:00:00Z',
        test: tested({ 'Scale tests': 'failure' }),
    });
    const { steps: planned, problems } = planSweep([failed], now);
    assert.deepEqual(planned, []);
    assert.deepEqual(problems, ['#7 bump 7 (failing: Scale tests)']);
    assert.deepEqual(planSweep([pull(7, { test: failed.test })], now).problems, []);
});

test('reports conflicts and an unmoving merge state after three days', () => {
    const old = '2026-11-06T00:00:00Z';
    assert.match(planSweep([pull(7, { createdAt: old, mergeable: 'CONFLICTING' })], now).problems[0], /merge conflict/);
    assert.match(planSweep([pull(7, { createdAt: old, mergeStateStatus: 'BEHIND' })], now).problems[0], /merge state BEHIND/);
});

type Listed = Pick<TestRun, 'databaseId' | 'attempt' | 'status' | 'conclusion'> & { event: string };
const listed = (extra: Partial<Listed> = {}): Listed => ({
    databaseId: 42, attempt: 1, status: 'completed', conclusion: 'success', event: 'pull_request', ...extra });
const stub = (pulls: QueuedPullRequest[], issues: { number: number; title: string }[], runs = [listed()],
    jobs: TestRun['jobs'] = [], fail = (_args: string[]) => false) => {
    const calls: string[][] = [];
    return {
        calls,
        run: (args: string[]) => {
            calls.push(args);
            if (fail(args)) throw new Error('HTTP 403');
            if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify(pulls);
            if (args[0] === 'run' && args[1] === 'list') return JSON.stringify(runs);
            if (args[0] === 'run' && args[1] === 'view') return JSON.stringify({ jobs });
            if (args[0] === 'api') return `${'b'.repeat(40)}\n`;
            if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(issues);
            return '';
        },
    };
};
const isWrite = (call: string[]) => !['list', 'view'].includes(call[1]!);
const writes = (calls: string[][]) => calls.filter(isWrite).map(call => call.slice(0, 3).join(' '));

test('keeps one tracking issue: create, update, then close', () => {
    const stuck = pull(7, { createdAt: '2026-09-01T00:00:00Z' });
    const open = [{ number: 5, title: ISSUE_TITLE }];
    let { calls, run } = stub([stuck], []);
    sweep(run, now);
    assert.deepEqual(writes(calls), ['issue create --title']);
    ({ calls, run } = stub([stuck], open));
    sweep(run, now);
    assert.deepEqual(writes(calls), ['issue edit 5']);
    ({ calls, run } = stub([], open));
    sweep(run, now);
    assert.deepEqual(writes(calls), ['issue close 5']);
    ({ calls, run } = stub([], [{ number: 6, title: 'unrelated' }]));
    sweep(run, now);
    assert.deepEqual(writes(calls), []);
});

test('finds its own issue by the author filter GitHub accepts, and closes duplicates', () => {
    const open = [{ number: 66, title: ISSUE_TITLE }, { number: 65, title: ISSUE_TITLE }];
    const { calls, run } = stub([], open);
    sweep(run, now);
    const list = calls.find(call => call[0] === 'issue' && call[1] === 'list');
    assert.ok(list);
    assert.equal(list[list.indexOf('--author') + 1], 'github-actions[bot]');
    assert.deepEqual(writes(calls), ['issue close 66', 'issue close 65']);
});

const branch = 'dependabot/npm_and_yarn/pkg';

test('merges main into the chosen branch, then starts Test there', () => {
    const { calls, run } = stub([pull(7, { mergeStateStatus: 'BEHIND' })], []);
    assert.equal(sweep(run, now).done?.action, 'update');
    assert.deepEqual(calls.filter(isWrite), [
        ['api', 'repos/{owner}/{repo}/merges', '--method', 'POST', '-f', `base=${branch}`, '-f', 'head=main',
            '-f', `commit_message=Merge main into ${branch}\n\n[dependabot skip]`, '--jq', '.sha'],
        ['workflow', 'run', 'test.yml', '--ref', branch],
    ]);
});

test('a finished dispatched run counts as tested although the pull request does not list it', () => {
    // GitHub also holds a newer pull_request run of the same head for approval.
    const runs = [listed({ databaseId: 43, conclusion: 'action_required' }), listed({ event: 'workflow_dispatch' })];
    const { calls, run } = stub([pull(7)], [], runs);
    assert.equal(sweep(run, now).done, null);
    assert.deepEqual(calls.filter(isWrite), []);
    const held = stub([pull(7)], [], [runs[0]!]);
    assert.equal(sweep(held.run, now, () => {}).done?.action, 'test');
});

test('reruns the failed jobs of a dispatched run that lost its runners', () => {
    const runs = [listed({ databaseId: 43, conclusion: 'action_required' }), listed({ event: 'workflow_dispatch', conclusion: 'failure' })];
    const { calls, run } = stub([pull(7)], [], runs, [
        { name: 'Node tests and lint', conclusion: 'success' }, { name: 'SNOTEL map GPU (chrome)', conclusion: 'cancelled' }]);
    sweep(run, now);
    assert.deepEqual(calls.filter(isWrite), [['run', 'rerun', '42', '--failed']]);
});

test('an update GitHub refuses is reported and does not hold up the next', () => {
    const behind = (number: number, name: string) => pull(number, { mergeStateStatus: 'BEHIND', headRefName: `dependabot/npm_and_yarn/${name}` });
    const { calls, run } = stub([behind(7, 'refused'), behind(8, 'fine')], [], undefined, undefined,
        args => args.includes('base=dependabot/npm_and_yarn/refused'));
    const { done, problems } = sweep(run, now);
    assert.equal(done?.pull.number, 8);
    assert.match(problems[0]!, /^#7 .*refused the update step/);
    assert.ok(calls.some(call => call[0] === 'issue' && call[1] === 'create'));
});

test('waits for GitHub to recompute mergeability after main moves', () => {
    const { calls, run } = stub([], []);
    let reads = 0, pauses = 0;
    const lazy = (args: string[]) => {
        const reply = run(args);
        return args[0] === 'pr' ? JSON.stringify([pull(7, { mergeStateStatus: ++reads < 3 ? 'UNKNOWN' : 'BEHIND' })]) : reply;
    };
    assert.equal(sweep(lazy, now, () => { pauses++; }).done?.action, 'update');
    assert.equal(pauses, 2);
    assert.equal(calls.filter(call => call[0] === 'pr').length, 3);
});

test('the sweep runs trusted code and wakes after each automatic merge', async () => {
    const workflow = await readFile(new URL('../../.github/workflows/dependabot-queue-sweep.yml', import.meta.url), 'utf8');
    assert.doesNotMatch(workflow, /pull_request|workflow_run/);
    const parsed = yaml.load(workflow) as {
        on: { repository_dispatch: object };
        permissions: Record<string, string>;
        jobs: { sweep: { permissions: Record<string, string> } };
    };
    assert.deepEqual(parsed.permissions, { contents: 'read' });
    assert.deepEqual(parsed.jobs.sweep.permissions, {
        actions: 'write', contents: 'write', issues: 'write', 'pull-requests': 'read',
    });
    assert.deepEqual(parsed.on.repository_dispatch, { types: ['dependabot-merged'] });
    assert.doesNotMatch(workflow, /npm (?:ci|install)|secrets\.(?!GITHUB_TOKEN)/);
    assert.match(workflow, /persist-credentials: false/);
    assert.match(workflow, /run: node scripts\/dependabot-queue-sweep\.mts/);
    assert.match(workflow, /schedule:/);
});
