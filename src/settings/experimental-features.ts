// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one list of experimental features. Pure data and derivations: it is
// bundled into page-world scripts too, so it must not touch the DOM or
// extension APIs.
//
// To add one, add an entry here and gate the feature on
// `experimentalFeatureEnabled(settings, id)`. Settings → General →
// Experimental is generated from this list.
//
// To graduate one, delete its entry and its gate. A stored choice for a deleted
// entry is dropped by cleanExperimentalChoices(), so nothing is left behind.

export interface ExperimentalFeature {
    readonly name: string;
    readonly description: string;
    // false: development installs only. true: store installs can switch it in Settings.
    readonly customerFacing: boolean;
    // Whether a customer-facing feature starts on. Development installs ignore this.
    readonly defaultOn: boolean;
}

const defineFeatures = <Id extends string>(features: Record<Id, ExperimentalFeature>) =>
    Object.freeze(features) as Readonly<Record<Id, ExperimentalFeature>>;

export const EXPERIMENTAL_FEATURES = defineFeatures({
    summitCloud: {
        name: 'Summit Cloud Cover',
        description: 'Estimate whether a peak may be above, inside, or below clouds. Modeled cloud height is approximate.',
        customerFacing: true,
        defaultOn: true,
    },
    sentinel: {
        name: 'Sentinel-2 satellite overlay',
        description: 'Show recent satellite captures on maps, from Microsoft Planetary Computer. Clouds can hide the ground.',
        customerFacing: true,
        defaultOn: true,
    },
    maptoolkit: {
        name: 'Maptoolkit Hiking base map',
        description: 'Add a hiking map with trails and contours to the base map menu, from Maptoolkit.',
        customerFacing: true,
        defaultOn: true,
    },
});

export type ExperimentalFeatureId = keyof typeof EXPERIMENTAL_FEATURES;
export type ExperimentalChoices = Partial<Record<ExperimentalFeatureId, boolean>>;
interface ExperimentalSettings { developmentInstall: boolean; experimentalFeatures: ExperimentalChoices }

export const EXPERIMENTAL_FEATURE_IDS = Object.freeze(Object.keys(EXPERIMENTAL_FEATURES)) as readonly ExperimentalFeatureId[];

// The user's explicit choices only. An untouched feature is absent, so changing
// its default later still reaches people who never chose.
export const cleanExperimentalChoices = (value: unknown): ExperimentalChoices => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const source = value as Record<string, unknown>;
    return Object.fromEntries(EXPERIMENTAL_FEATURE_IDS
        .filter(id => Object.hasOwn(source, id) && typeof source[id] === 'boolean').map(id => [id, source[id]]));
};

export const experimentalFeatureActive = (
    feature: ExperimentalFeature, choice: boolean | undefined, developmentInstall: boolean,
): boolean => developmentInstall || (feature.customerFacing && (choice ?? feature.defaultOn));

export const experimentalFeatureEnabled = (settings: ExperimentalSettings, id: ExperimentalFeatureId): boolean =>
    experimentalFeatureActive(EXPERIMENTAL_FEATURES[id], settings.experimentalFeatures[id], settings.developmentInstall);

// Before this list existed, Summit Cloud Cover was a synced switch which
// followed the weather switch until it was set. Only an opt-out is a choice.
export const legacyExperimentalChoices = (settings: Record<string, unknown>): ExperimentalChoices =>
    (typeof settings.showSummitCloud === 'boolean' ? settings.showSummitCloud : settings.showWeather !== false)
        ? {} : { summitCloud: false };
