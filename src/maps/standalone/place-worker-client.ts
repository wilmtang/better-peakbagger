// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { PlaceResults } from '../places-data/bundled.ts';
import type { PlacePoint } from './place-search-model.ts';
import type { PlaceRequest } from './place-search-online.ts';

export interface PlaceWork { id: number; query: PlaceRequest | null; bias: PlacePoint | null }
export interface PlaceAnswer { id: number; results: PlaceResults | null }

// The index belongs only to an open search panel. Aborting an edit keeps
// its cold load usable by the next edit. Closing releases all the tables.
export function createPlaceWorker(url: string) {
    let worker: Worker | undefined, sequence = 0;
    let finish: ((value: PlaceResults | null) => void) | undefined;

    function close() {
        worker?.terminate();
        worker = undefined;
        finish?.(null);
    }

    function search(query: PlaceRequest, bias: PlacePoint | null, signal: AbortSignal) {
        return new Promise<PlaceResults | null>(resolve => {
            finish?.(null);
            const id = ++sequence;
            const abort = () => {
                worker?.postMessage({ id: ++sequence, query: null, bias: null } satisfies PlaceWork);
                finish?.(null);
            };
            const timeout = setTimeout(close, 15_000);
            finish = value => {
                clearTimeout(timeout);
                signal.removeEventListener('abort', abort);
                finish = undefined;
                resolve(value);
            };
            if (signal.aborted) { abort(); return; }
            signal.addEventListener('abort', abort);
            try {
                if (!worker) {
                    const current = worker = new Worker(url);
                    current.onerror = current.onmessageerror = (event: Event) => {
                        event.preventDefault();
                        if (current === worker) close();
                    };
                    current.onmessage = ({ data }: MessageEvent<PlaceAnswer>) => {
                        if (current !== worker || data.id !== sequence) return;
                        if (data.results) finish?.(data.results);
                        else close();
                    };
                }
                worker.postMessage({ id, query, bias } satisfies PlaceWork);
            } catch { close(); }
        });
    }

    return { search, close };
}
