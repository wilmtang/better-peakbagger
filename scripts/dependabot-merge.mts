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
type Commit = {
    sha: string; author: { login: string } | null; parents: { sha: string }[];
    files: { filename: string; status: string }[];
};
type WorkflowRun = {
    id: number; path: string; event: string; status: string; conclusion: string | null;
    head_sha: string; head_repository: { full_name: string } | null;
    pull_requests: { number: number; head: { sha: string }; base: { sha: string; ref: string } }[];
};

const pullFields = '{number,state,draft,user:{login:.user.login},head:{ref:.head.ref,sha:.head.sha,repo:{full_name:.head.repo.full_name}},base:{ref:.base.ref,sha:.base.sha,repo:{full_name:.base.repo.full_name}},changed_files,commits,mergeable_state,merged_at,merge_commit_sha,merged_by}';
const getPull = (api: Api, number: number) => api(`pulls/${number}`, ['--jq', pullFields]) as Pull;
const isNpmPull = (pull: Pull) => pull.user.login === 'dependabot[bot]' && pull.base.ref === 'main'
    && pull.base.repo?.full_name === repository && pull.head.repo?.full_name === repository
    && pull.head.ref.startsWith(npmBranchPrefix) && sha.test(pull.head.sha);

const isCandidate = (pull: Pull, main: string) => isNpmPull(pull) && pull.state === 'open'
    && !pull.draft && pull.mergeable_state === 'clean' && pull.base.sha === main
    && pull.commits === 1 && [1, 2].includes(pull.changed_files);

function readyToMerge(api: Api, pull: Pull, main: string): boolean {
    if (!isCandidate(pull, main)) return false;
    // Pin file and ancestry reads to the immutable object. Git author fields
    // alone cannot identify who signed it.
    const commit = api(`commits/${pull.head.sha}?per_page=3`, ['--jq',
        '{sha,author:{login:.author.login},parents:[.parents[]|{sha}],files:[.files[]|{filename,status}]}']) as Commit;
    if (commit.sha !== pull.head.sha || commit.author?.login !== 'dependabot[bot]'
        || commit.parents.length !== 1 || commit.parents[0]?.sha !== main
        || commit.files.length !== pull.changed_files || !commit.files.every(file => file.status === 'modified' && npmFiles.has(file.filename))) return false;
    const signed = api('graphql', ['-f', 'query=query($oid: GitObjectID!) {repository(owner:"wilmtang",name:"better-peakbagger"){object(oid:$oid){... on Commit { signature { isValid wasSignedByGitHub signer { login } } }}}}',
        '-f', `oid=${pull.head.sha}`, '--jq', '.data.repository.object.signature | .isValid == true and .wasSignedByGitHub == true and .signer.login == "web-flow"']);
    if (signed !== true) return false;

    // Another PR can test the same git object. Select the latest run for this
    // PR before checking its result, including any active or failed rerun.
    const runs = api(`actions/workflows/test.yml/runs?event=pull_request&head_sha=${pull.head.sha}&branch=${encodeURIComponent(pull.head.ref)}&per_page=100`,
        ['--paginate', '--jq', '.workflow_runs[] | {id,path,event,status,conclusion,head_sha,head_repository:{full_name:.head_repository.full_name},pull_requests} | tojson']) as WorkflowRun[];
    const run = runs.filter(item => item.path === '.github/workflows/test.yml' && item.event === 'pull_request'
        && item.head_sha === pull.head.sha && item.head_repository?.full_name === repository
        && item.pull_requests.some(pr => pr.number === pull.number && pr.head.sha === pull.head.sha
            && pr.base.ref === 'main' && pr.base.sha === main)).sort((a, b) => b.id - a.id)[0];
    return run?.status === 'completed' && run.conclusion === 'success';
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

export function mergeTestedUpdates(api: Api = github): number | null {
    const main = api('commits/main', ['--jq', '{sha,parents:[.parents[]|{sha}]}']) as { sha: string; parents: { sha: string }[] };
    if (!sha.test(main.sha)) throw new Error('Cannot establish the current main commit');
    recoverVerification(api, main.sha, main.parents);
    const candidates = api('pulls?state=open&base=main&sort=created&direction=asc&per_page=100', ['--paginate', '--jq',
        `.[] | select(.user.login == "dependabot[bot]" and (.head.ref | startswith("${npmBranchPrefix}"))) | .number`]) as number[];
    for (const number of candidates) {
        const pull = getPull(api, number);
        if (pull.number !== number || !readyToMerge(api, pull, main.sha)) continue;
        // GitHub atomically compares the head SHA and enforces the live ruleset.
        // A successful merge advances main, so every other candidate needs a fresh comparison.
        const current = getPull(api, number);
        if (!isCandidate(current, main.sha) || current.head.sha !== pull.head.sha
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
                || after.base.sha !== main.sha || after.mergeable_state !== 'clean') continue;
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) mergeTestedUpdates();
