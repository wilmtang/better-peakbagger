// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// maplibre.addProtocol is global to a document. One registry owns each scheme,
// so two modules (or two map instances) never add or remove it under each other.

import type * as MapLibre from 'maplibre-gl';

type Handler = Parameters<typeof MapLibre.addProtocol>[1];
const users = new WeakMap<object, Map<string, { handler: Handler; count: number }>>();

// Registers `name` while at least one caller holds it. A second caller must
// pass the same handler; the returned function releases this hold.
export function holdProtocol(maplibre: typeof MapLibre, name: string, handler: Handler): () => void {
    let byName = users.get(maplibre);
    if (!byName) { byName = new Map(); users.set(maplibre, byName); }
    const current = byName.get(name);
    if (current && current.handler !== handler) throw new Error(`Protocol ${name} already has another owner.`);
    if (current) current.count++;
    else { maplibre.addProtocol(name, handler); byName.set(name, { handler, count: 1 }); }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const entry = byName!.get(name);
        if (!entry || --entry.count > 0) return;
        byName!.delete(name); maplibre.removeProtocol(name);
    };
}
