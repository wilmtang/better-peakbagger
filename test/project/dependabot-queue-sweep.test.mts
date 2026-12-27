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
const steps = (pulls: QueuedPullRequest[]) => {
    const plan = planSweep(pulls, now);
    return [...plan.retries, ...plan.steps].map(step => `${step.action} ${step.pull.number}`);
};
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
        const running = tested({}, { status, conclusion: '' });
        assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND' }), pull(8, { test: running })]), []);
        assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND', test: running })]), ['update 7'],
            'the run of an update that fell behind cannot lead to a merge');
        assert.deepEqual(steps([pull(7, { mergeStateStatus: 'BEHIND' }),
            pull(8, { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', test: running })]), ['update 7'], 'nor can that of a conflicting one');
    }
});

test('retries every update that lost its runners, even while another is running checks', () => {
    // #109 waited here for #107, whose merge then superseded it.
    const lost = tested({ 'SNOTEL map GPU (firefox)': 'cancelled', 'Chrome extension smoke': 'failure' });
    const running = pull(107, { test: tested({}, { status: 'in_progress', conclusion: '' }) });
    assert.deepEqual(steps([running, pull(109, { test: lost }), pull(108, { mergeStateStatus: 'BEHIND' })]), ['retry 109']);
    assert.deepEqual(steps([pull(107, { test: lost }), pull(109, { test: lost })]), ['retry 107', 'retry 109']);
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
    assert.deepEqual(planSweep([pull(7, { test: tested(lost, { attempt: 8 }) })], now).problems,
        ['#7 bump 7 (failing: SNOTEL map GPU (chrome), Chrome extension smoke)'], 'nothing else would move it, so it is reported at once');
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
    assert.deepEqual(planSweep(pulls, now), { retries: [], steps: [], problems: [] });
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
    jobs: TestRun['jobs'] = [], fail = (_args: string[]) => false, mainRuns: Listed[] = []) => {
    const calls: string[][] = [];
    return {
        calls,
        run: (args: string[]) => {
            calls.push(args);
            if (fail(args)) throw new Error('HTTP 403');
            if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify(pulls);
            if (args[0] === 'run' && args[1] === 'list') return JSON.stringify(args.includes('main') ? mainRuns : runs);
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
    assert.equal(sweep(run, now).done[0]?.action, 'update');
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
    assert.deepEqual(sweep(run, now).done, []);
    assert.deepEqual(calls.filter(isWrite), []);
    const held = stub([pull(7)], [], [runs[0]!]);
    assert.equal(sweep(held.run, now, () => {}).done[0]?.action, 'test');
});

test('reruns the failed jobs of a dispatched run that lost its runners', () => {
    const runs = [listed({ databaseId: 43, conclusion: 'action_required' }), listed({ event: 'workflow_dispatch', conclusion: 'failure' })];
    const { calls, run } = stub([pull(7)], [], runs, [
        { name: 'Node tests and lint', conclusion: 'success' }, { name: 'SNOTEL map GPU (chrome)', conclusion: 'cancelled' }]);
    sweep(run, now);
    assert.deepEqual(calls.filter(isWrite), [['run', 'rerun', '42', '--failed']]);
});

test('performs every retry and then no other step, unless GitHub refuses them all', () => {
    const jobs = [{ name: 'SNOTEL map GPU (chrome)', conclusion: 'cancelled' }];
    const runs = [listed({ conclusion: 'failure' })];
    const pulls = [pull(7), pull(8), pull(9, { mergeStateStatus: 'BEHIND' })];
    const reruns = ['run rerun 42', 'run rerun 42'];
    const accepted = stub(pulls, [], runs, jobs);
    assert.deepEqual(sweep(accepted.run, now).done.map(step => step.pull.number), [7, 8]);
    assert.deepEqual(writes(accepted.calls), reruns);
    const refused = stub(pulls, [], runs, jobs, args => args[1] === 'rerun');
    const { done, problems } = sweep(refused.run, now);
    assert.deepEqual(done.map(step => `${step.action} ${step.pull.number}`), ['update 9']);
    assert.equal(problems.length, 2);
});

const lostOnMain = [
    { name: 'Node tests and lint', conclusion: 'success', steps: [{}] },
    { name: 'SNOTEL map GPU (chrome)', conclusion: 'cancelled', steps: [] },
    { name: 'Chrome extension smoke', conclusion: 'failure', steps: [{}] },
];
const mainRun = (extra: Partial<Listed> = {}) => listed({ databaseId: 90, event: 'push', conclusion: 'failure', ...extra });
const sweepMain = (runs: Listed[], jobs: TestRun['jobs'] = lostOnMain, fail?: (args: string[]) => boolean) => {
    const { calls, run } = stub([], [], undefined, jobs, fail, runs);
    return { ...sweep(run, now), writes: calls.filter(isWrite).map(call => call.join(' ')) };
};

test('retries the newest main run that lost its runners, whichever event started it', () => {
    for (const event of ['push', 'repository_dispatch', 'workflow_dispatch']) {
        const result = sweepMain([mainRun({ databaseId: 80 }), mainRun({ event })]);
        assert.deepEqual(result.writes, ['run rerun 90 --failed']);
        assert.equal(result.retriedMain, true);
    }
});

test('ignores the pull request of a fork whose branch is also called main', () => {
    const fork = mainRun({ databaseId: 91, event: 'pull_request' });
    assert.deepEqual(sweepMain([mainRun(), fork]).writes, ['run rerun 90 --failed']);
});

test('never reruns an older main run, which would cancel the newer one', () => {
    for (const newer of [{ status: 'in_progress', conclusion: '' }, { conclusion: 'success' }]) {
        assert.deepEqual(sweepMain([mainRun(), mainRun({ databaseId: 91, ...newer })]).writes, []);
    }
});

test('leaves real, timed-out and stopped main failures alone', () => {
    assert.deepEqual(sweepMain([mainRun()], [...lostOnMain, { name: 'Scale tests', conclusion: 'failure', steps: [{}] }]).writes, []);
    assert.deepEqual(sweepMain([mainRun()], lostOnMain.map(job => ({ ...job, steps: [{}] }))).writes, [],
        'a job that started and was cancelled at its timeout did not lose its runner');
    assert.deepEqual(sweepMain([mainRun({ conclusion: 'cancelled' })]).writes, []);
});

test('reports a main run that is out of retries or that GitHub refuses to rerun', () => {
    const exhausted = sweepMain([mainRun({ attempt: 8 })]);
    assert.deepEqual(exhausted.problems, ['Test run 90 on main (failing: SNOTEL map GPU (chrome), Chrome extension smoke)']);
    assert.ok(exhausted.writes.every(call => call.startsWith('issue create')));
    const refused = sweepMain([mainRun()], lostOnMain, args => args[1] === 'rerun');
    assert.equal(refused.retriedMain, false);
    assert.match(refused.problems[0]!, /^Test run 90 on main \(GitHub refused the retry/);
});

test('a main retry does not hold up the queue', () => {
    const { calls, run } = stub([pull(7, { mergeStateStatus: 'BEHIND' })], [], [], lostOnMain, undefined, [mainRun()]);
    assert.equal(sweep(run, now, () => {}).done[0]?.action, 'update');
    assert.ok(writes(calls).includes('run rerun 90'));
});

test('an update GitHub refuses is reported and does not hold up the next', () => {
    const behind = (number: number, name: string) => pull(number, { mergeStateStatus: 'BEHIND', headRefName: `dependabot/npm_and_yarn/${name}` });
    const { calls, run } = stub([behind(7, 'refused'), behind(8, 'fine')], [], undefined, undefined,
        args => args.includes('base=dependabot/npm_and_yarn/refused'));
    const { done, problems } = sweep(run, now);
    assert.deepEqual(done.map(step => step.pull.number), [8]);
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
    assert.equal(sweep(lazy, now, () => { pauses++; }).done[0]?.action, 'update');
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
    assert.match(workflow, /TESTED_RUN: \$\{\{ inputs\.tested_run \}\}/);
    assert.match(workflow, /schedule:/);
});
