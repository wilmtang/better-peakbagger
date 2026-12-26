// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Run only from trusted main. All PR data comes from GitHub's API; nothing
// from the proposed revision or its CI artifacts is downloaded or executed.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = 'wilmtang/better-peakbagger';
const sha = /^[a-f0-9]{40}$/;
const npmFiles = new Set(['package.json', 'package-lock.json']);
export const npmBranchPrefix = 'dependabot/npm_and_yarn/';

type Api = (endpoint: string, args?: string[]) => unknown;
const github: Api = (endpoint, args = []) => {
    const output = execFileSync('gh', ['api', endpoint === 'graphql' ? endpoint : `repos/${repository}/${endpoint}`, ...args], {
        encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
    });
    if (args.includes('--paginate')) return output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    return output.trim() ? JSON.parse(output) : null;
};

type Ref = { ref: string; sha: string; repo: { full_name: string } | null };
type Pull = {
    number: number; state: string; draft: boolean; user: { login: string }; head: Ref; base: Ref;
    changed_files: number; commits: number; mergeable_state: string;
    merged_at: string | null; merge_commit_sha: string | null; merged_by: { login: string } | null;
};
type Commit = { sha: string; author: { login: string } | null; parents: { sha: string }[] };
type Comparison = {
    behind_by: number; total_commits: number; commits: Commit[];
    files: { filename: string; status: string }[];
};
type WorkflowRun = {
    id: number; html_url: string; path: string; event: string; status: string; conclusion: string | null;
    head_sha: string; head_branch: string; head_repository: { full_name: string } | null;
    pull_requests: { number: number; head: { sha: string }; base: { sha: string; ref: string } }[];
};

const pullFields = '{number,state,draft,user:{login:.user.login},head:{ref:.head.ref,sha:.head.sha,repo:{full_name:.head.repo.full_name}},base:{ref:.base.ref,sha:.base.sha,repo:{full_name:.base.repo.full_name}},changed_files,commits,mergeable_state,merged_at,merge_commit_sha,merged_by}';
const getPull = (api: Api, number: number) => api(`pulls/${number}`, ['--jq', pullFields]) as Pull;
const sleep = (milliseconds: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds); };
// GitHub computes mergeability lazily: the first read after a push says "unknown".
function getSettledPull(api: Api, number: number, pause: typeof sleep, unsettled = ['unknown']): Pull {
    let pull = getPull(api, number);
    for (let reads = 1; reads < 10 && pull.state === 'open' && unsettled.includes(pull.mergeable_state); reads++) {
        pause(3_000);
        pull = getPull(api, number);
    }
    return pull;
}
const isNpmPull = (pull: Pull) => pull.user.login === 'dependabot[bot]' && pull.base.ref === 'main'
    && pull.base.repo?.full_name === repository && pull.head.repo?.full_name === repository
    && pull.head.ref.startsWith(npmBranchPrefix) && sha.test(pull.head.sha);

const isCandidate = (pull: Pull, main: string, states = ['clean']) => isNpmPull(pull) && pull.state === 'open'
    && !pull.draft && states.includes(pull.mergeable_state) && pull.base.sha === main
    && [1, 2].includes(pull.changed_files);

// Everything the branch adds to main must be one Dependabot commit plus any
// merges of main that the queue sweep made to bring it up to date.
function isDependabotBranch({ commits }: Comparison, head: string): boolean {
    const added = new Set(commits.map(commit => commit.sha));
    const updates = commits.filter(commit => commit.author?.login === 'dependabot[bot]');
    return added.has(head) && updates.length === 1 && commits.every(({ author, parents }) =>
        author?.login === 'dependabot[bot]'
            ? parents.length === 1 && !added.has(parents[0]!.sha)
            : author?.login === 'github-actions[bot]' && parents.length === 2
                && added.has(parents[0]!.sha) && !added.has(parents[1]!.sha));
}

// The pull-request run GitHub holds for approval never executes, yet keeps a
// dispatch-tested pull request "unstable" for good. The commit's combined result
// leaves that run out, so it still catches any other failing or pending check.
const everyCheckPassed = (api: Api, head: string) => api('graphql', ['-f', 'query=query($oid: GitObjectID!) {repository(owner:"wilmtang",name:"better-peakbagger"){object(oid:$oid){... on Commit { statusCheckRollup { state } }}}}',
    '-f', `oid=${head}`, '--jq', '.data.repository.object.statusCheckRollup.state == "SUCCESS"']) === true;

/** The successful Test run that verified this exact update against main, if any. */
function passedRun(api: Api, pull: Pull, main: string): WorkflowRun | null {
    if (!isCandidate(pull, main, ['clean', 'blocked', 'unstable'])) return null;
    // Pin file and ancestry reads to immutable objects. Git author fields
    // alone cannot identify who signed a commit.
    const comparison = api(`compare/${main}...${pull.head.sha}?per_page=100`, ['--jq',
        '{behind_by,total_commits,commits:[.commits[]|{sha,author:{login:.author.login},parents:[.parents[]|{sha}]}],files:[.files[]|{filename,status}]}']) as Comparison;
    if (comparison.behind_by !== 0 || comparison.total_commits !== comparison.commits.length
        || comparison.commits.length !== pull.commits || !isDependabotBranch(comparison, pull.head.sha)
        || comparison.files.length !== pull.changed_files
        || !comparison.files.every(file => file.status === 'modified' && npmFiles.has(file.filename))) return null;
    for (const { sha: oid } of comparison.commits) {
        const signed = api('graphql', ['-f', 'query=query($oid: GitObjectID!) {repository(owner:"wilmtang",name:"better-peakbagger"){object(oid:$oid){... on Commit { signature { isValid wasSignedByGitHub signer { login } } }}}}',
            '-f', `oid=${oid}`, '--jq', '.data.repository.object.signature | .isValid == true and .wasSignedByGitHub == true and .signer.login == "web-flow"']);
        if (signed !== true) return null;
    }

    // Another PR can test the same git object. Select the latest run for this
    // PR before checking its result, including any active or failed rerun. The
    // sweep starts Test on the branch itself, whose head already contains main.
    // A run GitHub held for approval executed nothing, so it is not a result.
    const runs = api(`actions/workflows/test.yml/runs?head_sha=${pull.head.sha}&branch=${encodeURIComponent(pull.head.ref)}&per_page=100`,
        ['--paginate', '--jq', '.workflow_runs[] | {id,html_url,path,event,status,conclusion,head_sha,head_branch,head_repository:{full_name:.head_repository.full_name},pull_requests} | tojson']) as WorkflowRun[];
    const run = runs.filter(item => item.path === '.github/workflows/test.yml' && item.conclusion !== 'action_required'
        && item.head_sha === pull.head.sha && item.head_repository?.full_name === repository
        && (item.event === 'workflow_dispatch' ? item.head_branch === pull.head.ref
            : item.event === 'pull_request' && item.pull_requests.some(pr => pr.number === pull.number
                && pr.head.sha === pull.head.sha && pr.base.ref === 'main' && pr.base.sha === main)))
        .sort((a, b) => b.id - a.id)[0];
    return run?.status === 'completed' && run.conclusion === 'success' ? run : null;
}

// GitHub ignores the checks of a dispatched run when it evaluates the ruleset,
// and recommends reporting the result as commit statuses instead. Each required
// check is reported only from the same-named job of the run verified above.
function reportRequiredChecks(api: Api, pull: Pull, run: WorkflowRun): boolean {
    const required = api('rules/branches/main', ['--jq',
        '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context]']) as string[];
    const passed = api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`, ['--jq',
        '[.jobs[] | select(.conclusion == "success") | .name]']) as string[];
    if (!required.length || !required.every(context => passed.includes(context))) return false;
    for (const context of required) {
        api(`statuses/${pull.head.sha}`, ['--method', 'POST', '-f', 'state=success', '-f', `context=${context}`,
            '-f', `target_url=${run.html_url}`, '-f', 'description=Passed in the dispatched Test run']);
    }
    return true;
}

function verifyMain(api: Api, tip: string) {
    const existing = api(`actions/workflows/test.yml/runs?branch=main&head_sha=${tip}&per_page=100`, ['--jq',
        'any(.workflow_runs[]; .event == "push" or .event == "repository_dispatch")']);
    if (existing === true) return;
    if (existing !== false) throw new Error('Could not establish whether main verification exists');
    // repository_dispatch selects the current default branch and cannot accept
    // caller-supplied code or comparison refs. A newer main tip supersedes this one.
    api('dispatches', ['--method', 'POST', '-f', 'event_type=dependabot-merged']);
    console.log(`Requested Test on main after merge ${tip}.`);
}

function recoverVerification(api: Api, tip: string, parents: { sha: string }[]) {
    if (parents.length !== 2) return;
    const numbers = api(`commits/${tip}/pulls?per_page=100`, ['--jq',
        `[.[] | select(.merge_commit_sha == "${tip}" and .user.login == "dependabot[bot]") | .number]`]) as number[];
    for (const number of numbers) {
        const pull = getPull(api, number);
        if (isNpmPull(pull) && pull.merged_at && pull.merge_commit_sha === tip
            && pull.merged_by?.login === 'github-actions[bot]' && pull.head.sha === parents[1]?.sha) {
            verifyMain(api, tip);
            return;
        }
    }
}

// The Test job that wakes this workflow belongs to the run being judged, so
// wait for that run to finish before reading its result.
export function waitForRun(id: string, api: Api = github, pause = sleep) {
    if (!/^\d+$/.test(id)) throw new Error('The tested run must be a numeric run id');
    for (let reads = 0; reads < 30; reads++) {
        if ((api(`actions/runs/${id}`, ['--jq', '{status}']) as { status: string }).status === 'completed') return;
        pause(5_000);
    }
    console.log(`Run ${id} is still active; scanning without it.`);
}

export function mergeTestedUpdates(api: Api = github, pause = sleep): number | null {
    const main = api('commits/main', ['--jq', '{sha,parents:[.parents[]|{sha}]}']) as { sha: string; parents: { sha: string }[] };
    if (!sha.test(main.sha)) throw new Error('Cannot establish the current main commit');
    recoverVerification(api, main.sha, main.parents);
    const candidates = api('pulls?state=open&base=main&sort=created&direction=asc&per_page=100', ['--paginate', '--jq',
        `.[] | select(.user.login == "dependabot[bot]" and (.head.ref | startswith("${npmBranchPrefix}"))) | .number`]) as number[];
    for (const number of candidates) {
        const pull = getSettledPull(api, number, pause);
        const run = pull.number === number ? passedRun(api, pull, main.sha) : null;
        if (!run) continue;
        const dispatched = run.event === 'workflow_dispatch';
        const unreported = pull.mergeable_state === 'blocked';
        if (unreported && !(dispatched && reportRequiredChecks(api, pull, run))) continue;
        // GitHub atomically compares the head SHA and enforces the live ruleset.
        // A successful merge advances main, so every other candidate needs a fresh comparison.
        const current = unreported ? getSettledPull(api, number, pause, ['unknown', 'blocked']) : getPull(api, number);
        if (unreported) console.log(`Reported the required checks of #${number}; merge state ${current.mergeable_state}.`);
        const states = dispatched ? ['clean', 'unstable'] : ['clean'];
        if (current.mergeable_state === 'unstable' && !(dispatched && everyCheckPassed(api, pull.head.sha))) continue;
        if (!isCandidate(current, main.sha, states) || current.head.sha !== pull.head.sha
            || current.head.ref !== pull.head.ref || current.number !== number) continue;
        let merged: { merged: boolean; sha: string };
        try {
            merged = api(`pulls/${number}/merge`, ['--method', 'PUT', '-f', 'merge_method=merge',
                '-f', `sha=${pull.head.sha}`, '-f', `commit_title=Merge ${pull.head.ref} into main (#${number})`]) as typeof merged;
        } catch (error) {
            const after = getPull(api, number);
            if (after.merged_at && after.merge_commit_sha && after.head.sha === pull.head.sha
                && isNpmPull(after) && sha.test(after.merge_commit_sha)) {
                verifyMain(api, after.merge_commit_sha);
                return number;
            }
            if (after.state !== 'open' || after.head.sha !== pull.head.sha
                || after.base.sha !== main.sha || !states.includes(after.mergeable_state)) continue;
            throw error;
        }
        if (merged.merged !== true || !sha.test(merged.sha)) throw new Error(`GitHub did not confirm the merge of #${number}`);
        const confirmed = getPull(api, number);
        if (!confirmed.merged_at || !isNpmPull(confirmed) || confirmed.head.sha !== pull.head.sha
            || confirmed.merge_commit_sha !== merged.sha) throw new Error(`Could not confirm the main merge of #${number}`);
        console.log(`Merged #${number} at ${merged.sha}.`);
        verifyMain(api, merged.sha);
        return number;
    }
    console.log('No tested npm update is ready to merge.');
    return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.env.TESTED_RUN) waitForRun(process.env.TESTED_RUN);
    mergeTestedUpdates();
}
