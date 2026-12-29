// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { insetSelectArrow } from '../ui/select-arrow.ts';
import { dom } from '../ui/dom.ts';
import { createStableText } from '../ui/stable-text.ts';
import { units } from '../ui/units.ts';
import { readPeakUnitSystem } from '../peakbagger/peak-units.ts';
import { settings, type SettingsData } from '../settings/settings.ts';
import { createPageLifecycle, type PageLifecycle } from '../ui/page-lifecycle.ts';
import { createCardReadGate } from '../ui/card-read-gate.ts';
import { createLatestRead } from '../ui/latest-read.ts';
import { createRetryCooldown } from '../ui/retry-cooldown.ts';
import { mountainTime } from '../time/mountain-time.ts';
import { createPeakHourlyChart, resolvePeakHourlyMetric, type PeakHourlyState } from './peak-weather-hourly.ts';
import { PEAK_FORECAST_DAYS, weatherPeakWindow, summarizeWeatherWeek } from './weather-week.ts';
import { createPeakWeatherClient, type WeatherResponse } from './open-meteo-client.ts';
import { readPeakWeatherSubject, type PeakWeatherSubject } from './peak-weather-subject.ts';
import { PEAK_BEST_MATCH, eligiblePeakWeatherModels, resolvePeakWeatherModels, peakModelHorizon, type PeakWeatherModel, type PeakWeatherPeriod } from './peak-weather-models.ts';
import { createPeakModelUpdateClient, peakModelUpdateDomains, type PeakModelUpdate } from './peak-weather-updates.ts';
import { createWeatherIcon } from './weather-icon.ts';
import { createAirQualityView } from './air-quality-view.ts';
import { createWeatherLocationMenu, weatherLocationLabel, type WeatherLocationMenu } from './peak-weather-location.ts';
import type { PlanningCardHost } from '../ui/planning-card-host.ts';
import type { WeatherSummit } from '../ascent/ascent-weather-subject.ts';
import type { WeatherFormat, WeatherZone } from './weather-hourly-table.ts';

type PeakWeatherWindow = ReturnType<typeof weatherPeakWindow>;
type PeakWeatherWeek = PeakWeatherWindow[PeakWeatherPeriod];
type PeakWeatherDaySummary = ReturnType<typeof summarizeWeatherWeek>[number];
type PeakHourlyMetric = ReturnType<typeof resolvePeakHourlyMetric>;
type PeakHourlyChart = ReturnType<typeof createPeakHourlyChart>;

interface PeakWeatherNotice {
    kind?: string;
    text: string;
}

interface PeakWeatherState {
    subject: WeatherSummit;
    zone: WeatherZone;
    window: PeakWeatherWindow;
    data: Record<PeakWeatherPeriod, WeatherResponse>;
    models: Record<PeakWeatherPeriod, PeakWeatherModel>;
    sharedGrid: boolean;
    days: Record<PeakWeatherPeriod, PeakWeatherDaySummary[]>;
    loadedAt: number;
}

interface UpdateTarget {
    last: { cell: HTMLTableCellElement; set: (text: string) => void };
    next: { cell: HTMLTableCellElement; set: (text: string) => void };
    interval: { cell: HTMLTableCellElement; set: (text: string) => void };
}

const ID = 'bpb-peak-weather', element = dom.element;
const modelKeys: Record<PeakWeatherPeriod, 'bpbPeakWeatherModelPast' | 'bpbPeakWeatherModelForecast'> = {
    past: 'bpbPeakWeatherModelPast', forecast: 'bpbPeakWeatherModelForecast',
};
const hourlyMetricKey = 'bpbPeakWeatherHourlyMetric';
const dateLabel = (date: string, options: Intl.DateTimeFormatOptions): string =>
    new Date(`${date}T12:00:00Z`).toLocaleDateString([], { ...options, timeZone: 'UTC' });
const updateIntervalLabel = (seconds: number): string => {
    if (seconds % 86400 === 0) {
        const days = seconds / 86400;
        return `Every ${days} ${days === 1 ? 'day' : 'days'}`;
    }
    if (seconds % 3600 === 0) return `Every ${seconds / 3600} h`;
    if (seconds % 60 === 0) return `Every ${seconds / 60} min`;
    return `Every ${seconds} s`;
};

interface WeatherHost extends PlanningCardHost {
    point?: boolean;
    client: ReturnType<typeof createPeakWeatherClient>;
    onRateLimit?: (retryAt: number) => void;
}

export function mountPeakWeather(embedded?: WeatherHost) {
    if (document.getElementById(ID)) return;
    const native: PeakWeatherSubject | null = embedded ? null : readPeakWeatherSubject(document, location.href);
    const summit = embedded?.subject ?? native;
    if (!summit) return;
    let hostActive = embedded?.active ?? true;
    const isSummit = (target: WeatherSummit) => !embedded?.point && target === summit;
    let subject: WeatherSummit = summit;
    let requestedSubject: WeatherSummit = summit, summitResult: PeakWeatherState | null = null;
    let zone: WeatherZone = mountainTime.resolve(subject.latitude, subject.longitude)!;
    const card = element('section', { id: ID, hidden: '', 'data-bpb-card': 'weather', 'aria-labelledby': embedded?.headingId || `${ID}-heading`, 'aria-busy': 'false' });
    const refresh = element('button', { type: 'button', class: 'bpb-week-refresh', 'data-label': 'Refresh', 'aria-label': 'Refresh summit weather' },
        [element('span', { text: 'Refresh' })]);
    const selectedLocation = element('span', { class: 'bpb-week-location-name', role: 'status', 'aria-label': 'Weather location', 'aria-live': 'polite', 'aria-atomic': 'true', text: 'At the summit' });
    const mapHint = element('span', { class: 'bpb-week-map-hint', text: 'Right-click the map for weather at any point.' });
    mapHint.hidden = !!embedded || !document.querySelector('iframe#Gmap');
    const resetLocation = element('button', { type: 'button', class: 'bpb-week-location-reset', text: 'Reset to summit', disabled: '' });
    let aqiActive = false;
    const periods: [PeakWeatherPeriod | 'aqi', string][] = [['forecast', `${PEAK_FORECAST_DAYS}-day forecast`], ['past', `Past ${PEAK_FORECAST_DAYS} days`], ['aqi', 'Air quality']];
    const periodTabs = element('div', { class: 'bpb-week-periods', role: 'tablist', 'aria-label': 'Weather period' });
    const periodButtons = periods.map(([key, text]) => element('button', { type: 'button', role: 'tab', 'aria-label': text, 'data-label': text,
        id: `${ID}-${key}`, 'data-period': key, 'aria-controls': `${ID}-${key === 'aqi' ? 'air' : 'period'}` }, [element('span', { class: 'bpb-week-tab-label', text })]));
    periodTabs.append(...periodButtons);
    const range = element('p', { class: 'bpb-week-range' });
    const locationLabel = element('p', { class: 'bpb-week-sub' });
    const locationText = createStableText(locationLabel);
    const accuracy = element('p', { class: 'bpb-week-accuracy', text: 'Forecasts may be inaccurate farther ahead and at mountain summits. Check a local mountain forecast before your climb.' });
    const status = element('p', { id: `${ID}-status`, class: 'bpb-week-status', role: 'status', 'aria-live': 'polite' });
    const statusText = createStableText(status);
    const days = element('div', { class: 'bpb-week-days' });
    const help = element('p', { class: 'bpb-week-help', hidden: '', text: 'Select a day for hourly weather. Rain/snow is water equivalent; wind is the daily maximum.' });
    const sourceText = element('p', { class: 'bpb-week-models' });
    const sourceLocation = element('p', { class: 'bpb-week-source-location' });
    const select = element('select', { id: `${ID}-model` });
    insetSelectArrow(select);
    const modelControl = element('div', { class: 'bpb-week-model-control' }, [element('label', { for: select.id, text: 'Weather model' }), select]);
    const updatesBody = element('tbody');
    const updates = element('div', { class: 'bpb-week-updates', tabindex: '0', role: 'region', 'aria-label': 'Model update times' }, [
        element('table', { class: 'bpb-week-updates-table' }, [element('caption', { text: 'Model updates' }),
            element('thead', {}, [element('tr', {}, ['Model', 'Last update', 'Next expected', 'Update interval'].map(text => element('th', { scope: 'col', text })))]), updatesBody]),
    ]);
    const updatesNote = element('p', { class: 'bpb-week-updates-note', text: 'Summit local time. Next updates are estimates. Provider-wide availability may vary between servers.' });
    const source = element('details', { class: 'bpb-week-source', hidden: '' }, [element('summary', { text: 'Source details' }), sourceLocation, sourceText, updates, updatesNote]);
    const overview = element('div', { class: 'bpb-week-overview' }, [element('div', {}, [range, locationLabel]), modelControl]);
    const periodPanel = element('div', { id: `${ID}-period`, role: 'tabpanel' }, [overview, status, accuracy, days, help]);
    const headingText = document.createTextNode('Summit weather');
    card.append(element('header', {}, [
        element('div', { class: 'bpb-week-heading' }, [element('h2', { id: `${ID}-heading` }, [createWeatherIcon('partly'), headingText]), selectedLocation, mapHint]),
        element('div', { class: 'bpb-week-actions' }, [resetLocation, refresh]),
    ]), periodTabs, periodPanel,
    source, element('footer', {}, [element('span', { text: 'Estimates may be inaccurate · Route conditions may differ' }),
        element('span', { class: 'bpb-week-attribution' }, [document.createTextNode('Powered by '), element('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener noreferrer', text: 'Open-Meteo' })])]));
    const row = native ? element('tr', { id: `${ID}-row`, hidden: '' }, [
        element('td', { colspan: '2', class: 'bpb-week-cell' }, [card]),
    ]) : null;
    if (native && row) {
        const mapRow = document.getElementById('Gmap')?.closest('tr');
        if (mapRow?.closest('table') === native.table) mapRow.after(row);
        else native.table.tBodies[0].append(row);
    } else if (embedded) {
        card.classList.add('bpb-planning-content');
        resetLocation.hidden = true;
        embedded.target.append(card);
    }

    const client = embedded?.client ?? createPeakWeatherClient();
    const airQuality = createAirQualityView({ readLocation: () => requestedSubject, available: () => readable() });
    periodPanel.after(airQuality.panel);
    const updateClient = createPeakModelUpdateClient();
    const updateClocks = new Map<string, PeakModelUpdate>();
    const reads = createLatestRead(), updateReads = createLatestRead();
    let preference: SettingsData = settings.DEFAULTS, current: PeakWeatherState | null = null, lifecycle: PageLifecycle | undefined;
    let settingsReady = false, modelsReady = false, locationMenu: WeatherLocationMenu | null = null;
    const enabled = () => settingsReady && modelsReady && preference.showWeather;
    const readGate = createCardReadGate({ card, enabled, active: () => hostActive && lifecycle?.state === 'active',
        collapsed: () => !embedded && preference.peakWeatherCollapsed, onChange: () => visibility() });
    const readable = readGate.eligible;
    const cancelUpdates = () => updateReads.cancel();
    async function loadUpdates() {
        if (!readable() || aqiActive || !source.open || !current) return;
        const update = updateReads.start();
        // Keep update clocks tied to the displayed weather, including when
        // a failed model change retains the previous result.
        const models = [current.models[period]];
        const targets = new Map<string, UpdateTarget[]>();
        const label = (time: number) => `${dateLabel(mountainTime.localDate(zone, time)!, { month: 'short', day: 'numeric' })} ${mountainTime.formatClock(zone, time)} ${mountainTime.zoneLabel(zone, time)}`;
        // Use real localized clock alternatives, including both seasonal zone
        // labels and AM/PM, rather than a clipped height or an empty spacer.
        const clockLabels = Array.from({ length: 24 }, (_, index) => label(Date.UTC(new Date(Date.now()).getUTCFullYear(), index % 12, 28, index < 12 ? 0 : 12, 58)));
        const cadenceLabels = [86400, 604800, 601200, 604740, 604799].map(updateIntervalLabel);
        const valueCell = (text: string, alternatives: string[]) => {
            const value = element('span'), tableCell = element('td', {}, [value]);
            const stable = createStableText(value);
            if (alternatives.length) stable.reserve(['Loading…', 'Unavailable', ...alternatives]);
            stable.set(text);
            return { cell: tableCell, set: stable.set };
        };
        const clockText = (data: PeakModelUpdate) => ({
            last: label(data.lastUpdate),
            next: `${label(data.nextExpected)}${data.nextExpected < Date.now() ? ' (delayed)' : ''}`,
            interval: updateIntervalLabel(data.updateIntervalSeconds),
        });
        updatesBody.replaceChildren();
        for (const model of models) {
            const domains = peakModelUpdateDomains(model);
            for (const domain of domains.length ? domains : [null]) {
                const modelLabel = model.id === 'gfs_global' ? `${model.label} · ${domain === 'ncep_gfs013' ? '13' : '25'} km` : model.label;
                const unavailable = model === PEAK_BEST_MATCH ? 'Varies by model' : 'Unavailable';
                const previous = domain ? updateClocks.get(domain) : undefined;
                const initial = previous ? clockText(previous) : { last: domain ? 'Loading…' : unavailable, next: domain ? 'Loading…' : unavailable, interval: domain ? 'Loading…' : unavailable };
                const last = valueCell(initial.last, domain ? clockLabels : []), next = valueCell(initial.next, domain ? clockLabels.map(text => `${text} (delayed)`) : []), interval = valueCell(initial.interval, domain ? cadenceLabels : []);
                updatesBody.append(element('tr', { 'data-update-model': model.id }, [element('th', { scope: 'row', text: modelLabel }), last.cell, next.cell, interval.cell]));
                if (domain) targets.set(domain, [...(targets.get(domain) || []), { last, next, interval }]);
            }
        }
        const queue = [...targets.keys()];
        // Fetch only when the disclosure is open, with at most three metadata
        // requests in flight. A failure never replaces usable weather data.
        await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
            while (queue.length && update.isCurrent()) {
                const domain = queue.shift()!;
                let result;
                try { result = await updateClient.request(domain, { signal: update.signal }); }
                catch { return; }
                if (!update.isCurrent()) return;
                if (result.data) updateClocks.set(domain, result.data);
                const data = updateClocks.get(domain), text = data ? clockText(data) : { last: 'Unavailable', next: 'Unavailable', interval: 'Unavailable' };
                for (const { last, next, interval } of targets.get(domain) || []) {
                    last.set(text.last); next.set(text.next); interval.set(text.interval);
                    if (data) last.cell.title = `Model initialized ${label(data.run)}${result.data ? '' : ' · Last known update; latest check unavailable.'}`;
                }
            }
        }));
        update.finish();
    }
    source.addEventListener('toggle', () => { if (source.open) void loadUpdates(); else cancelUpdates(); });
    let started = false, pending = false, hourlyMetric: PeakHourlyMetric = 'code';
    const hourlyCharts = new Map<HTMLDetailsElement, PeakHourlyChart>(), hourlyStates = new Map<string, PeakHourlyState>();
    let period: PeakWeatherPeriod = 'forecast', notice: PeakWeatherNotice | null = null, requestedWindow: PeakWeatherWindow | null = null;
    const choices: Record<PeakWeatherPeriod, string> = { past: 'gfs_global', forecast: 'gfs_global' };
    let summitChoices: Record<PeakWeatherPeriod, string> | null = null;
    const openDates = new Map<PeakWeatherPeriod, string[]>();
    const cooldown = createRetryCooldown(blocked => {
        refresh.setAttribute('aria-disabled', String(blocked || pending));
        select.setAttribute('aria-disabled', String(blocked));
        locationMenu?.updateAvailability();
    });
    const populateModels = () => {
        const window = requestedWindow || weatherPeakWindow(zone);
        const models = eligiblePeakWeatherModels(requestedSubject, window, period);
        // Size the existing feedback row for loading copy before a model is
        // chosen. Errors can still wrap and grow; neither gets clipped.
        statusText.reserve(['Refreshing summit weather…', 'Refreshing location weather…',
            ...models.map(model => `Updating… Showing ${model.label} · ${model.resolution}.`)]);
        select.replaceChildren(...models.map(model => element('option', { value: model.id,
            text: `${model === PEAK_BEST_MATCH ? 'Best Match (Open-Meteo)' : `${model.label} · ${model.resolution}`}${period === 'forecast' ? ` · up to ${peakModelHorizon(model)}` : ''}` })));
        // Keep a now-ineligible selection visible so a date rollover cannot
        // silently turn an explicit choice into GFS.
        if (![...select.options].some(option => option.value === choices[period])) select.append(element('option', {
            value: choices[period], text: 'Selected model — date range unavailable', disabled: '',
        }));
        select.value = choices[period];
    };
    const unitSystem = (measurement = 'elevation') => units.resolveUnits(preference, embedded ? null : () => readPeakUnitSystem(document),
        measurement === 'freezing' ? 'elevation' : measurement);
    const format: WeatherFormat = (value, kind) => units.formatWeather(value, kind, unitSystem(kind));
    const unitSignature = () => ['elevation', 'temperature', 'precipitation', 'wind'].map(unitSystem).join('/');
    const updateHeaderLocation = () => {
        const target = aqiActive ? requestedSubject : subject;
        const atSummit = isSummit(target);
        headingText.textContent = atSummit ? 'Summit weather' : 'Location weather';
        selectedLocation.textContent = atSummit ? 'At the summit' : weatherLocationLabel(target);
        selectedLocation.title = atSummit ? summit.name : `Selected map location: ${weatherLocationLabel(target)}`;
    };
    const renderLabels = (week: PeakWeatherWeek) => {
        const first = week.days[0].date, last = week.days.at(-1)!.date;
        range.textContent = `${dateLabel(first, { month: 'short', day: 'numeric', ...(first.slice(0, 4) !== last.slice(0, 4) ? { year: 'numeric' } : {}) })} – ${dateLabel(last, { month: 'short', day: 'numeric', year: 'numeric' })}`;
        const interval = period === 'past' ? `${week.days.length} completed days · Today excluded`
            : week.days[0].date === mountainTime.localDate(zone, Date.now()) ? week.days.length === 1 ? 'Today' : `Today + ${week.days.length - 1} ${week.days.length === 2 ? 'day' : 'days'}` : `${week.days.length}-day forecast · Previous dates`;
        const atSummit = isSummit(subject);
        updateHeaderLocation();
        updatesNote.textContent = `${atSummit ? 'Summit' : 'Selected location'} local time. Next updates are estimates. Provider-wide availability may vary between servers.`;
        const elevationLabel = (elevation: number | null) => elevation === null
            ? embedded ? 'Model terrain elevation' : 'Terrain elevation'
            : units.formatElevation(elevation, unitSystem());
        const suffix = ` · ${interval}${zone.estimated ? ' · Estimated local time' : ''}`;
        // The map point label can wrap where the summit elevation fits.
        if (!mapHint.hidden) locationText.reserve([elevationLabel(summit.elevation) + suffix, elevationLabel(null) + suffix]);
        locationText.set(elevationLabel(subject.elevation) + suffix);
    };
    const updateLocationControls = () => {
        resetLocation.disabled = requestedSubject === summit && (pending || subject === summit);
        const retry = notice?.kind && requestedSubject !== subject;
        if (refresh.firstElementChild) refresh.firstElementChild.textContent = retry ? 'Retry' : 'Refresh';
        refresh.setAttribute('aria-label', `${retry ? 'Retry' : 'Refresh'} ${isSummit(requestedSubject) ? 'summit weather' : `weather for ${weatherLocationLabel(requestedSubject)}`}`);
    };
    const paintStatus = () => {
        updateLocationControls();
        const summaries = current?.days[period];
        const partialCount = summaries?.filter(day => day.partial).length || 0;
        const message = notice?.text || (summaries && !summaries.some(day => day.useful)
            ? `${period === 'forecast' ? 'Forecast' : 'Past weather'} is unavailable for this ${isSummit(subject) ? 'summit' : 'location'}. Try the other weather period.`
            : partialCount ? `${partialCount} ${partialCount === 1 ? 'day has' : 'days have'} incomplete hours.` : '');
        const model = current?.models[period], changedModel = model && model.id !== select.value;
        const retained = model && (changedModel || (notice && !pending));
        const showing = retained ? `Showing ${model.label} · ${model.resolution}.` : '';
        const feedback = pending && changedModel && requestedSubject === subject
            ? `Updating… ${showing}` : `${message}${showing ? ` ${showing}` : ''}`.trim();
        statusText.set(feedback);
        if (feedback) select.setAttribute('aria-describedby', status.id);
        else select.removeAttribute('aria-describedby');
        if (notice?.kind === 'rate-limit') status.dataset.kind = 'rate-limit';
        else delete status.dataset.kind;
    };
    const clearChart = (detail?: HTMLDetailsElement) => {
        for (const [owner, chart] of detail ? [[detail, hourlyCharts.get(detail)] as const] : hourlyCharts) {
            if (!chart) continue;
            if (owner.dataset.date) hourlyStates.set(owner.dataset.date, chart.snapshot());
            chart.dispose(); hourlyCharts.delete(owner);
        }
    };
    const renderHours = (day: PeakWeatherDaySummary, detail: HTMLDetailsElement, container: HTMLElement, state?: PeakHourlyState) => {
        if (!current || hourlyCharts.has(detail)) return;
        const date = detail.dataset.date;
        state ??= date ? hourlyStates.get(date) : undefined;
        const chart = createPeakHourlyChart({ container, day, samples: current.data[period].samples, zone, metric: state?.metric ?? hourlyMetric, format,
            referenceElevation: subject.elevation, referenceLabel: isSummit(subject) ? 'Summit' : 'Location',
            onMetric: metric => {
                hourlyMetric = metric;
                // Persist explicit choices only; mounting or redrawing a day
                // must not overwrite a newer choice from another open page.
                try { void settings.set({ [hourlyMetricKey]: metric }).catch(() => {}); } catch { /* Storage failure keeps the tabs usable. */ }
            }, state });
        hourlyCharts.set(detail, chart);
    };
    const expandedDates = (): string[] => [...days.querySelectorAll<HTMLDetailsElement>('details[open]')]
        .map(day => day.dataset.date).filter((date): date is string => Boolean(date));
    function renderResult(openDays = expandedDates()) {
        if (!current) return;
        const focused = days.contains(document.activeElement) && document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const focusedDate = focused?.closest<HTMLDetailsElement>('details')?.dataset.date;
        const focusSelector = focused?.matches('summary') ? 'summary' : focused?.matches('.bpb-week-chart') ? '.bpb-week-chart'
            : focused?.matches('.bpb-week-conditions') ? '.bpb-week-conditions' : focused?.matches('.bpb-week-info') ? '.bpb-week-info'
                : focused?.dataset.metric ? `[data-metric="${focused.dataset.metric}"]` : null;
        const summaries = current.days[period], forecast = period === 'forecast';
        const model = current.models[period], data = current.data[period];
        const forecastLabel = `${current.window.forecast.days.length}-day forecast`;
        (periodButtons[0].querySelector('.bpb-week-tab-label') || periodButtons[0]).textContent = forecastLabel;
        periodButtons[0].setAttribute('aria-label', forecastLabel); periodButtons[0].dataset.label = forecastLabel;
        const modelDetails = model === PEAK_BEST_MATCH
            ? 'Best Match. Open-Meteo automatic blend; source models vary.'
            : `${model.label}, ${model.resolution}.`;
        help.hidden = !summaries.some(day => day.useful); source.hidden = aqiActive;
        help.textContent = `Select a day for hourly ${forecast ? 'forecast' : 'weather'}. Rain/snow is water equivalent; wind is the daily maximum.`;
        renderLabels(current.window[period]);
        clearChart();
        // Keep per-day exploration bounded to the current combined window.
        const availableDates = new Set([...current.window.past.days, ...current.window.forecast.days].map(day => day.date));
        for (const date of hourlyStates.keys()) if (!availableDates.has(date)) hourlyStates.delete(date);
        days.replaceChildren();
        for (const day of help.hidden ? [] : forecast ? summaries : [...summaries].reverse()) {
            const date = day.window.date;
            const detail = element('details', { class: 'bpb-week-day', 'data-date': date });
            const summary = element('summary', {}, [
                element('span', { class: 'bpb-week-date' }, [element('strong', { text: forecast && date === mountainTime.localDate(zone, Date.now()) ? 'Today' : dateLabel(date, { weekday: 'short' }) }), element('span', { text: dateLabel(date, { month: 'short', day: 'numeric' }) })]),
                createWeatherIcon(day.condition.icon, { className: 'bpb-week-icon' }),
                element('span', { class: 'bpb-week-condition', text: forecast ? day.condition.label.replace('occurred', 'expected') : day.condition.label }),
                element('span', { class: 'bpb-week-temp' }, [
                    element('span', { class: 'bpb-week-low', text: `Low ${format(day.temperature.low, 'temperature')}` }),
                    document.createTextNode(' '), element('span', { class: 'bpb-week-high', text: `High ${format(day.temperature.high, 'temperature')}` }),
                ]),
                element('span', { class: 'bpb-week-metrics', text: `Rain/snow ${format(day.precipitation.total, 'precipitation')}${day.precipitation.total !== null && !day.precipitation.complete ? ' (partial)' : ''} · Max wind ${format(day.wind.high, 'wind')}` }),
                element('span', { class: 'bpb-week-chevron', 'aria-hidden': 'true', text: '⌄' }),
            ]);
            if (!day.useful || day.partial || (day.gust.high !== null && !day.gust.complete)) summary.append(element('span', { class: 'bpb-week-partial', text: day.useful ? 'Incomplete hours' : 'Data unavailable' }));
            const hourly = element('div', { class: 'bpb-week-hourly' });
            detail.append(summary, hourly);
            // Mount in the same update as native summary activation (including
            // Enter/Space), so the first expanded frame has usable content.
            summary.addEventListener('click', event => {
                if (!enabled() || lifecycle?.state !== 'active' || event.button > 0) return;
                event.preventDefault();
                const opening = !detail.open;
                detail.open = opening;
                if (opening) renderHours(day, detail, hourly);
                else clearChart(detail);
                summary.focus({ preventScroll: true });
                // Do not collapse another day or scroll to compensate: both
                // would move the surrounding page while anchoring only this row.
            });
            detail.addEventListener('toggle', () => {
                if (!enabled() || !detail.isConnected || lifecycle?.state !== 'active') return;
                if (!detail.open) { clearChart(detail); return; }
                renderHours(day, detail, hourly);
            });
            days.append(detail);
            if (openDays.includes(date)) { detail.open = true; renderHours(day, detail, hourly); }
        }
        if (focused && focusSelector) {
            const target = [...days.children].find((day): day is HTMLDetailsElement => day instanceof HTMLElement && day.dataset.date === focusedDate)?.querySelector<HTMLElement>(focusSelector);
            (target || periodButtons.find(button => button.dataset.period === period))?.focus({ preventScroll: true });
        }
        const loaded = `${mountainTime.localDate(zone, current.loadedAt)} ${mountainTime.formatClock(zone, current.loadedAt)} ${mountainTime.zoneLabel(zone, current.loadedAt)}`;
        sourceLocation.textContent = `${isSummit(subject) ? 'Summit' : 'Selected location'}: ${weatherLocationLabel(subject)}. Weather grid point: ${weatherLocationLabel(data.grid)}. Weather is calculated on a grid, so this point can differ from your location.${current.sharedGrid ? ' Model grids may differ.' : ''}`;
        sourceText.textContent = `${modelDetails} ${forecast ? 'Hourly forecast estimates.' : 'Model estimates, not station observations.'} ${isSummit(subject) ? 'Summit' : 'Selected location'} timezone: ${zone.timeZone || mountainTime.zoneLabel(zone, current.window[period].days[0].start)}${zone.estimated ? ' (longitude estimate)' : ''}. ${subject.elevation === null ? embedded ? 'Model terrain elevation' : 'Terrain elevation' : 'Temperature adjusted to'} ${data.grid.elevation.toFixed(0)} m. Loaded ${loaded}.${summaries.some(day => day.precipitation.allocationEstimated) ? ' Partial-hour rain/snow totals are estimated.' : ''}`;
        paintStatus();
        if (source.open) void loadUpdates();
    }
    const choosePeriod = (next: PeakWeatherPeriod | 'aqi') => {
        aqiActive = next === 'aqi';
        updateHeaderLocation();
        periodPanel.hidden = aqiActive; source.hidden = aqiActive || !current; refresh.hidden = aqiActive;
        airQuality.select(aqiActive);
        if (aqiActive) cancelUpdates();
        if (next !== 'aqi' && next !== period) {
            openDates.set(period, expandedDates());
            period = next;
            populateModels();
            if (current) renderResult(openDates.get(period) || []);
            else if (requestedWindow) renderLabels(requestedWindow[period]);
        }
        for (const button of periodButtons) {
            const active = button.dataset.period === (aqiActive ? 'aqi' : period);
            button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
        }
        periodPanel.setAttribute('aria-labelledby', `${ID}-${period}`);
        accuracy.hidden = period !== 'forecast';
    };
    periodButtons.forEach(button => button.addEventListener('click', () => choosePeriod(button.dataset.period as PeakWeatherPeriod | 'aqi')));
    periodTabs.addEventListener('keydown', event => {
        const index = event.target instanceof HTMLButtonElement ? periodButtons.indexOf(event.target) : -1;
        if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? periodButtons.length - 1
            : (index + (event.key === 'ArrowRight' ? 1 : -1) + periodButtons.length) % periodButtons.length;
        choosePeriod(periodButtons[next].dataset.period as PeakWeatherPeriod | 'aqi'); periodButtons[next].focus();
    });
    choosePeriod(period);
    populateModels();
    const cancel = () => { reads.cancel(); pending = false; card.setAttribute('aria-busy', 'false'); cooldown.refresh(); };
    async function load({ clear = false }: { clear?: boolean } = {}) {
        if (!readable() || pending || cooldown.active()) return;
        readGate.cancelWait();
        started = true; pending = true;
        const request = reads.start();
        card.setAttribute('aria-busy', 'true'); cooldown.refresh();
        const target = requestedSubject, targetZone = mountainTime.resolve(target.latitude, target.longitude)!;
        const changingLocation = target !== subject;
        notice = { text: changingLocation ? `Loading ${isSummit(target) ? 'summit weather' : weatherLocationLabel(target)}…`
            : current ? `Refreshing ${isSummit(target) ? 'summit' : 'location'} weather…` : `Loading ${isSummit(target) ? 'summit' : 'location'} weather…` }; paintStatus();
        try {
            const window = weatherPeakWindow(targetZone); requestedWindow = window;
            populateModels();
            if (!current) { subject = target; zone = targetZone; renderLabels(window[period]); }
            if (clear) { client.clear(); cancelUpdates(); updateClient.clear(); }
            const models = resolvePeakWeatherModels(target, window, choices);
            const response = await client.request(target, window, [...new Set(Object.values(models))], { signal: request.signal });
            if (!request.isCurrent() || lifecycle?.state !== 'active') return;
            // Short-range choices must not display sixteen empty future days.
            // Retain full-day expectations through their last useful day so
            // unavailable boundary hours remain labelled as incomplete.
            const data = { past: response.models[models.past.id], forecast: response.models[models.forecast.id] };
            const summaries = { past: summarizeWeatherWeek(data.past, window.past), forecast: summarizeWeatherWeek(data.forecast, window.forecast) };
            if (models.forecast.forecastDays < PEAK_FORECAST_DAYS) {
                const lastUseful = summaries.forecast.findLastIndex(day => day.useful);
                const count = lastUseful >= 0 ? lastUseful + 1 : Math.ceil(models.forecast.forecastDays);
                summaries.forecast = summaries.forecast.slice(0, count);
                window.forecast = { ...window.forecast, days: window.forecast.days.slice(0, count) };
            }
            if (!Object.values(summaries).some(list => list.some(day => day.useful))) throw new Error(`Weather is unavailable for this ${isSummit(target) ? 'summit' : 'location'}.`);
            subject = target; zone = targetZone;
            current = { subject, zone, window, data, models, sharedGrid: response.sharedGrid, days: summaries, loadedAt: Date.now() }; notice = null;
            if (subject === summit) summitResult = current;
            renderResult();
        } catch (error: unknown) {
            const failure = error as { name?: string; code?: string; retryAt?: number; message?: string } | null | undefined;
            if (!request.isCurrent() || lifecycle?.state !== 'active' || failure?.name === 'AbortError') return;
            if (failure?.code === 'rate-limit') { cooldown.set(failure.retryAt); if (failure.retryAt) embedded?.onRateLimit?.(failure.retryAt); }
            notice = { kind: failure?.code, text: `${changingLocation ? `Could not load ${isSummit(target) ? 'summit weather' : weatherLocationLabel(target)}. ` : ''}${failure?.message || 'Weather could not be loaded.'}${current ? '' : ' Use Refresh to try again.'}` }; paintStatus();
            if (source.open) void loadUpdates();
        } finally {
            if (request.finish()) { pending = false; card.setAttribute('aria-busy', 'false'); cooldown.refresh(); paintStatus(); }
        }
    }
    select.addEventListener('change', () => {
        if (cooldown.active()) { select.value = choices[period]; return; }
        if (!readable()) return;
        if (!eligiblePeakWeatherModels(requestedSubject, requestedWindow || weatherPeakWindow(zone), period).some(model => model.id === select.value)) return;
        choices[period] = select.value;
        // Separate keys avoid overwriting the other period's choice from a
        // concurrently open tab. Store only the allowlisted model identifier.
        try { void settings.set({ [modelKeys[period]]: select.value }).catch(() => {}); } catch { /* Storage failure keeps the page usable. */ }
        cancelUpdates(); cancel(); void load();
    });
    select.addEventListener('pointerdown', event => { if (cooldown.active()) event.preventDefault(); });
    select.addEventListener('keydown', event => {
        if (cooldown.active() && !['Tab', 'Escape'].includes(event.key) && !event.ctrlKey && !event.metaKey) event.preventDefault();
    });
    const chooseLocation = (next: WeatherSummit) => {
        if (!enabled() || lifecycle?.state !== 'active' || (next !== summit && cooldown.active())) return;
        card.dispatchEvent(new Event('bpb:reveal-card'));
        const sameLocation = (left: WeatherSummit, right: WeatherSummit) => left.latitude === right.latitude && left.longitude === right.longitude && left.elevation === right.elevation;
        if (sameLocation(next, requestedSubject) && (pending || (current && sameLocation(next, subject) && !notice?.kind))) return;
        if (next !== summit && requestedSubject === summit) summitChoices = { ...choices };
        if (next === summit && summitChoices) { Object.assign(choices, summitChoices); summitChoices = null; }
        cancelUpdates(); cancel(); requestedSubject = next; updateHeaderLocation(); airQuality.locationChanged();
        requestedWindow = weatherPeakWindow(mountainTime.resolve(next.latitude, next.longitude)!);
        for (const key of ['past', 'forecast'] as const) {
            if (!eligiblePeakWeatherModels(next, requestedWindow, key).some(model => model.id === choices[key])) choices[key] = 'gfs_global';
        }
        populateModels();
        if (next === summit && summitResult && (cooldown.active() || (summitResult.window.today === requestedWindow.today
            && Date.now() - summitResult.loadedAt < 5 * 60_000))) {
            current = summitResult; subject = summit; zone = summitResult.zone;
            notice = cooldown.active() ? { kind: 'rate-limit', text: 'Weather requests are temporarily limited. Showing summit weather. Try again after the cooldown.' } : null;
            requestedWindow = summitResult.window; renderResult();
        } else void load({ clear: next === summit });
    };
    if (!embedded) locationMenu = createWeatherLocationMenu({ enabled: () => enabled() && lifecycle?.state === 'active', canSelect: () => !cooldown.active(), onSelect: chooseLocation });
    resetLocation.addEventListener('click', () => chooseLocation(summit));
    const beginWhenVisible = () => {
        readGate.waitForViewport(() => { void load(); });
    };
    const visibility = () => {
        if (!readable()) {
            airQuality.suspend(); cooldown.suspend(); cancel(); cancelUpdates();
            readGate.cancelWait();
            return;
        }
        cooldown.resume(); airQuality.resume();
        if (pending || notice?.kind) return;
        const today = mountainTime.localDate(zone, Date.now());
        if (!started || !current || today !== current.window.today || Date.now() - current.loadedAt >= 5 * 60_000) beginWhenVisible();
    };
    refresh.addEventListener('click', () => { void load({ clear: true }); });
    const applyPreference = (next: SettingsData) => {
        const wasEnabled = !card.hidden && enabled();
        const previousUnits = unitSignature();
        preference = next; settingsReady = true;
        card.hidden = !enabled();
        if (row) row.hidden = card.hidden;
        locationMenu?.updateAvailability();
        if (!enabled()) {
            locationMenu?.close();
            airQuality.suspend(); cooldown.suspend(); cancel(); cancelUpdates(); clearChart();
            readGate.cancelWait();
        } else if (lifecycle?.state === 'active') {
            cooldown.resume(); airQuality.resume();
            if (!wasEnabled || previousUnits !== unitSignature()) renderResult();
        }
        readGate.refresh();
    };
    const unsubscribe = settings.subscribe(applyPreference);
    const stop = () => { airQuality.suspend(); locationMenu?.close(); cooldown.suspend(); cancel(); cancelUpdates(); clearChart(); readGate.cancelWait(); readGate.refresh(); };
    lifecycle = createPageLifecycle({ onSuspend: stop,
        onResume: () => { readGate.refresh(); if (readable()) { airQuality.resume(); cooldown.resume(); renderResult(); beginWhenVisible(); } },
        onDispose: () => { stop(); readGate.dispose(); airQuality.dispose(); locationMenu?.dispose(); cooldown.dispose(); unsubscribe(); if (!embedded) client.clear(); updateClient.clear(); },
    });
    // Resolve local choices before the first request, including a late sync
    // settings read/notification. Regional choices may not cover this summit.
    void (async () => {
        try {
            const saved = await settings.preferences([...Object.values(modelKeys), hourlyMetricKey]) as Record<string, unknown>;
            hourlyMetric = resolvePeakHourlyMetric(saved?.[hourlyMetricKey]);
            const window = weatherPeakWindow(zone);
            for (const key of ['past', 'forecast'] as const) {
                const value = saved?.[modelKeys[key]];
                if (typeof value === 'string' && eligiblePeakWeatherModels(subject, window, key).some(model => model.id === value)) choices[key] = value;
            }
        } catch { /* Use GFS and Conditions when local storage is unavailable. */ }
        if (lifecycle?.state === 'disposed') return;
        modelsReady = true; populateModels();
        if (settingsReady) applyPreference(preference);
    })();
    // A newer sync notification owns the preference if startup's read is late.
    settings.requireCurrent().then(next => { if (!settingsReady && lifecycle?.state !== 'disposed') applyPreference(next); }).catch(() => {});
    return { card, lifecycle,
        setActive(active: boolean) { hostActive = active; readGate.refresh(); },
    };
}
