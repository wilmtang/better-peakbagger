// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Loads the standalone map only while its experimental switch is on. The page
// has a URL of its own, so a bookmark or a restored tab can open it without the
// popup. While the switch is off, none of the map's code runs.

import { settings, type SettingsData } from '../../settings/settings.ts';
import { experimentalFeatureEnabled } from '../../settings/experimental-features.ts';

const notice = document.getElementById('peak-map-notice')!;
let loaded = false, revision = 0;

const showNotice = (off: boolean) => {
    document.getElementById('peak-map-off')!.hidden = !off;
    document.getElementById('peak-map-unread')!.hidden = off;
    notice.hidden = false;
};

const apply = (next: SettingsData) => {
    revision++;
    const enabled = experimentalFeatureEnabled(next, 'peakMap');
    if (loaded) {
        // A reload ends every request and releases the renderer.
        if (!enabled) location.reload();
        return;
    }
    if (!enabled) { showNotice(true); return; }
    loaded = true;
    notice.remove();
    for (const [src, type] of [['../vendor/time-zones.js', ''], ['peak-map.js', 'module']]) {
        const script = document.createElement('script');
        script.type = type;
        script.src = src;
        // Run in this order, as two scripts in the page would.
        script.async = false;
        document.body.append(script);
    }
};

const read = () => {
    const started = revision;
    void settings.requireCurrent().then(
        next => { if (started === revision) apply(next); },
        () => { if (started === revision && !loaded) showNotice(false); },
    );
};

settings.subscribe(apply);
read();
// The switch may have changed while Back/Forward kept this page frozen. The
// notice starts over: a subscription drops a change back to the settings it
// first read, so loading the map from here could miss a later switch-off.
addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (loaded) read(); else location.reload();
});
