// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// One disclosure for native maps, the 3D host and standalone Svelte controls.
// These are per-tile absolute differences from docs/map-layers.md, not
// confidence intervals for a point or a calibration for another location.
export function mountSlopeAccuracy(host: HTMLElement) {
    const doc = host.ownerDocument;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'bpb-slope-accuracy';
    button.textContent = 'Accuracy';
    button.setAttribute('aria-haspopup', 'dialog');
    const dialog = doc.createElement('dialog');
    dialog.className = 'bpb-slope-info';
    const title = doc.createElement('strong');
    title.id = 'bpb-slope-title-' + Math.random().toString(36).slice(2);
    title.textContent = 'Slope accuracy';

    dialog.setAttribute('aria-labelledby', title.id);
    const paragraph = (text: string) => {
        const p = doc.createElement('p');
        p.textContent = text;
        return p;
    };
    const sample = (zoom: number, median: string, p95: string) => {
        const row = doc.createElement('div');
        const name = doc.createElement('b');
        name.textContent = 'Zoom ' + zoom;
        row.append(name, paragraph('Median ' + median + '° · 95th percentile ' + p95 + '°'));
        return row;
    };
    const done = doc.createElement('button');
    done.type = 'button';
    done.textContent = 'Done';
    const header = doc.createElement('header');
    header.append(title, done);
    dialog.append(header,
        paragraph('In December 2026, we compared local shading with slopes from USGS elevations at two Cascades sites. Differences grew at closer zoom.'),
        sample(12, '0.45–0.61', '1.87–6.12'),
        sample(15, '4.40–6.28', '14.85–24.40'),
        paragraph('Ranges span the two sites. At each site, half the pixels differed by more than the median and about 5% by more than the 95th percentile. Errors elsewhere can be larger.'),
        paragraph('Zooming past 15 adds no detail. Right-click gives a separate USGS estimate. Shading can miss steep slopes and cannot predict avalanches.'));
    button.addEventListener('click', () => dialog.showModal());
    done.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => {
        // Keep Escape inside this dialog, away from the panel and 3D exit handlers.
        if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
        if (button.isConnected && !dialog.open) button.focus({preventScroll:true});
    });
    host.append(button, dialog);
    return () => { if (dialog.open) dialog.close(); button.remove(); dialog.remove(); };
}
