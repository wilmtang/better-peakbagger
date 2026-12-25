// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requestDeadline } from '../../net/request-deadline.ts';
import { loadBundledPlaces } from './bundled.ts';
import type { PlaceWork, PlaceAnswer } from '../standalone/place-worker-client.ts';

const worker = self as unknown as {
    onmessage: (event: MessageEvent<PlaceWork>) => void;
    postMessage(value: PlaceAnswer): void;
};

async function load() {
    const deadline = requestDeadline.createRequestDeadline(12_000);
    const reading = loadBundledPlaces(async (name, bytes) => {
        // Only fixed extension-relative asset names. Never interpolate the query.
        const response = await fetch('places/' + name + '.bin.gz', { credentials: 'omit', redirect: 'error', signal: deadline.signal });
        if (!response.ok || !response.body) throw new Error('Missing place data');
        const reader = response.body.getReader();
        const data = new Uint8Array(bytes);
        let offset = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value.length > bytes - offset) {
                await reader.cancel();
                throw new Error('Oversized place data');
            }
            data.set(value, offset);
            offset += value.length;
        }
        return data.subarray(0, offset);
    });
    try { return await deadline.run(reading); }
    finally { deadline.abort(); deadline.clear(); }
}

let ready: ReturnType<typeof load> | undefined;
let latest = 0;
worker.onmessage = async ({ data: { id, query, bias } }) => {
    latest = id;
    if (!query) return;
    try {
        const search = await (ready ??= load());
        if (latest !== id) return;
        const results = await search(query, bias, () => latest !== id);
        if (latest === id) worker.postMessage({ id, results });
    } catch {
        if (latest === id) worker.postMessage({ id, results: null });
    }
};
