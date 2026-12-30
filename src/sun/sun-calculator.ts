// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { mountainTime as MountainTime } from '../time/mountain-time.ts';
import type { MountainZone } from '../time/mountain-time.ts';
import { sunPosition as SunPosition } from './sun-position.ts';
import type { DayRelation, DaylightState, MoonVisibilitySelection, MoonVisibilityState } from './sun-position.ts';

export type SunCalculatorMode = 'peak' | 'gpx';

export interface SunCalculatorResult {
    readonly azimuthDeg: number;
    readonly directionLabel: string | null;
    readonly elevationDeg: number;
    readonly isAboveHorizon: boolean;
    readonly daylightState?: DaylightState | string;
    readonly sunriseMs?: number | null;
    readonly sunriseAzimuthDeg?: number | null;
    readonly sunriseDayRelation?: DayRelation | string | null;
    readonly solarNoonAzimuthDeg?: number | null;
    readonly sunsetMs?: number | null;
    readonly sunsetAzimuthDeg?: number | null;
    readonly sunsetDayRelation?: DayRelation | string | null;
    // The neighbouring cycle's event, when it falls inside this civil date.
    readonly priorSunsetMs?: number | null;
    readonly followingSunriseMs?: number | null;
    readonly moonAzimuthDeg?: number | null;
    readonly moonDirectionLabel?: string | null;
    readonly moonElevationDeg?: number | null;
    readonly moonPhaseIndex?: number | null;
    readonly moonPhaseLabel?: string | null;
    readonly moonIlluminationFraction?: number | null;
    readonly moonVisibilityState?: MoonVisibilityState | string | null;
    readonly moonVisibilitySelection?: MoonVisibilitySelection | string | null;
    readonly moonriseMs?: number | null;
    readonly moonriseAzimuthDeg?: number | null;
    readonly moonriseDayRelation?: DayRelation | string | null;
    readonly moonVisibleMidpointAzimuthDeg?: number | null;
    readonly moonsetMs?: number | null;
    readonly moonsetAzimuthDeg?: number | null;
    readonly moonsetDayRelation?: DayRelation | string | null;
}

export interface SunCalculatorState {
    readonly subject?: { readonly lat: number; readonly lon: number } | null;
    readonly zone?: MountainZone | null;
    readonly date?: string | null;
    readonly minute?: number | null;
    readonly dateSource?: string | null;
    readonly timeSource?: string | null;
    readonly contextLabel?: string | null;
    // A pointer preview: the collapsed ascent card shows this reading until the
    // pointer leaves.
    readonly preview?: boolean;
    // No point of this subject has a usable date.
    readonly noReadings?: boolean;
    readonly mapBearing?: number | null;
    readonly instant?: { readonly ms: number } | null;
    readonly result?: SunCalculatorResult | null;
    readonly unavailable?: string | null;
    readonly availability?: string | null;
}

export interface SunCalculatorOptions<
    FrameHandle = number,
    StatusHandle = ReturnType<typeof setTimeout>,
> {
    mount?: Element | null;
    mode?: SunCalculatorMode | string;
    onDateChange?: (date: string) => void;
    onMinuteChange?: (minute: number) => void;
    requestFrame?: (callback: () => void) => FrameHandle;
    cancelFrame?: (handle: FrameHandle) => void;
    statusDelayMs?: number;
    scheduleStatus?: (callback: () => void, delay: number) => StatusHandle;
    cancelStatus?: (handle: StatusHandle) => void;
}

export interface SunCalculator {
    readonly element: HTMLElement;
    readonly render: (state: SunCalculatorState | null | undefined) => void;
    readonly setSubject: (state: SunCalculatorState | null | undefined) => void;
    readonly setPreviewMinute: (minute: number | null | undefined) => void;
    readonly setMapBearing: (state: SunCalculatorState | null | undefined) => void;
    readonly setTheme: (theme?: string | null) => void;
    readonly setUnavailable: (
        message?: string | null,
        options?: SunUnavailableOptions,
    ) => void;
    readonly setPrompt: (message?: string | null) => void;
    readonly setExpanded: (expanded: boolean) => void;
    readonly dispose: () => void;
}

export interface SunUnavailableAction {
    readonly label: string;
    // While busy the action stays focusable and announces that it is unavailable.
    readonly busy?: boolean;
    readonly run: () => void;
}

export interface SunUnavailableOptions {
    expandable?: boolean;
    headerText?: string;
    // Shown below the message only in an expandable unavailable state.
    action?: SunUnavailableAction | null;
}

interface PendingCompass {
    bearing: number;
    sunAzimuth: number | null | undefined;
    moonAzimuth: number | null | undefined;
    sunriseAzimuthDeg: number | null | undefined;
    solarNoonAzimuthDeg: number | null | undefined;
    sunsetAzimuthDeg: number | null | undefined;
    moonriseAzimuthDeg: number | null | undefined;
    moonVisibleMidpointAzimuthDeg: number | null | undefined;
    moonsetAzimuthDeg: number | null | undefined;
}

type LayoutState = 'placeholder' | 'recoverable' | 'message';

let nextId = 1;

const isFiniteNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

const element = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text: string | null = null,
): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== null) node.textContent = text;
    return node;
};

const svgElement = <K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] =>
    document.createElementNS('http://www.w3.org/2000/svg', tag);

const sunIcon = (): SVGSVGElement => {
    const icon = svgElement('svg');
    icon.classList.add('bpb-sun-calculator__icon');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const circle = svgElement('circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '4');
    icon.append(circle);
    for (const [x1, y1, x2, y2] of [
        ['12', '1', '12', '4'], ['12', '20', '12', '23'],
        ['1', '12', '4', '12'], ['20', '12', '23', '12'],
        ['4.2', '4.2', '6.3', '6.3'], ['17.7', '17.7', '19.8', '19.8'],
        ['17.7', '6.3', '19.8', '4.2'], ['4.2', '19.8', '6.3', '17.7'],
    ]) {
        const ray = svgElement('line');
        ray.setAttribute('x1', x1);
        ray.setAttribute('y1', y1);
        ray.setAttribute('x2', x2);
        ray.setAttribute('y2', y2);
        icon.append(ray);
    }
    return icon;
};

const chevronIcon = (): SVGSVGElement => {
    const icon = svgElement('svg');
    icon.classList.add('bpb-sun-calculator__chevron');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    const line = svgElement('polyline');
    line.setAttribute('points', '3 6 8 11 13 6');
    icon.append(line);
    return icon;
};

const LAST_MINUTE = 1439;
const DEFAULT_HEADER = 'Sunrise and sunset unavailable';
const roundedDegrees = (value: number): string => `${Math.round(value)}°`;
const elevationText = (value: number): string =>
    `${roundedDegrees(Math.abs(value))} ${value >= 0 ? 'above' : 'below'} horizon`;
const MOON_PHASE_COUNT = 8;
const DAYLIGHT_ARC_RADIUS = 30;
const MOON_VISIBILITY_ARC_RADIUS = 19;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const compactDate = (date: string): string => {
    const [, month, day] = date.split('-').map(Number);
    return `${MONTHS[month - 1]} ${day}`;
};
const longDate = (date: string): string =>
    `${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}, ${compactDate(date)}, ${date.slice(0, 4)}`;
// The longitude fallback carries its own long description.
const shortZone = (zone: MountainZone, label: string): string =>
    zone.estimated ? label.split(',')[0] : label;

const compassPoint = (azimuth: number, radius: number) => {
    const radians = (SunPosition.normalizeDegrees(azimuth) - 90) * Math.PI / 180;
    return Object.freeze({
        x: 50 + radius * Math.cos(radians),
        y: 50 + radius * Math.sin(radians),
    });
};

function compassArc(
    startAzimuth: number | null | undefined,
    middleAzimuth: number | null | undefined,
    endAzimuth: number | null | undefined,
    radius: number,
) {
    if (!isFiniteNumber(startAzimuth) || !isFiniteNumber(middleAzimuth)
        || !isFiniteNumber(endAzimuth) || !isFiniteNumber(radius)) return null;
    const clockwiseSpan = SunPosition.normalizeDegrees(endAzimuth - startAzimuth);
    if (clockwiseSpan < 0.01 || clockwiseSpan > 359.99) return null;
    const clockwiseToMiddle = SunPosition.normalizeDegrees(middleAzimuth - startAzimuth);
    const clockwise = clockwiseToMiddle <= clockwiseSpan;
    const span = clockwise ? clockwiseSpan : 360 - clockwiseSpan;
    const start = compassPoint(startAzimuth, radius);
    const end = compassPoint(endAzimuth, radius);
    return `M ${start.x.toFixed(3)} ${start.y.toFixed(3)} A ${radius} ${radius} 0 ${span > 180 ? 1 : 0} ${clockwise ? 1 : 0} ${end.x.toFixed(3)} ${end.y.toFixed(3)}`;
}

const daylightArc = (result: PendingCompass | null | undefined) => compassArc(
    result?.sunriseAzimuthDeg,
    result?.solarNoonAzimuthDeg,
    result?.sunsetAzimuthDeg,
    DAYLIGHT_ARC_RADIUS,
);

const moonVisibilityArc = (result: PendingCompass | null | undefined) => compassArc(
    result?.moonriseAzimuthDeg,
    result?.moonVisibleMidpointAzimuthDeg,
    result?.moonsetAzimuthDeg,
    MOON_VISIBILITY_ARC_RADIUS,
);

function moonPositionDisplay(result: SunCalculatorResult) {
    const azimuth = result?.moonAzimuthDeg;
    const elevation = result?.moonElevationDeg;
    const direction = result?.moonDirectionLabel;
    if (!isFiniteNumber(azimuth) || !isFiniteNumber(elevation)
        || typeof direction !== 'string') return null;
    const directionText = `Moon ${roundedDegrees(azimuth)} ${direction}`;
    const elevationDescription = elevationText(elevation);
    return Object.freeze({
        direction: directionText,
        elevation: elevationDescription,
        isAboveHorizon: elevation >= 0,
        announcement: `${directionText}, ${elevationDescription}`,
    });
}

function moonPhaseDisplay(result: SunCalculatorResult) {
    const phaseIndex = result?.moonPhaseIndex;
    const fraction = result?.moonIlluminationFraction;
    const phaseLabel = result?.moonPhaseLabel;
    if (typeof phaseIndex !== 'number' || !Number.isInteger(phaseIndex)
        || phaseIndex < 0 || phaseIndex >= MOON_PHASE_COUNT
        || typeof phaseLabel !== 'string'
        || !isFiniteNumber(fraction) || fraction < 0 || fraction > 1) return null;
    const percent = `${Math.round(fraction * 100)}%`;
    return Object.freeze({
        path: moonLitPath(fraction, phaseIndex < MOON_PHASE_COUNT / 2),
        label: phaseLabel,
        percent,
        announcement: `${phaseLabel}, ${percent} illuminated`,
    });
}

// The lit part of a disc of radius 8: one limb plus the terminator's ellipse.
function moonLitPath(fraction: number, waxing: boolean): string {
    const terminator = (8 * Math.abs(1 - 2 * fraction)).toFixed(2);
    return `M0 -8A8 8 0 0 ${waxing ? 1 : 0} 0 8A${terminator} 8 0 0 ${(fraction > 0.5) === waxing ? 1 : 0} 0 -8Z`;
}

function eventDisplay(
    zone: MountainZone,
    ms: number | null | undefined,
    dayRelation: string | null | undefined,
) {
    const clock = MountainTime.formatClock(zone, ms);
    const label = MountainTime.zoneLabel(zone, ms);
    const date = MountainTime.localDate(zone, ms);
    const minute = MountainTime.localMinute(zone, ms);
    if (!clock || !label || !date || minute === null || !isFiniteNumber(ms)) return null;
    const before = dayRelation === 'previous-day' || dayRelation === 'earlier-day';
    const after = dayRelation === 'next-day' || dayRelation === 'later-day';
    return Object.freeze({
        ms,
        clock,
        label,
        dayNote: dayRelation === 'previous-day' ? 'previous day'
            : dayRelation === 'next-day' ? 'next day'
                : before || after ? compactDate(date) : '',
        // Place on the shown day's line; an event outside it sits at that end.
        position: before ? 0 : after ? 100 : minute / LAST_MINUTE * 100,
    });
}

function sunEvents(zone: MountainZone, result: SunCalculatorResult) {
    if (result.daylightState !== 'ordinary') return null;
    const sunrise = eventDisplay(zone, result.sunriseMs, result.sunriseDayRelation);
    const sunset = eventDisplay(zone, result.sunsetMs, result.sunsetDayRelation);
    if (!sunrise || !sunset) return null;
    const note = (event: { dayNote: string }) => event.dayNote ? ` (${event.dayNote})` : '';
    const text = sunrise.label === sunset.label
        ? `Level-horizon sunrise ${sunrise.clock}${note(sunrise)} · sunset ${sunset.clock}${note(sunset)} (${sunset.label})`
        : `Level-horizon sunrise ${sunrise.clock} ${sunrise.label}${note(sunrise)} · sunset ${sunset.clock} ${sunset.label}${note(sunset)}`;
    return Object.freeze({ sunrise, sunset, text });
}
type SunEventsDisplay = NonNullable<ReturnType<typeof sunEvents>>;

// The line's ends follow the browser's clock style, like every other time here.
const midnightLabel = (): string => {
    try {
        return new Intl.DateTimeFormat([], { hour: 'numeric', timeZone: 'UTC' }).format(0);
    } catch {
        return '12 AM';
    }
};
const noteText = (zone: string): string => `Times in ${zone}, flat horizon. Terrain may hide the Sun.`;
const daylightMessage = (state: string | undefined): string =>
    state === 'polar-day' ? 'Sun stays up all day'
        : state === 'polar-night' ? 'Sun stays down all day' : DEFAULT_HEADER;

export function createSunCalculator<
    FrameHandle = number,
    StatusHandle = ReturnType<typeof setTimeout>,
>(options: SunCalculatorOptions<FrameHandle, StatusHandle> = {}): SunCalculator | null {
    const {
        mount,
        mode,
        onDateChange = () => {},
        onMinuteChange = () => {},
        requestFrame = (callback => requestAnimationFrame(callback)) as (callback: () => void) => FrameHandle,
        cancelFrame = (handle => cancelAnimationFrame(handle as unknown as number)) as (handle: FrameHandle) => void,
        statusDelayMs = 160,
        scheduleStatus = ((callback, delay) => setTimeout(callback, delay)) as (callback: () => void, delay: number) => StatusHandle,
        cancelStatus = (handle => clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)) as (handle: StatusHandle) => void,
    } = options;

    if (!(mount instanceof Element) || (mode !== 'peak' && mode !== 'gpx')) return null;

    const id = `bpb-sun-panel-${nextId++}`;
    const root = element('section', `bpb-sun-calculator bpb-sun-calculator--${mode}`);
    root.dataset.theme = 'light';

    const toggle = element('button', 'bpb-sun-calculator__toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', id);
    const icon = sunIcon();
    const title = element('span', 'bpb-sun-calculator__title', 'Sun & Moon');
    const chevron = chevronIcon();

    // Collapsed: sunrise and sunset, or why they are missing.
    const headerEvents = element('span', 'bpb-sun-calculator__header-events');
    const headerDate = element('span', 'bpb-sun-calculator__header-date');
    const headerMessage = element('span', 'bpb-sun-calculator__header-message');
    const headerTimes = ['Rise', 'Set'].map(short => {
        const name = `Sun${short.toLowerCase()}`;
        const item = element('span', 'bpb-sun-calculator__header-event');
        const time = element('span', 'bpb-sun-calculator__header-time');
        const note = element('span', 'bpb-sun-calculator__header-note');
        // The width decides which of the two labels is shown.
        item.append(element('span', 'bpb-sun-calculator__header-long', name),
            element('span', 'bpb-sun-calculator__header-short', short), ' ', time, note);
        return { item, time, note, name };
    });
    const headerZone = element('span', 'bpb-sun-calculator__header-zone');
    headerEvents.append(headerDate, ...headerTimes.map(({ item }) => item), headerZone, headerMessage);
    toggle.append(icon, title, headerEvents);
    // The hovered chart point's reading takes the same row while collapsed.
    const summary = mode === 'gpx' ? element('span', 'bpb-sun-calculator__summary') : null;
    const summaryContext = element('span', 'bpb-sun-calculator__summary-context');
    const summaryPosition = element('span');
    const summaryUnit = element('span', 'bpb-sun-calculator__summary-unit');
    if (summary) {
        summary.append(summaryContext, summaryPosition, summaryUnit);
        toggle.append(summary);
    }
    toggle.append(chevron);
    let previewing = false;

    const setHeader = (
        events: SunEventsDisplay | null,
        { text = DEFAULT_HEADER, date = '', zone = '' } = {},
    ) => {
        headerDate.textContent = events ? date : '';
        headerZone.textContent = events ? zone : '';
        headerMessage.hidden = Boolean(events);
        headerMessage.textContent = events ? '' : text;
        headerTimes.forEach(({ item, time, note, name }, index) => {
            const event = index === 0 ? events?.sunrise : events?.sunset;
            item.hidden = !event;
            time.textContent = event?.clock ?? '';
            note.textContent = event?.dayNote ? ` ${event.dayNote}` : '';
            if (event) item.title = `${name} ${event.clock}${event.dayNote ? ` (${event.dayNote})` : ''} (${event.label}), level horizon`;
            else item.removeAttribute('title');
        });
        // Extra words, a long clock ("05:30 a.m.") or a long zone need the second
        // row sooner. A hovered point keeps the row its subject already has.
        if (!previewing) root.toggleAttribute('data-long-header', Boolean(events
            && (date || events.sunrise.dayNote || events.sunset.dayNote || zone.length > 4
                || Math.max(events.sunrise.clock.length, events.sunset.clock.length) > 8)));
    };

    const panel = element('div', 'bpb-sun-calculator__panel');
    panel.id = id;
    panel.hidden = true;
    const layout = element('div', 'bpb-sun-calculator__layout');

    const when = element('div', 'bpb-sun-calculator__when');
    const dateInput = mode === 'peak' ? element('input', 'bpb-sun-calculator__date') : null;
    const dateValue = dateInput ?? element('output', 'bpb-sun-calculator__date-value');
    const context = element('span', 'bpb-sun-calculator__context');
    if (dateInput) {
        dateInput.type = 'date';
        dateInput.setAttribute('aria-label', 'Date');
        when.append(dateInput);
    } else when.append(dateValue, context);

    const compass = element('div', 'bpb-sun-calculator__compass');
    compass.setAttribute('aria-hidden', 'true');
    const compassRing = element('div', 'bpb-sun-calculator__compass-ring');
    const arcLayer = (name: string) => {
        const range = svgElement('svg');
        range.classList.add(`bpb-sun-calculator__${name}-range`);
        range.setAttribute('viewBox', '0 0 100 100');
        range.toggleAttribute('hidden', true);
        const path = svgElement('path');
        path.classList.add(`bpb-sun-calculator__${name}-path`);
        range.append(path);
        return { range, path };
    };
    const { range: daylightRange, path: daylightPath } = arcLayer('daylight');
    const { range: moonVisibilityRange, path: moonVisibilityPath } = arcLayer('moon-visibility');
    compassRing.append(daylightRange, moonVisibilityRange);
    const center = element('span', 'bpb-sun-calculator__compass-center');
    const moonMarker = element('span', 'bpb-sun-calculator__moon-marker');
    moonMarker.hidden = true;
    moonMarker.append(element('span', 'bpb-sun-calculator__moon-marker-disc'));
    const sun = element('span', 'bpb-sun-calculator__sun');
    sun.append(element('span', 'bpb-sun-calculator__sun-disc'));
    const cardinals = new Map<number, { cardinal: HTMLSpanElement; label: HTMLSpanElement }>();
    for (const [labelText, azimuth] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]] as const) {
        const cardinal = element('span', 'bpb-sun-calculator__cardinal');
        const cardinalLabel = element('span', 'bpb-sun-calculator__cardinal-label', labelText);
        cardinal.dataset.azimuth = String(azimuth);
        cardinal.append(cardinalLabel);
        cardinals.set(azimuth, { cardinal, label: cardinalLabel });
        compassRing.append(cardinal);
    }
    compassRing.append(moonMarker, sun, center);
    compass.append(compassRing);

    const reading = element('div', 'bpb-sun-calculator__reading');
    const bodyKey = (name: string) => {
        const key = element('span', `bpb-sun-calculator__key bpb-sun-calculator__key--${name}`);
        key.setAttribute('aria-hidden', 'true');
        return key;
    };
    const sunFact = element('div', 'bpb-sun-calculator__body');
    const direction = element('strong', 'bpb-sun-calculator__direction');
    const elevationFact = element('span', 'bpb-sun-calculator__elevation');
    sunFact.append(bodyKey('sun'), direction, ' ', elevationFact);
    const moonFact = element('div', 'bpb-sun-calculator__body bpb-sun-calculator__moon');
    const moonDirection = element('strong', 'bpb-sun-calculator__moon-direction');
    const moonElevation = element('span', 'bpb-sun-calculator__moon-elevation');
    const moonPhase = element('span', 'bpb-sun-calculator__moon-phase');
    const moonIcon = svgElement('svg');
    moonIcon.classList.add('bpb-sun-calculator__moon-icon');
    moonIcon.setAttribute('viewBox', '-10 -10 20 20');
    moonIcon.setAttribute('aria-hidden', 'true');
    const moonIconDisc = svgElement('circle');
    moonIconDisc.setAttribute('r', '8.5');
    const moonIconLit = svgElement('path');
    moonIcon.append(moonIconDisc, moonIconLit);
    const moonName = element('span', 'bpb-sun-calculator__moon-name');
    const moonIllumination = element('span', 'bpb-sun-calculator__moon-illumination');
    const moonLitWord = element('span', 'bpb-sun-calculator__moon-lit', ' lit');
    moonPhase.append(moonIcon, moonName, ' ', moonIllumination, moonLitWord);
    moonFact.append(bodyKey('moon'), moonDirection, ' ', moonElevation, ' ', moonPhase);
    reading.append(sunFact, moonFact);

    // One line for the whole mountain-local day: daylight, sunrise, sunset and
    // the time slider share it.
    const day = element('div', 'bpb-sun-calculator__day');
    const eventsText = element('span', 'bpb-sun-calculator__events-text');
    const decorative = (className: string) => {
        const node = element('span', className);
        node.setAttribute('aria-hidden', 'true');
        return node;
    };
    const eventFlag = (name: string) => {
        const flag = decorative(`bpb-sun-calculator__event bpb-sun-calculator__event--${name}`);
        const label = element('span', 'bpb-sun-calculator__event-label');
        const time = element('strong', 'bpb-sun-calculator__event-time');
        flag.append(label, ' ', time);
        const tick = decorative('bpb-sun-calculator__event-tick');
        return { flag, label, time, tick };
    };
    const sunrise = eventFlag('sunrise');
    const sunset = eventFlag('sunset');
    const dayLine = decorative('bpb-sun-calculator__day-line');
    const daylight = ['early', 'main', 'late'].map(name =>
        decorative(`bpb-sun-calculator__daylight bpb-sun-calculator__daylight--${name}`));
    const slider = element('input', 'bpb-sun-calculator__time');
    slider.type = 'range';
    slider.min = '0';
    slider.max = String(LAST_MINUTE);
    slider.step = '1';
    slider.id = `${id}-time`;
    slider.setAttribute('aria-label', 'Mountain time');
    const timeValue = element('output', 'bpb-sun-calculator__clock');
    timeValue.htmlFor = slider.id;
    const dayStart = decorative('bpb-sun-calculator__hour bpb-sun-calculator__hour--start');
    const dayEnd = decorative('bpb-sun-calculator__hour bpb-sun-calculator__hour--end');
    const midnight = midnightLabel();
    dayStart.textContent = midnight;
    dayEnd.textContent = midnight;
    day.append(eventsText, sunrise.flag, sunset.flag, dayLine, ...daylight, sunrise.tick, sunset.tick,
        slider, timeValue, dayStart, dayEnd);

    const limitation = element('p', 'bpb-sun-calculator__limitation');
    const message = element('div', 'bpb-sun-calculator__message');
    message.hidden = true;
    const empty = element('p', 'bpb-sun-calculator__empty');
    const emptyAction = element('button', 'bpb-sun-calculator__action');
    emptyAction.type = 'button';
    emptyAction.hidden = true;
    message.append(empty, emptyAction);
    let runEmptyAction: (() => void) | null = null;
    // A busy action keeps focus; a hidden one hands it to the disclosure.
    const setEmptyAction = (action: SunUnavailableAction | null) => {
        const focused = emptyAction.ownerDocument.activeElement === emptyAction;
        runEmptyAction = action && !action.busy ? action.run : null;
        emptyAction.hidden = !action;
        emptyAction.textContent = action?.label ?? '';
        if (action?.busy) emptyAction.setAttribute('aria-disabled', 'true');
        else emptyAction.removeAttribute('aria-disabled');
        if (focused && !action) toggle.focus({ preventScroll: true });
    };
    const onEmptyAction = () => runEmptyAction?.();
    emptyAction.addEventListener('click', onEmptyAction);
    const status = element('div', 'bpb-sun-calculator__status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    layout.append(when, compass, reading, day, limitation, message);
    panel.append(layout, status);
    root.append(toggle, panel);
    mount.append(root);

    let disposed = false;
    let frameHandle: FrameHandle | null = null;
    let framePending = false;
    let pendingCompass: PendingCompass | null = null;
    let previewFrameHandle: FrameHandle | null = null;
    let previewFramePending = false;
    let pendingMinute: number | null = null;
    let unboundedBearing: number | null = null;
    let unboundedSunAzimuth: number | null = null;
    let unboundedMoonAzimuth: number | null = null;
    let statusTimer: StatusHandle | null = null;
    let announcedText = '';
    let appliedInitialExpansion = false;

    const setSliderMinute = (minute: number) => {
        slider.value = String(minute);
        const position = minute / LAST_MINUTE * 100;
        day.style.setProperty('--bpb-sun-now', position.toFixed(3));
        // The midnight labels share the clock's row, so they yield to it.
        dayStart.hidden = position < 25;
        dayEnd.hidden = position > 75;
    };
    const setClock = (text: string, zoneText = '') => {
        timeValue.textContent = zoneText ? `${text} ${zoneText}` : text;
        timeValue.toggleAttribute('data-zone', Boolean(zoneText));
    };
    const setDaylight = (node: HTMLElement, from: number, to: number) => {
        node.hidden = !(to > from);
        if (node.hidden) return;
        // The line runs 10px past midnight at both ends, under the thumb.
        const before = from <= 0 ? 10 : 0, after = to >= 100 ? 10 : 0;
        node.style.left = `calc(${from.toFixed(3)}% - ${before}px)`;
        node.style.width = `calc(${(to - from).toFixed(3)}% + ${before + after}px)`;
    };
    // `text` is the spoken sentence beside the flags, or the visible message
    // when the day has no sunrise and sunset.
    const setDay = (
        events: SunEventsDisplay | null,
        text = '',
        { early = 0, late = 100, allDay = false } = {},
    ) => {
        eventsText.textContent = text;
        day.toggleAttribute('data-message', !events);
        for (const [flag, event, name] of [
            [sunrise, events?.sunrise, 'Sunrise'], [sunset, events?.sunset, 'Sunset'],
        ] as const) {
            flag.flag.hidden = !event;
            flag.tick.hidden = !event || event.position <= 0 || event.position >= 100;
            // The note below names the sunset's zone; say so if sunrise differs.
            const zoneText = event && events && event.label !== events.sunset.label ? event.label : '';
            flag.label.textContent = event ? [name, event.dayNote, zoneText].filter(Boolean).join(' · ') : '';
            flag.time.textContent = event?.clock ?? '';
        }
        day.style.setProperty('--bpb-sun-rise', String(events?.sunrise.position ?? 0));
        day.style.setProperty('--bpb-sun-set', String(events?.sunset.position ?? 100));
        setDaylight(daylight[0], 0, events ? early : 0);
        setDaylight(daylight[1], events?.sunrise.position ?? 0, events?.sunset.position ?? (allDay ? 100 : 0));
        setDaylight(daylight[2], events ? late : 100, 100);
    };

    const applyCompass = () => {
        framePending = false;
        frameHandle = null;
        const next = pendingCompass;
        pendingCompass = null;
        if (!next || disposed) return;
        const normalizedBearing = SunPosition.normalizeDegrees(next.bearing);
        if (unboundedBearing === null) unboundedBearing = normalizedBearing;
        else {
            const current = SunPosition.normalizeDegrees(unboundedBearing);
            const delta = ((normalizedBearing - current + 540) % 360) - 180;
            unboundedBearing += delta;
        }
        for (const [worldAzimuth, { cardinal, label }] of cardinals) {
            const angle = worldAzimuth - unboundedBearing;
            cardinal.style.transform = `rotate(${angle}deg)`;
            label.style.transform = `translateX(-50%) rotate(${-angle}deg)`;
        }
        const arc = daylightArc(next);
        daylightRange.toggleAttribute('hidden', !arc);
        if (arc) {
            daylightPath.setAttribute('d', arc);
            daylightRange.style.transform = `rotate(${-unboundedBearing}deg)`;
        }
        const moonArc = moonVisibilityArc(next);
        moonVisibilityRange.toggleAttribute('hidden', !moonArc);
        if (moonArc) {
            moonVisibilityPath.setAttribute('d', moonArc);
            moonVisibilityRange.style.transform = `rotate(${-unboundedBearing}deg)`;
        }
        const sunAzimuth = next.sunAzimuth;
        sun.hidden = !isFiniteNumber(sunAzimuth);
        if (isFiniteNumber(sunAzimuth)) {
            const normalizedAzimuth = SunPosition.normalizeDegrees(sunAzimuth);
            if (unboundedSunAzimuth === null) unboundedSunAzimuth = normalizedAzimuth;
            else {
                const current = SunPosition.normalizeDegrees(unboundedSunAzimuth);
                const delta = ((normalizedAzimuth - current + 540) % 360) - 180;
                unboundedSunAzimuth += delta;
            }
            const angle = unboundedSunAzimuth - unboundedBearing;
            sun.style.transform = `rotate(${angle}deg)`;
        }
        const moonAzimuth = next.moonAzimuth;
        moonMarker.hidden = !isFiniteNumber(moonAzimuth);
        if (!isFiniteNumber(moonAzimuth)) unboundedMoonAzimuth = null;
        else {
            const normalizedAzimuth = SunPosition.normalizeDegrees(moonAzimuth);
            if (unboundedMoonAzimuth === null) unboundedMoonAzimuth = normalizedAzimuth;
            else {
                const current = SunPosition.normalizeDegrees(unboundedMoonAzimuth);
                const delta = ((normalizedAzimuth - current + 540) % 360) - 180;
                unboundedMoonAzimuth += delta;
            }
            const angle = unboundedMoonAzimuth - unboundedBearing;
            moonMarker.style.transform = `rotate(${angle}deg)`;
        }
    };

    const scheduleCompass = (state: SunCalculatorState | null | undefined) => {
        pendingCompass = {
            bearing: isFiniteNumber(state?.mapBearing) ? state.mapBearing : 0,
            sunAzimuth: state?.result?.azimuthDeg,
            moonAzimuth: state?.result?.moonAzimuthDeg,
            sunriseAzimuthDeg: state?.result?.sunriseAzimuthDeg,
            solarNoonAzimuthDeg: state?.result?.solarNoonAzimuthDeg,
            sunsetAzimuthDeg: state?.result?.sunsetAzimuthDeg,
            moonriseAzimuthDeg: state?.result?.moonriseAzimuthDeg,
            moonVisibleMidpointAzimuthDeg: state?.result?.moonVisibleMidpointAzimuthDeg,
            moonsetAzimuthDeg: state?.result?.moonsetAzimuthDeg,
        };
        if (frameHandle !== null || framePending) return;
        framePending = true;
        const handle = requestFrame(applyCompass);
        if (framePending) {
            framePending = false;
            frameHandle = handle;
        }
    };

    const announce = (text: string) => {
        if (statusTimer !== null) {
            cancelStatus(statusTimer);
            statusTimer = null;
        }
        if (text === announcedText) return;
        statusTimer = scheduleStatus(() => {
            statusTimer = null;
            if (disposed) return;
            announcedText = text;
            status.textContent = text;
        }, statusDelayMs);
    };

    const clearReading = () => {
        direction.textContent = '';
        elevationFact.textContent = '';
        moonDirection.textContent = '';
        moonElevation.textContent = '';
        moonIcon.toggleAttribute('hidden', true);
        moonName.textContent = '';
        moonIllumination.textContent = '';
        moonLitWord.hidden = true;
        summaryContext.textContent = '';
        summaryPosition.textContent = '';
        summaryUnit.textContent = '';
        // Hidden with the readings, but its lines keep their space.
        limitation.textContent ||= noteText('PST');
        for (const name of ['preview', 'horizon', 'moonHorizon', 'daylight', 'moonPhase',
            'moonVisibility', 'moonVisibilitySelection']) delete root.dataset[name];
        setDay(null);
    };
    const setExpanded = (expanded: boolean) => {
        if (toggle.disabled) return;
        toggle.setAttribute('aria-expanded', String(expanded));
        panel.hidden = !expanded;
    };
    const applyInitialExpansion = () => {
        if (appliedInitialExpansion) return;
        appliedInitialExpansion = true;
        if (mode === 'peak') setExpanded(true);
    };

    // Every state but `message` keeps the populated layout in flow, so a chart
    // hover, a retry or a failed date cannot resize the card.
    const setLayoutState = (state: LayoutState | null, text = '') => {
        if (state) root.dataset.layoutState = state;
        else delete root.dataset.layoutState;
        message.hidden = !state;
        empty.textContent = text;
    };

    const showUnavailable = (
        messageText?: string | null,
        { expandable = false, headerText = DEFAULT_HEADER, action = null }: SunUnavailableOptions = {},
    ) => {
        const text = messageText || 'Sun position is unavailable.';
        setHeader(null, { text: headerText });
        setLayoutState('placeholder', text);
        setEmptyAction(expandable ? action : null);
        clearReading();
        if (dateInput) {
            dateInput.value = '';
            dateInput.disabled = true;
        } else dateValue.textContent = '';
        context.textContent = '';
        when.removeAttribute('title');
        setClock('');
        toggle.disabled = !expandable;
        if (!expandable) {
            toggle.setAttribute('aria-expanded', 'false');
            panel.hidden = true;
        }
        slider.disabled = true;
        slider.removeAttribute('aria-valuetext');
        scheduleCompass(null);
        announce(text);
    };

    const showRecoverable = (
        state: SunCalculatorState,
        text = 'Sun position is unavailable for this date and time.',
    ) => {
        setHeader(null);
        toggle.disabled = false;
        applyInitialExpansion();
        setLayoutState('recoverable', text);
        setEmptyAction(null);
        clearReading();
        const dateText = typeof state?.date === 'string' ? state.date : null;
        const minute = state?.minute;
        const hasMinute = validMinute(minute);
        if (dateInput) {
            dateInput.disabled = dateText === null;
            dateInput.value = dateText ?? '';
        } else dateValue.textContent = dateText ? longDate(dateText) : '';
        setContext(state);
        slider.disabled = dateText === null || !hasMinute;
        slider.removeAttribute('aria-valuetext');
        if (hasMinute) {
            setSliderMinute(minute);
            const instantMs = state?.instant?.ms;
            const instantZone = isFiniteNumber(instantMs) ? state?.zone : null;
            const clock = instantZone ? MountainTime.formatClock(instantZone, instantMs) : null;
            const label = instantZone ? MountainTime.zoneLabel(instantZone, instantMs) : null;
            const clockText = clock || MountainTime.formatCivilClock(minute) || '';
            setClock(clockText);
            if (clockText) slider.setAttribute('aria-valuetext', clock && label ? `${clock} ${label}` : clockText);
        } else setClock('');
        scheduleCompass(null);
        announce(text);
    };
    const setContext = (state: SunCalculatorState) => {
        if (mode === 'peak') return;
        const recorded = state.timeSource?.startsWith('Recorded') ?? false;
        context.textContent = state.timeSource
            ? `${state.contextLabel || 'Selected point'} · ${recorded ? 'recorded' : 'preview'} time` : '';
        const sources = [state.dateSource, state.timeSource].filter(Boolean).join(' · ');
        if (sources) when.title = sources;
        else when.removeAttribute('title');
    };

    const render = (state: SunCalculatorState | null | undefined) => {
        if (disposed) return;
        previewing = mode === 'gpx' && state?.preview === true;
        if (!state?.result || !state.zone || !state.date
            || typeof state.minute !== 'number' || !Number.isInteger(state.minute)) {
            if (state?.availability === 'recoverable' && state?.subject && state?.zone) {
                showRecoverable(state, state.unavailable ?? undefined);
            } else {
                showUnavailable(state?.unavailable, { expandable: mode === 'gpx' });
                // A track that never has a usable date needs no room for a
                // reading. Any other keeps it: hovering can alternate.
                if (state?.availability === 'prompt' && state.noReadings) {
                    setLayoutState('message', empty.textContent ?? '');
                }
            }
            return;
        }
        const instantMs = state.instant?.ms;
        if (!isFiniteNumber(instantMs)) {
            showRecoverable(state, 'Sun position is unavailable for this date and time.');
            return;
        }
        const clock = MountainTime.formatClock(state.zone, instantMs);
        const label = MountainTime.zoneLabel(state.zone, instantMs);
        if (!clock || !label) {
            showRecoverable(state, 'Sun position is unavailable for this date and time.');
            return;
        }

        const { result, zone } = state;
        toggle.disabled = false;
        applyInitialExpansion();
        setLayoutState(null);
        setEmptyAction(null);
        slider.disabled = false;
        setSliderMinute(state.minute);
        slider.setAttribute('aria-valuetext', `${clock} ${label}`);
        if (dateInput) {
            dateInput.disabled = false;
            dateInput.value = state.date;
        } else dateValue.textContent = longDate(state.date);
        setContext(state);

        const directionText = `Sun ${roundedDegrees(result.azimuthDeg)} ${result.directionLabel}`;
        const elevation = elevationText(result.elevationDeg);
        root.dataset.horizon = result.isAboveHorizon ? 'above' : 'below';
        root.dataset.daylight = result.daylightState;
        if (previewing) root.dataset.preview = 'true';
        else delete root.dataset.preview;
        direction.textContent = directionText;
        elevationFact.textContent = elevation;
        summaryContext.textContent = `${compactDate(state.date)} · ${state.contextLabel || 'Selected point'} · `;
        const unit = ' horizon';
        summaryPosition.textContent = `${directionText} · ${elevation.slice(0, -unit.length)}`;
        summaryUnit.textContent = unit;

        const moonPosition = moonPositionDisplay(result);
        const phase = moonPhaseDisplay(result);
        moonDirection.textContent = moonPosition?.direction ?? 'Moon position unavailable';
        moonElevation.textContent = moonPosition?.elevation ?? '';
        root.dataset.moonHorizon = moonPosition && !moonPosition.isAboveHorizon ? 'below' : 'above';
        moonIcon.toggleAttribute('hidden', !phase);
        moonIconLit.setAttribute('d', phase?.path ?? '');
        moonName.textContent = phase?.label ?? 'Phase unavailable';
        moonIllumination.textContent = phase?.percent ?? '';
        moonLitWord.hidden = !phase;
        if (phase) root.dataset.moonPhase = String(result.moonPhaseIndex);
        else delete root.dataset.moonPhase;
        root.dataset.moonVisibility = result.moonVisibilityState || 'unavailable';
        root.dataset.moonVisibilitySelection = result.moonVisibilitySelection || 'unavailable';

        // The note names the zone of the sunrise and sunset beside it. A selected
        // time on the other side of a clock change carries its own.
        const events = sunEvents(zone, result);
        const noon = MountainTime.civilToInstant(zone, state.date, 12 * 60);
        const dayLabel = events?.sunset.label ?? MountainTime.zoneLabel(zone, noon?.ms) ?? label;
        const dayZone = shortZone(zone, dayLabel);
        setClock(clock, label === dayLabel ? '' : shortZone(zone, label));
        limitation.textContent = noteText(`${dayZone}${zone.estimated ? ' (estimated)' : ''}`);
        const dayText = events?.text ?? daylightMessage(result.daylightState);
        const minuteOf = (ms: number | null | undefined) =>
            isFiniteNumber(ms) ? MountainTime.localMinute(zone, ms) : null;
        const early = minuteOf(result.priorSunsetMs);
        const late = minuteOf(result.followingSunriseMs);
        setDay(events, dayText, {
            early: early === null ? 0 : early / LAST_MINUTE * 100,
            late: late === null ? 100 : late / LAST_MINUTE * 100,
            allDay: result.daylightState === 'polar-day',
        });
        setHeader(events, {
            text: dayText,
            date: mode === 'peak' && state.date !== MountainTime.localDate(zone, Date.now())
                ? compactDate(state.date) : '',
            zone: dayZone,
        });
        scheduleCompass(state);
        announce(`${mode === 'gpx' ? summaryContext.textContent : ''}${directionText} · ${elevation}. ${
            moonPosition?.announcement || 'Moon position unavailable'}. ${
            phase?.announcement || 'Moon phase unavailable'}. ${dayText}`);
    };
    const onToggle = () => setExpanded(toggle.getAttribute('aria-expanded') !== 'true');
    const onDateInput = () => {
        if (dateInput) onDateChange(dateInput.value);
    };
    const applyPreviewMinute = () => {
        previewFramePending = false;
        previewFrameHandle = null;
        const minute = pendingMinute;
        pendingMinute = null;
        if (disposed || !validMinute(minute)) return;
        onMinuteChange(minute);
    };
    const onTimeInput = () => {
        const minute = Number(slider.value);
        setSliderMinute(minute);
        const previewClock = MountainTime.formatCivilClock(minute);
        if (previewClock) setClock(previewClock);
        if (previewClock) slider.setAttribute('aria-valuetext', previewClock);
        pendingMinute = minute;
        if (previewFrameHandle !== null || previewFramePending) return;
        // Keep this correct under synchronous frame stubs as well as browsers.
        previewFramePending = true;
        const handle = requestFrame(applyPreviewMinute);
        if (previewFramePending) {
            previewFramePending = false;
            previewFrameHandle = handle;
        }
    };
    toggle.addEventListener('click', onToggle);
    if (dateInput) dateInput.addEventListener('change', onDateInput);
    slider.addEventListener('input', onTimeInput);
    showUnavailable('Sun position is unavailable.');

    return Object.freeze({
        element: root,
        render,
        setSubject: render,
        setPreviewMinute: (minute: number | null | undefined) => {
            if (validMinute(minute)) setSliderMinute(minute);
        },
        setMapBearing: (state: SunCalculatorState | null | undefined) => scheduleCompass(state),
        setTheme: (theme?: string | null) => { root.dataset.theme = theme === 'dark' ? 'dark' : 'light'; },
        setUnavailable: (text?: string | null, unavailableOptions?: SunUnavailableOptions) => {
            previewing = false;
            showUnavailable(text, unavailableOptions);
        },
        setPrompt: (text?: string | null) => showUnavailable(text, {
            expandable: mode === 'gpx',
            ...(mode === 'gpx' ? { headerText: 'Select a chart point' } : {}),
        }),
        setExpanded,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            toggle.removeEventListener('click', onToggle);
            if (dateInput) dateInput.removeEventListener('change', onDateInput);
            slider.removeEventListener('input', onTimeInput);
            emptyAction.removeEventListener('click', onEmptyAction);
            framePending = false;
            previewFramePending = false;
            if (frameHandle !== null) cancelFrame(frameHandle);
            if (previewFrameHandle !== null) cancelFrame(previewFrameHandle);
            if (statusTimer !== null) cancelStatus(statusTimer);
            root.remove();
        },
    });
}

const validMinute = (minute: unknown): minute is number =>
    typeof minute === 'number' && Number.isInteger(minute) && minute >= 0 && minute <= 1439;

export const sunCalculator = Object.freeze({ create: createSunCalculator });
