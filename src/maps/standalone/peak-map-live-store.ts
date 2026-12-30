// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Extension-origin IndexedDB for the standalone map's answered areas. It stays
// out of storage.local, which content scripts can read and which sends every
// write to all open extension contexts.

export const LIVE_AREAS_DB = 'bpb-peak-map-live-v1';
const STORE = 'areas', KEY = 'current';

export interface LiveAreaStore {
    // Replaces the saved value with the result, in one transaction, so two map
    // tabs saving together keep both replies. Undefined leaves it unchanged.
    update(change: (saved: unknown) => unknown): Promise<void>;
}

export function createLiveAreaStore(factory: IDBFactory): LiveAreaStore {
    const open = () => new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(LIVE_AREAS_DB, 1);
        request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return {
        async update(change) {
            const database = await open();
            try {
                await new Promise<void>((resolve, reject) => {
                    const transaction = database.transaction(STORE, 'readwrite'), store = transaction.objectStore(STORE);
                    transaction.oncomplete = () => resolve();
                    transaction.onabort = () => reject(transaction.error);
                    const read = store.get(KEY);
                    read.onsuccess = () => {
                        const next = change(read.result);
                        if (next !== undefined) store.put(next, KEY);
                    };
                });
            } finally { database.close(); }
        },
    };
}
