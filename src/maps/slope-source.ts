// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads the confirmed slope provider for one extension-owned map surface. A
// failed read is reported as a failure, never as the default: guessing would
// send the viewed area to a provider the user may not have chosen.

import type { SettingsStore } from '../settings/settings.ts';
import type { SlopeProvider } from '../settings/settings-schema.ts';

export type SlopeSourceListener = (source: SlopeProvider | null, failed: boolean) => void;

export function watchSlopeSource(store: Pick<SettingsStore, 'requireCurrent' | 'subscribe'>, onChange: SlopeSourceListener) {
    let owner = 0, disposed = false;
    const read = () => {
        const request = ++owner;
        store.requireCurrent().then(
            next => { if (request === owner && !disposed) onChange(next.slopeSource, false); },
            () => { if (request === owner && !disposed) onChange(null, true); },
        );
    };
    const unsubscribe = store.subscribe(
        next => { owner++; if (!disposed) onChange(next.slopeSource, false); },
        () => { owner++; if (!disposed) onChange(null, true); },
    );
    read();
    return {
        // Nothing may load from an old answer while a restored page or a Retry
        // reads the setting again.
        refresh() { if (disposed) return; onChange(null, false); read(); },
        dispose() { disposed = true; owner++; unsubscribe(); },
    };
}
