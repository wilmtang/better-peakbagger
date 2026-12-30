// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one list of experimental features. Pure data and derivations: it is
// bundled into page-world scripts too, so it must not touch the DOM or
// extension APIs.
//
// To add one, add an entry here and gate the feature on
// `experimentalFeatureEnabled(settings, id)`. Settings → General →
// Experimental is generated from this list. Its category decides how the
// interface marks it: see src/ui/experimental-mark.ts.
//
// To graduate one, delete its entry and its gate. A stored choice for a deleted
// entry is dropped by cleanExperimentalChoices(), so nothing is left behind.

// card: a card or panel, marked after its title.
// page: a page of its own, marked on the icon that opens it.
// mapLayer: a map overlay, marked after its name in the Overlays menu.
export type ExperimentalCategory = 'card' | 'page' | 'mapLayer';

export interface ExperimentalFeature {
    readonly name: string;
    readonly description: string;
    readonly category: ExperimentalCategory;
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
        category: 'card',
        customerFacing: true,
        defaultOn: true,
    },
    peakMap: {
        name: 'Standalone Peak Map',
        description: 'Search and browse summits on a full-page map. Open it from the toolbar popup.',
        category: 'page',
        customerFacing: true,
        defaultOn: false,
    },
    stravaHeatmap: {
        name: 'Strava Heatmap',
        description: 'See where people hike, run, ride and ski, under Overlays on any map. Uses your Strava sign-in, so Strava can see the areas you view. Strava doesn’t offer this map to other apps, so it could stop working or affect your Strava account.',
        category: 'mapLayer',
        customerFacing: true,
        defaultOn: false,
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
    feature: Pick<ExperimentalFeature, 'customerFacing' | 'defaultOn'>, choice: boolean | undefined, developmentInstall: boolean,
): boolean => developmentInstall || (feature.customerFacing && (choice ?? feature.defaultOn));

/** What people with a store install get, in words. */
export const experimentalFeatureSummary = ({ customerFacing, defaultOn }: Pick<ExperimentalFeature, 'customerFacing' | 'defaultOn'>): string =>
    !customerFacing ? 'not available' : defaultOn ? 'on by default, can be turned off' : 'off by default, can be turned on';

export const experimentalFeatureEnabled = (settings: ExperimentalSettings, id: ExperimentalFeatureId): boolean =>
    experimentalFeatureActive(EXPERIMENTAL_FEATURES[id], settings.experimentalFeatures[id], settings.developmentInstall);

// Before this list existed, Summit Cloud Cover was a synced switch which
// followed the weather switch until it was set. Only an opt-out is a choice.
export const legacyExperimentalChoices = (settings: Record<string, unknown>): ExperimentalChoices =>
    (typeof settings.showSummitCloud === 'boolean' ? settings.showSummitCloud : settings.showWeather !== false)
        ? {} : { summitCloud: false };
