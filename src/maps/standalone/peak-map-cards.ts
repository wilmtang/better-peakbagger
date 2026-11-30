// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createPeakWeatherClient } from '../../weather/open-meteo-client.ts';
import { createSummitCloudClient } from '../../weather/summit-cloud-client.ts';
import { createSnotelClient } from '../../snow/snotel-client.ts';
import { mountPeakWeather } from '../../weather/peak-weather.ts';
import { mountSummitCloud } from '../../weather/summit-cloud.ts';
import { mountPeakSnow } from '../../snow/peak-snow.ts';
import type { PlanningCardContent, PlanningCardHost } from '../../ui/planning-card-host.ts';

export function createPeakMapCards(storage: typeof chrome.storage.local, onRateLimit: (until: number) => void) {
    const weather = createPeakWeatherClient(), cloud = createSummitCloudClient(), snow = createSnotelClient({ storage });
    function mount(kind: 'weather' | 'point' | 'cloud' | 'snow', host: PlanningCardHost): PlanningCardContent | null {
        const card = kind === 'cloud' ? mountSummitCloud({ ...host, client: cloud })
            : kind === 'snow' ? mountPeakSnow({ client: snow, embedded: host })
                : mountPeakWeather({ ...host, point: kind === 'point', client: weather, onRateLimit });
        if (!card) return null;
        return {
            setActive: card.setActive,
            dispose() { card.lifecycle.dispose(); card.card.remove(); },
        };
    }
    return {
        mount, stationClient: snow,
        dispose() { weather.clear(); cloud.clear(); snow.clear(); },
    };
}
export type PeakMapCards = ReturnType<typeof createPeakMapCards>;
