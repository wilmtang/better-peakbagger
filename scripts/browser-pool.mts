// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs independent browser tests a few at a time. Each worker owns a whole
// browser process, not just a context, so focus, pointer, clipboard and crashes
// in one test cannot reach another running beside it.

import os from 'node:os';
import type { Browser } from 'playwright';
import type { ResourceStack } from './resource-stack.mts';

/** Three, as for `npm test`, leaves a developer machine usable. CI uses all but one processor. */
export const defaultJobs = () => process.env.CI ? Math.max(1, os.availableParallelism() - 1) : 3;

/**
 * Runs every item once, starting them in the given order. After a failure no
 * further item starts, the running ones finish, and all failures are thrown.
 * `onFailure` hears of each one at once, since a running item may yet hang.
 */
export async function runInBrowsers<T>({ items, nameOf, jobs, launch, label, closeTimeoutMs, resources, run, onFailure }: {
    items: readonly T[];
    nameOf: (item: T) => string;
    jobs: number;
    launch: () => Promise<Browser>;
    label: string;
    closeTimeoutMs: number;
    resources: ResourceStack;
    run: (item: T, browser: Browser) => Promise<void>;
    onFailure: (item: T, message: string) => void;
}): Promise<void> {
    const failures: unknown[] = [];
    let next = 0;
    const worker = async () => {
        try {
            const browser = await launch();
            resources.defer(label, () => browser.close(), { timeoutMs: closeTimeoutMs });
            while (!failures.length && next < items.length) {
                const item = items[next++]!;
                try { await run(item, browser); } catch (error) {
                    const { message } = error as Error;
                    onFailure(item, message);
                    throw new Error(`${nameOf(item)} failed: ${message}`, { cause: error });
                }
            }
            // Release this engine before the next one launches. A failed run
            // leaves closing to the resource stack, which bounds it.
            if (!failures.length) await browser.close();
        } catch (error) { failures.push(error); }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, worker));
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, failures.map(error => (error as Error).message).join('\n'));
}
