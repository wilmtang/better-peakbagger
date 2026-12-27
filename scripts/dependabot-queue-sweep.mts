// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeps queued Dependabot pull requests moving. The `main` ruleset requires a
// branch to be current, and nothing else updates one that fell behind: Dependabot
// rebases only on a conflict or a new release, and refuses this account's
// `@dependabot rebase`. So this merges main into the branch itself. GitHub holds
// the pull-request run of a push made with GITHUB_TOKEN for approval, so it also
// dispatches Test there. dependabot-merge.mts verifies the history and result.
//
// It also retries main's own Test run when that lost its runners.
//
// It never merges into main or reads pull-request code, and treats everything
// it reads from GitHub as data.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmBranchPrefix, waitForRun } from './dependabot-merge.mts';

const DAY = 24 * 3_600_000;
const STUCK_AFTER = 3 * DAY;
// GitHub cancels a job it finds no runner for. Each attempt already waits a while.
const MAX_ATTEMPTS = 8;
export const ISSUE_TITLE = 'Dependabot auto-merge needs attention';

// The latest Test run of a head. A pull request's own check list omits dispatched runs.
export type TestRun = {
    databaseId: number; attempt: number; status: string; conclusion: string;
    jobs?: { name: string; conclusion: string; steps?: unknown[] }[];
};
export type QueuedPullRequest = {
    number: number;
    title: string;
    url: string;
    createdAt: string;
    mergeStateStatus: string;
    mergeable: string;
    isCrossRepository: boolean;
    isDraft: boolean;
    headRefName: string;
    headRefOid: string;
    author: { login: string };
    test?: TestRun;
};
type Step = { action: 'test' | 'retry' | 'update'; pull: QueuedPullRequest };
// A sweep performs every retry. The steps are alternatives in order of preference:
// it performs the first that succeeds, and only when it retried nothing.
type Sweep = { retries: Step[]; steps: Step[]; problems: string[] };

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure']);
const failedJobs = (test?: TestRun) => test?.jobs?.filter(job => FAILED.has(job.conclusion)) ?? [];
// These jobs only summarise others, so they fail whenever one they need was cancelled.
const SUMMARY_CHECKS = new Set(['Chrome extension smoke', 'Firefox extension smoke']);
const onlyLostRunners = (test?: TestRun) => {
    const failed = failedJobs(test);
    return failed.some(job => job.conclusion === 'cancelled')
        && failed.every(job => job.conclusion === 'cancelled' || SUMMARY_CHECKS.has(job.name));
};

const failingJobs = (test?: TestRun) => {
    const failed = failedJobs(test).map(job => job.name);
    return failed.length ? `failing: ${failed.slice(0, 8).join(', ')}${failed.length > 8 ? `, and ${failed.length - 8} more` : ''}` : '';
};

// A superseded or stopped main run concludes as cancelled and must stay stopped. A job
// that started and then hit its timeout is a real failure, although GitHub also calls it cancelled.
const mainLostRunners = (test?: TestRun) => test?.conclusion === 'failure' && onlyLostRunners(test)
    && failedJobs(test).every(job => job.conclusion !== 'cancelled' || !job.steps?.length);

// Hand-managed updates, such as the GitHub Actions group, are not queued.
const queuedPulls = (pulls: QueuedPullRequest[]) => pulls
    .filter(pull => pull.author.login === 'app/dependabot' && !pull.isDraft && pull.isCrossRepository === false
        && pull.headRefName.startsWith(npmBranchPrefix))
    .sort((a, b) => a.number - b.number);

export function planSweep(pulls: QueuedPullRequest[], now: number): Sweep {
    const queued = queuedPulls(pulls);
    const current = queued.filter(pull => pull.mergeStateStatus !== 'BEHIND' && pull.mergeable === 'MERGEABLE');
    // A retry repeats only the lost jobs, so it never waits for another update. A tested
    // update that waited could be overtaken by a merge and need a full run again.
    const lost = current.filter(pull => onlyLostRunners(pull.test));
    const exhausted = lost.filter(pull => pull.test!.attempt >= MAX_ATTEMPTS);
    const retries = lost.filter(pull => !exhausted.includes(pull)).map(pull => ({ action: 'retry' as const, pull }));
    // Each merge makes the others stale again, so one full test run at a time is enough.
    // The run of an update that already fell behind or conflicts cannot lead to a merge.
    const busy = queued.some(pull => pull.mergeStateStatus !== 'BEHIND' && pull.mergeable !== 'CONFLICTING'
        && pull.test && pull.test.status !== 'completed');
    const untested = current.find(pull => !pull.test);
    const steps: Step[] = busy ? [] : untested ? [{ action: 'test', pull: untested }]
        : queued.filter(pull => pull.mergeStateStatus === 'BEHIND').map(pull => ({ action: 'update' as const, pull }));

    const problems = queued
        .filter(pull => exhausted.includes(pull) || now - Date.parse(pull.createdAt) >= STUCK_AFTER)
        .map(pull => {
            const reason = failingJobs(pull.test) || (pull.mergeable === 'CONFLICTING' ? 'merge conflict'
                : `merge state ${pull.mergeStateStatus}`);
            return `#${pull.number} ${pull.title} (${reason})`;
        });
    return { retries, steps, problems };
}

export function issueBody(problems: string[]): string {
    return `The scheduled Dependabot queue sweep found:\n\n${problems.map(problem => `- ${problem}`).join('\n')}\n\nThis issue is updated by \`.github/workflows/dependabot-queue-sweep.yml\` and closes itself once the list is empty.\n`;
}

type Gh = (args: string[]) => string;
const gh: Gh = args => execFileSync('gh', args, { encoding: 'utf8' });

const sleep = (milliseconds: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds); };

function latestTest(run: Gh, branch: string, head?: string): TestRun | undefined {
    const events = head ? ['pull_request', 'workflow_dispatch'] : ['push', 'repository_dispatch', 'workflow_dispatch'];
    const runs = JSON.parse(run(['run', 'list', '--workflow', 'test.yml', '--branch', branch, ...(head ? ['--commit', head] : []),
        '--limit', '20', '--json', 'databaseId,attempt,status,conclusion,event'])) as (TestRun & { event: string })[];
    // A run held for approval executed nothing, so it is not a result.
    const latest = runs.filter(item => events.includes(item.event) && item.conclusion !== 'action_required')
        .sort((a, b) => b.databaseId - a.databaseId)[0];
    if (!latest || !FAILED.has(latest.conclusion)) return latest;
    return { ...latest, ...JSON.parse(run(['run', 'view', String(latest.databaseId), '--json', 'jobs'])) as Pick<TestRun, 'jobs'> };
}

// Only main's newest run is eligible: its runs share a concurrency group, so rerunning
// an older one would cancel the newer. A push in the second between the list and the
// rerun can still lose its run. Returns whether it retried, and any problem.
function retryMain(run: Gh): { retried: boolean; problem?: string } {
    const test = latestTest(run, 'main');
    if (!test || !mainLostRunners(test)) return { retried: false };
    if (test.attempt >= MAX_ATTEMPTS) return { retried: false, problem: `Test run ${test.databaseId} on main (${failingJobs(test)})` };
    try {
        run(['run', 'rerun', String(test.databaseId), '--failed']);
        return { retried: true };
    } catch (error) {
        console.error(error);
        return { retried: false, problem: `Test run ${test.databaseId} on main (GitHub refused the retry; see the sweep log)` };
    }
}

function perform(run: Gh, { action, pull }: Step, pause: typeof sleep) {
    if (action === 'retry') {
        run(['run', 'rerun', String(pull.test!.databaseId), '--failed']);
        return;
    }
    let head = pull.headRefOid;
    if (action === 'update') {
        // The marker lets Dependabot still replace the branch when it conflicts or is superseded.
        head = run(['api', 'repos/{owner}/{repo}/merges', '--method', 'POST', '-f', `base=${pull.headRefName}`, '-f', 'head=main',
            '-f', `commit_message=Merge main into ${pull.headRefName}\n\n[dependabot skip]`, '--jq', '.sha']).trim();
    }
    run(['workflow', 'run', 'test.yml', '--ref', pull.headRefName]);
    // Let the run appear, so that the next sweep sees it and does not start another.
    for (let reads = 0; reads < 10 && !latestTest(run, pull.headRefName, head); reads++) pause(3_000);
}

export function sweep(run: Gh = gh, now = Date.now(), pause = sleep): { done: Step[]; retriedMain: boolean; problems: string[] } {
    const main = retryMain(run);
    const list = () => JSON.parse(run(['pr', 'list', '--author', 'app/dependabot', '--state', 'open', '--base', 'main', '--limit', '50', '--json',
        'number,title,url,createdAt,mergeStateStatus,mergeable,isCrossRepository,isDraft,headRefName,headRefOid,author'])) as QueuedPullRequest[];
    let pulls = list();
    // GitHub recomputes mergeability lazily after main moves, and reports UNKNOWN meanwhile.
    for (let reads = 1; reads < 8 && queuedPulls(pulls).some(pull => pull.mergeStateStatus === 'UNKNOWN' || pull.mergeable === 'UNKNOWN'); reads++) {
        pause(5_000);
        pulls = list();
    }
    for (const pull of queuedPulls(pulls)) pull.test = latestTest(run, pull.headRefName, pull.headRefOid);
    const plan = planSweep(pulls, now);
    if (main.problem) plan.problems.push(main.problem);
    const done: Step[] = [];
    // One update GitHub refuses must not hold up the others or the report.
    const attempt = (step: Step) => {
        try {
            perform(run, step, pause);
            done.push(step);
        } catch (error) {
            console.error(error);
            plan.problems.push(`#${step.pull.number} ${step.pull.title} (GitHub refused the ${step.action} step; see the sweep log)`);
        }
    };
    plan.retries.forEach(attempt);
    for (const step of plan.steps) {
        if (done.length) break;
        attempt(step);
    }

    // The search filter takes the bot's account name, though `author.login` reads app/github-actions.
    const issues = JSON.parse(run(['issue', 'list', '--state', 'open', '--limit', '100', '--author', 'github-actions[bot]',
        '--json', 'number,title'])) as { number: number; title: string }[];
    const [issue, ...duplicates] = issues.filter(candidate => candidate.title === ISSUE_TITLE)
        .sort((a, b) => a.number - b.number);
    for (const duplicate of duplicates) {
        run(['issue', 'close', String(duplicate.number), '--comment', `Duplicate of #${issue.number}.`]);
    }
    if (plan.problems.length) {
        const body = issueBody(plan.problems);
        if (issue) run(['issue', 'edit', String(issue.number), '--body', body]);
        else run(['issue', 'create', '--title', ISSUE_TITLE, '--body', body]);
    } else if (issue) {
        run(['issue', 'close', String(issue.number), '--comment', 'The Dependabot queue is healthy again.']);
    }
    return { done, retriedMain: main.retried, problems: plan.problems };
}

const isCli = process.argv[1]
    && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCli) {
    if (process.env.TESTED_RUN) waitForRun(process.env.TESTED_RUN);
    const { done, retriedMain, problems } = sweep();
    if (retriedMain) console.log('Retried the jobs of the latest main Test run that lost their runners.');
    console.log(done.length ? `Queue steps: ${done.map(step => `${step.action} #${step.pull.number}`).join(', ')}.` : 'No queue step needed.');
    console.log(problems.length ? `Reported problems:\n${problems.join('\n')}` : 'No problems to report.');
}
