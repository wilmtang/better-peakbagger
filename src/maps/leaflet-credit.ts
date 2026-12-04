// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Peakbagger's native basemap switch (MasterMap's MapChange) clears the old
// basemap by removing every Leaflet layer whose getAttribution() is non-null.
// An extension overlay that carries a Leaflet attribution is indistinguishable
// from that basemap and is removed out from under its owner. Extension layers
// therefore carry no Leaflet attribution and credit their source through the
// map's attribution control while they are on the map.
interface CreditedLayer {
    on(type: 'add' | 'remove', listener: () => void): unknown;
}
interface AttributionControl {
    addAttribution(text: string): unknown;
    removeAttribution(text: string): unknown;
}
export interface CreditedMap {
    attributionControl?: AttributionControl | null;
}

export function creditLeafletLayer(layer: CreditedLayer, map: CreditedMap, text: string | undefined): void {
    if (!text) return;
    // Remove from the control that received the credit, even if the page
    // replaced its attribution control meanwhile.
    let control: AttributionControl | null = null;
    layer.on('add', () => {
        if (control) return;
        control = map.attributionControl || null;
        control?.addAttribution(text);
    });
    layer.on('remove', () => { control?.removeAttribution(text); control = null; });
}
