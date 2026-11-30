// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { WeatherSummit } from '../ascent/ascent-weather-subject.ts';

export interface PlanningCardHost {
    target: HTMLElement;
    headingId: string;
    active: boolean;
    subject: WeatherSummit & { name: string };
    onReveal?: () => void;
}

export interface PlanningCardContent {
    setActive(active: boolean): void;
    dispose(): void;
}
