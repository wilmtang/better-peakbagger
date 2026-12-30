/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import '../helpers/page-time-zones.mts';
import { sunCalculator as SunCalculator } from '../../src/sun/sun-calculator.ts';
import type {
    SunCalculator as SunCalculatorInstance,
    SunCalculatorOptions,
    SunCalculatorResult,
    SunCalculatorState,
} from '../../src/sun/sun-calculator.ts';
import { mountainTime as MountainTime } from '../../src/time/mountain-time.ts';
import type { MountainZone } from '../../src/time/mountain-time.ts';
import { sunPosition as SunPosition } from '../../src/sun/sun-position.ts';
import { sunState as SunState } from '../../src/sun/sun-state.ts';
import type { PageDocument, PageElement, TestWindow } from '../helpers/page-types.mts';

const css = await readFile(new URL('../../src/sun/sun-calculator.css', import.meta.url), 'utf8');

type SunTestResult = SunCalculatorResult & {
    solarNoonMs?: number | null;
    moonPhase?: number | null;
    moonIsAboveHorizon?: boolean | null;
    moonScreenAzimuthDeg?: number | null;
    screenAzimuthDeg?: number | null;
    sunriseDate?: string | null;
    sunsetDate?: string | null;
    moonriseDate?: string | null;
    moonsetDate?: string | null;
    moonVisibleMidpointMs?: number | null;
    moonVisibilityIntervals?: readonly unknown[];
    moonVisibilityIntervalIndex?: number | null;
};
type SunTestState = Omit<SunCalculatorState, 'result'> & {
    mode?: string;
    result?: SunTestResult | null;
};
type SunDom = { window: Omit<TestWindow, 'document'> & { document: PageDocument } };
type SunView = Omit<SunCalculatorInstance, 'element' | 'render'> & {
    readonly element: PageElement;
    readonly render: (state: SunTestState | null | undefined) => void;
};

const createCalculator = <FrameHandle = number, StatusHandle = ReturnType<typeof setTimeout>>(
    options: SunCalculatorOptions<FrameHandle, StatusHandle>,
): SunView => SunCalculator.create(options) as unknown as SunView;

function withDom<T>(callback: (dom: SunDom) => T, _options: { width?: number } = {}): T {
    const mount = document.createElement('main');
    mount.id = 'mount';
    document.body.append(mount);
    try {
        return callback({
            window: window as unknown as SunDom['window'],
        });
    } finally {
        mount.remove();
    }
}

interface OrdinaryStateOptions {
    elevationDeg?: number;
    azimuthDeg?: number;
    directionLabel?: string;
    mapBearing?: number;
    zone?: MountainZone | null;
    date?: string;
    minute?: number;
    daylightState?: string;
    moonAzimuthDeg?: number;
    moonDirectionLabel?: string;
    moonElevationDeg?: number;
    moonIlluminationFraction?: number;
    moonPhaseIndex?: number;
    moonPhaseLabel?: string;
}

const ordinaryState = ({
    elevationDeg = 17.2,
    azimuthDeg = 281.6,
    directionLabel = 'WNW',
    mapBearing = 0,
    zone = MountainTime.resolve(39.7392, -104.9903),
    date = '2026-07-10',
    minute = 13 * 60,
    daylightState = 'ordinary',
    moonAzimuthDeg = 315.2,
    moonDirectionLabel = 'NW',
    moonElevationDeg = 24.1,
    moonIlluminationFraction = 0.186,
    moonPhaseIndex = 7,
    moonPhaseLabel = 'Waning Crescent',
}: OrdinaryStateOptions = {}): SunTestState & {
    mode: string;
    result: SunTestResult;
} => {
    const instant = MountainTime.civilToInstant(zone, date, minute);
    return {
        mode: 'peak',
        subject: { lat: 39.7392, lon: -104.9903 },
        zone, date, minute, instant,
        dateSource: 'GPX point',
        timeSource: 'Recorded at selected GPX point',
        mapBearing,
        result: {
            azimuthDeg,
            directionLabel,
            elevationDeg,
            isAboveHorizon: elevationDeg >= 0,
            screenAzimuthDeg: ((azimuthDeg - mapBearing) % 360 + 360) % 360,
            moonAzimuthDeg,
            moonDirectionLabel,
            moonElevationDeg,
            moonIsAboveHorizon: moonElevationDeg >= 0,
            moonScreenAzimuthDeg: ((moonAzimuthDeg - mapBearing) % 360 + 360) % 360,
            solarNoonAzimuthDeg: 180,
            sunriseMs: MountainTime.civilToInstant(zone, date, 5 * 60 + 30)!.ms,
            sunriseAzimuthDeg: 60,
            sunriseDate: date,
            sunriseDayRelation: 'same-day',
            sunsetMs: MountainTime.civilToInstant(zone, date, 20 * 60 + 30)!.ms,
            sunsetAzimuthDeg: 300,
            sunsetDate: date,
            sunsetDayRelation: 'same-day',
            daylightState,
            moonriseMs: MountainTime.civilToInstant(zone, date, 1 * 60 + 30)!.ms,
            moonriseAzimuthDeg: 60,
            moonriseDate: date,
            moonriseDayRelation: 'same-day',
            moonVisibleMidpointMs: MountainTime.civilToInstant(zone, date, 9 * 60 + 15)!.ms,
            moonVisibleMidpointAzimuthDeg: 180,
            moonsetMs: MountainTime.civilToInstant(zone, date, 17 * 60)!.ms,
            moonsetAzimuthDeg: 300,
            moonsetDate: date,
            moonsetDayRelation: 'same-day',
            moonVisibilityIntervals: Object.freeze([Object.freeze({
                riseMs: MountainTime.civilToInstant(zone, date, 1 * 60 + 30)!.ms,
                riseAzimuthDeg: 60,
                riseDate: date,
                riseDayRelation: 'same-day',
                midpointMs: MountainTime.civilToInstant(zone, date, 9 * 60 + 15)!.ms,
                midpointAzimuthDeg: 180,
                setMs: MountainTime.civilToInstant(zone, date, 17 * 60)!.ms,
                setAzimuthDeg: 300,
                setDate: date,
                setDayRelation: 'same-day',
            })]),
            moonVisibilityIntervalIndex: 0,
            moonVisibilitySelection: 'active',
            moonVisibilityState: 'ordinary',
            moonIlluminationFraction,
            moonPhase: 0.858,
            moonPhaseIndex,
            moonPhaseLabel,
        },
        unavailable: null,
        availability: 'ready',
    };
};

const timeValueText = (root: PageElement) =>
    root.querySelector('.bpb-sun-calculator__clock').textContent;
const rotationAngle = (element: PageElement | null) => Number(
    /^rotate\((-?[\d.]+)deg\)$/.exec(element?.style.transform || '')?.[1],
);

test('Peak calculator opens once by default, stays user-collapsible, and emits only time actions', () => withDom(dom => {
    const dates: string[] = [];
    const minutes: number[] = [];
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'),
        mode: 'peak',
        onDateChange: value => dates.push(value),
        onMinuteChange: value => minutes.push(value),
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: () => {},
    });
    const button = calculator.element.querySelector('.bpb-sun-calculator__toggle');
    const panel = calculator.element.querySelector('.bpb-sun-calculator__panel');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.getAttribute('aria-controls'), panel.id);
    assert.equal(panel.hidden, true);

    const state = ordinaryState();
    calculator.render(state);
    frames.shift()!();
    assert.equal(button.disabled, false);
    assert.match(button.textContent, /Sun & Moon/);
    assert.match(button.textContent, /Jul 10SunriseRise 05:30 AMSunsetSet 08:30 PMMDT/,
        'the collapsed header names the date when it is not today');
    assert.ok(button.querySelector('.bpb-sun-calculator__icon'));
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.hidden, false);
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(panel.hidden, true);
    calculator.render(ordinaryState({ minute: 13 * 60 + 1 }));
    frames.shift()!();
    assert.equal(button.getAttribute('aria-expanded'), 'false',
        'a later render must not override the user collapsing the calculator');
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(panel.hidden, false);
    assert.match(css, /aria-expanded="true"[^}]*chevron[^}]*rotate\(180deg\)/s);

    const date = calculator.element.querySelector('input[type="date"]');
    const slider = calculator.element.querySelector('input[type="range"]');
    date.value = '2026-07-11';
    date.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    slider.value = '825';
    slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.deepEqual(dates, ['2026-07-11']);
    assert.deepEqual(minutes, [], 'slider astronomy waits for the next frame');
    assert.match(timeValueText(calculator.element), /1:45\s*PM/i,
        'the visible wall clock follows the thumb immediately');
    frames.shift()!();
    assert.deepEqual(minutes, [825]);
    assert.equal(slider.min, '0');
    assert.equal(slider.max, '1439');
    assert.match(slider.getAttribute('aria-valuetext')!, /1:45\s*PM/i);
    const text = (name: string) => calculator.element.querySelector(`.bpb-sun-calculator__${name}`).textContent;
    assert.equal(text('direction'), 'Sun 282° WNW');
    assert.equal(text('elevation'), '17° above horizon');
    assert.equal(text('moon-direction'), 'Moon 315° NW');
    assert.equal(text('moon-elevation'), '24° above horizon');
    assert.equal(text('moon-name'), 'Waning Crescent');
    assert.equal(text('moon-illumination'), '19%');
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__moon-icon path').getAttribute('d')!,
        /^M0 -8A8 8 0 0 0 0 8A5\.02 8 0 0 1 0 -8Z$/, 'a waning crescent is lit on its left limb');
    const moonMarker = calculator.element.querySelector('.bpb-sun-calculator__moon-marker');
    const moonRange = calculator.element.querySelector('.bpb-sun-calculator__moon-visibility-range');
    assert.equal(moonMarker.hidden, false);
    assert.equal(moonRange.hasAttribute('hidden'), false);
    assert.ok(Math.abs(rotationAngle(moonMarker) - 315.2) < 0.001);
    assert.equal(calculator.element.dataset.moonPhase, '7');
    assert.deepEqual([...calculator.element.querySelectorAll('.bpb-sun-calculator__event')]
        .map(event => event.textContent), ['Sunrise 05:30 AM', 'Sunset 08:30 PM']);
    assert.equal(text('limitation'), 'Times in MDT, flat horizon. Terrain may hide the Sun.');
    assert.doesNotMatch(calculator.element.textContent, /moonrise|gray band/i);
}));

test('slider value text follows authoritative ordinary, gap, fold, and estimated clocks', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const slider = calculator.element.querySelector('input[type="range"]');
    assert.equal(slider.getAttribute('aria-label'), 'Mountain time');
    assert.equal(calculator.element.querySelector('input[type="date"]').getAttribute('aria-label'), 'Date');
    assert.deepEqual([slider.min, slider.max, slider.step], ['0', '1439', '1']);

    const denver = MountainTime.resolve(39.7392, -104.9903);
    for (const [date, requestedMinute, expectedMinute, expected] of [
        ['2026-07-10', 13 * 60, 13 * 60, /1:00\s*PM MDT/i],
        ['2026-03-08', 2 * 60 + 30, 3 * 60, /3:00\s*AM MDT/i],
        ['2026-11-01', 1 * 60 + 30, 1 * 60 + 30, /1:30\s*AM MDT/i],
    ] as const) {
        const instant = MountainTime.civilToInstant(denver, date, requestedMinute)!;
        const result = SunPosition.calculate({
            lat: 39.7392, lon: -104.9903, ms: instant.ms, date: instant.date, zone: denver,
        });
        calculator.render({
            ...ordinaryState({ zone: denver, date: instant.date, minute: instant.minute }),
            instant, result,
        });
        assert.equal(slider.value, String(expectedMinute));
        assert.match(slider.getAttribute('aria-valuetext')!, expected);
    }

    const estimated = Object.freeze({ timeZone: null, offsetMs: -8 * 3_600_000, estimated: true });
    calculator.render(ordinaryState({ zone: estimated, minute: 9 * 60 + 15 }));
    assert.match(slider.getAttribute('aria-valuetext')!, /9:15\s*AM UTC−8, estimated from longitude/i);
}));

test('live status cancels stale text before duplicate checks and disposal', () => withDom(dom => {
    let nextTimer = 1;
    const timers = new Map<number, () => void>();
    const cancelled: number[] = [];
    const calculator = createCalculator<number, number>({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
        scheduleStatus: callback => {
            const id = nextTimer++;
            timers.set(id, callback);
            return id;
        },
        cancelStatus: id => {
            cancelled.push(id);
            timers.delete(id);
        },
    });
    const status = calculator.element.querySelector('[role="status"]');
    const publishOnlyTimer = () => {
        assert.equal(timers.size, 1);
        const [id, callback] = timers.entries().next().value!;
        timers.delete(id);
        callback();
    };
    const a = ordinaryState({ azimuthDeg: 100, directionLabel: 'E' });
    const b = ordinaryState({ azimuthDeg: 200, directionLabel: 'SSW' });
    const c = ordinaryState({ azimuthDeg: 300, directionLabel: 'WNW' });
    calculator.render(a);
    publishOnlyTimer();
    assert.match(status.textContent, /100° E/);

    calculator.render(b);
    calculator.render(a);
    assert.equal(timers.size, 0, 'returning to published A cancels pending B');
    assert.match(status.textContent, /100° E/);

    calculator.render(b);
    calculator.render(c);
    publishOnlyTimer();
    assert.match(status.textContent, /300° WNW/);
    assert.doesNotMatch(status.textContent, /200° SSW/);

    calculator.render(b);
    calculator.dispose();
    assert.equal(timers.size, 0);
    assert.ok(cancelled.length >= 3);
}));

test('rapid slider input publishes only the final minute and cancels pending work on disposal', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const cancelled: number[] = [];
    const minutes: number[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        onMinuteChange: minute => minutes.push(minute),
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: handle => cancelled.push(handle),
    });
    calculator.render(ordinaryState());
    frames.shift()!();
    const slider = calculator.element.querySelector('input[type="range"]');
    for (const minute of [1, 600, 825, 1439]) {
        slider.value = String(minute);
        slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    }
    assert.equal(frames.length, 1, 'one calculation frame is pending');
    assert.equal(slider.value, '1439');
    assert.match(timeValueText(calculator.element), /11:59\s*PM/i);
    frames.shift()!();
    assert.deepEqual(minutes, [1439], 'the final minute wins');

    slider.value = '300';
    slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    calculator.dispose();
    assert.ok(cancelled.length >= 1);
    frames.shift()!();
    assert.deepEqual(minutes, [1439], 'disposed calculators publish no pending minute');
}));

test('GPX calculator has no date picker and honestly renders sources, below-horizon, and polar states', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'),
        mode: 'gpx',
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: () => {},
    });
    calculator.render(ordinaryState({ elevationDeg: -4.6, moonElevationDeg: -2.4 }));
    frames.shift()!();
    assert.equal(calculator.element.querySelector('input[type="date"]'), null);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__title').textContent, 'Sun & Moon');
    assert.match(calculator.element.textContent, /5° below horizon/);
    const context = calculator.element.querySelector('.bpb-sun-calculator__context');
    assert.equal(context.textContent, 'Selected point · recorded time');
    assert.equal(context.parentElement!.title, 'GPX point · Recorded at selected GPX point');
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__date-value').textContent, 'Fri, Jul 10, 2026');
    assert.match(calculator.element.textContent, /Level-horizon sunrise/);
    assert.equal(calculator.element.dataset.horizon, 'below');
    assert.equal(calculator.element.dataset.daylight, 'ordinary');
    assert.equal(calculator.element.dataset.moonHorizon, 'below');

    calculator.render(ordinaryState({ daylightState: 'polar-night' }));
    assert.match(calculator.element.textContent, /Sun stays down all day/);
    assert.equal(calculator.element.dataset.daylight, 'polar-night');
    assert.ok([...calculator.element.querySelectorAll('.bpb-sun-calculator__event, .bpb-sun-calculator__daylight')]
        .every(node => node.hidden));
}));

test('collapsed GPX rise/set summary retains event timezones and clears polar or unavailable clocks', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'gpx',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const state = ordinaryState({ date: '2026-03-08', minute: 30 });
    calculator.render({ ...state, contextLabel: 'Trailhead' });
    const header = calculator.element.querySelector('.bpb-sun-calculator__header-events');
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__panel').hidden, true);
    assert.match(header.textContent, /SunriseRise 05:30 AMSunsetSet 08:30 PMMDT/,
        'rise/set own their timezone even when the trailhead clock is still on standard time');
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__summary').textContent, /Mar 8 · Trailhead/);

    calculator.render({ ...state, result: { ...state.result, sunsetDayRelation: 'next-day' } });
    assert.match(header.textContent, /SunsetSet 08:30 PM next dayMDT/);
    assert.match(header.querySelectorAll('.bpb-sun-calculator__header-event')[1].title, /next day.*level horizon/);

    for (const daylightState of ['polar-day', 'polar-night', 'unavailable']) {
        calculator.render(ordinaryState({ daylightState }));
        assert.equal(header.querySelector('.bpb-sun-calculator__header-message').hidden, false);
        assert.ok([...header.querySelectorAll('.bpb-sun-calculator__header-event')].every(item => item.hidden));
        assert.ok([...header.querySelectorAll('.bpb-sun-calculator__header-time')].every(time => time.textContent === ''));
    }
    calculator.render(ordinaryState());
    calculator.render({ unavailable: 'No track or ascent date is available.' });
    assert.doesNotMatch(header.textContent, /\d{2}:\d{2}/, 'a missing date cannot retain stale event clocks');
}));

const percentLeft = (node: PageElement) => Number(/calc\(([\d.]+)%/.exec(node.style.left)?.[1]);
const percentWidth = (node: PageElement) => Number(/calc\(([\d.]+)%/.exec(node.style.width)?.[1]);

test('one day line carries daylight, sunrise, sunset and the selected minute', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const day = calculator.element.querySelector('.bpb-sun-calculator__day');
    const [early, main, late] = [...calculator.element.querySelectorAll('.bpb-sun-calculator__daylight')];
    const place = (name: string) => Number(day.style.getPropertyValue(name));
    const minutePlace = (minute: number) => minute / 1439 * 100;
    calculator.render(ordinaryState({ minute: 5 * 60 + 30 }));
    assert.ok(Math.abs(place('--bpb-sun-now') - place('--bpb-sun-rise')) < 0.001,
        'the thumb meets the sunrise mark at the sunrise minute');
    assert.ok(Math.abs(percentLeft(main) - minutePlace(330)) < 0.001);
    assert.ok(Math.abs(percentWidth(main) - minutePlace(900)) < 0.001);
    assert.deepEqual([early.hidden, late.hidden], [true, true]);
    const hours = [...calculator.element.querySelectorAll('.bpb-sun-calculator__hour')];
    assert.deepEqual(hours.map(hour => hour.hidden), [true, false], 'a midnight label yields to a nearby clock');

    const state = ordinaryState();
    calculator.render({ ...state, result: {
        ...state.result, sunsetDayRelation: 'next-day',
        priorSunsetMs: MountainTime.civilToInstant(state.zone, state.date!, 40)!.ms,
    } });
    assert.ok(Math.abs(percentWidth(early) - minutePlace(40)) < 0.001,
        'yesterday evening light after midnight is drawn at the start of the day');
    assert.equal(place('--bpb-sun-set'), 100);
    assert.equal(calculator.element.querySelectorAll('.bpb-sun-calculator__event-tick')[1].hidden, true);

    calculator.render(ordinaryState({ daylightState: 'polar-day' }));
    assert.equal(calculator.element.dataset.daylight, 'polar-day');
    assert.equal(percentWidth(main), 100);
    assert.equal(early.hidden, true);
    calculator.render(ordinaryState({ daylightState: 'polar-night' }));
    assert.equal(main.hidden, true);
}));

test('a hovered point takes the collapsed header row and gives it back without moving', () => withDom(dom => {
    const mount = dom.window.document.getElementById('mount');
    const style = dom.window.document.createElement('style');
    style.textContent = css;
    mount.append(style);
    const host = dom.window.document.createElement('div');
    mount.append(host);
    const calculator = createCalculator({ mount: host, mode: 'gpx',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {} });
    const summary = calculator.element.querySelector('.bpb-sun-calculator__summary');
    const events = calculator.element.querySelector('.bpb-sun-calculator__header-events');
    const shown = () => [summary, events].map(node => dom.window.getComputedStyle(node).display !== 'none');
    for (const width of [320, 356, 440, 620, 900]) {
        host.style.width = `${width}px`;
        calculator.setExpanded(false);
        calculator.render({ ...ordinaryState(), contextLabel: 'Trailhead' });
        const resting = calculator.element.getBoundingClientRect().height;
        assert.deepEqual(shown(), [false, true]);
        calculator.render({ ...ordinaryState({ azimuthDeg: 100, directionLabel: 'E' }), contextLabel: 'Hovered point', preview: true });
        assert.deepEqual(shown(), [true, false], `hover reading is visible at ${width}px`);
        assert.equal(summary.textContent, 'Jul 10 · Hovered point · Sun 100° E · 17° above horizon');
        assert.ok(summary.scrollWidth <= summary.clientWidth + 1, `hover reading fits at ${width}px`);
        assert.equal(calculator.element.getBoundingClientRect().height, resting, `no movement at ${width}px`);
        calculator.setExpanded(true);
        assert.deepEqual(shown(), [false, false], 'the open panel already says both');
        const open = calculator.element.getBoundingClientRect().height;
        calculator.render({ ...ordinaryState(), contextLabel: 'Trailhead' });
        assert.equal(calculator.element.getBoundingClientRect().height, open);
        assert.equal(calculator.element.dataset.preview, undefined);
    }

    // The row must not follow the text: other zones and event notes are wider.
    calculator.setExpanded(false);
    const nextDay = { ...ordinaryState(), contextLabel: 'Trailhead' };
    nextDay.result = { ...nextDay.result, sunsetDayRelation: 'next-day' };
    const undated = { availability: 'prompt', unavailable: 'No track or ascent date is available.' };
    const longZone = { ...ordinaryState(), contextLabel: 'Trailhead', zone: { timeZone: null, offsetMs: -8 * 36e5, estimated: true } };
    const plain = { ...ordinaryState(), contextLabel: 'Trailhead' };
    for (let width = 300; width <= 620; width += 5) {
        host.style.width = `${width}px`;
        for (const [name, resting, hovered] of [
            ['plain', plain, nextDay], ['next day', nextDay, plain], ['long zone', longZone, longZone],
            ['undated', plain, undated], ['polar', plain, ordinaryState({ daylightState: 'polar-day' })],
        ] as const) {
            calculator.render(resting as never);
            const before = calculator.element.getBoundingClientRect().height;
            assert.ok(events.scrollWidth <= events.clientWidth + 1, `${name} times fit at ${width}px`);
            calculator.render({ ...hovered, contextLabel: 'Hovered point', preview: true } as never);
            assert.equal(calculator.element.getBoundingClientRect().height, before, `${name} hover keeps its height at ${width}px`);
        }
    }
}));

test('arcs leave the compass when their day has none', () => withDom(dom => {
    const mount = dom.window.document.getElementById('mount');
    const style = dom.window.document.createElement('style');
    style.textContent = css;
    const host = dom.window.document.createElement('div');
    mount.append(style, host);
    const calculator = createCalculator({ mount: host, mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {} });
    const display = () => ['daylight', 'moon-visibility'].map(name => dom.window.getComputedStyle(
        calculator.element.querySelector(`.bpb-sun-calculator__${name}-range`)).display);
    const zone = MountainTime.resolve(47.51, -121.74);
    const state = SunState.create();
    state.setPeakSubject({ lat: 47.51, lon: -121.74, zone });
    calculator.render(state.setPeakDate('2026-07-10') as never);
    assert.ok(display().every(value => value !== 'none'));
    const polar = ordinaryState({ daylightState: 'polar-day' });
    calculator.render({ ...polar, result: { ...polar.result, sunriseAzimuthDeg: null, sunsetAzimuthDeg: null,
        moonriseAzimuthDeg: null, moonsetAzimuthDeg: null } } as never);
    assert.deepEqual(display(), ['none', 'none']);
}));

test('compass draws separate Sun and Moon visibility bands and rotates both with the map', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: () => {},
    });
    const range = calculator.element.querySelector('.bpb-sun-calculator__daylight-range');
    const path = calculator.element.querySelector('.bpb-sun-calculator__daylight-path');
    const moonRange = calculator.element.querySelector('.bpb-sun-calculator__moon-visibility-range');
    const moonPath = calculator.element.querySelector('.bpb-sun-calculator__moon-visibility-path');
    const moonMarker = calculator.element.querySelector('.bpb-sun-calculator__moon-marker');

    calculator.render(ordinaryState());
    frames.shift()!();
    assert.equal(range.hasAttribute('hidden'), false);
    assert.match(path.getAttribute('d')!, / A 30 30 0 1 1 /,
        'Denver daylight follows the long clockwise arc through the southern sky');
    assert.equal(moonRange.hasAttribute('hidden'), false);
    assert.match(moonPath.getAttribute('d')!, / A 19 19 0 1 1 /,
        'the Moon visibility band follows its rise-to-set direction through the visible midpoint');
    assert.ok(Math.abs(rotationAngle(moonMarker) - 315.2) < 0.001);

    calculator.render(ordinaryState({
        mapBearing: 25,
        azimuthDeg: 10,
        directionLabel: 'N',
    }));
    frames.shift()!();
    assert.equal(range.style.transform, 'rotate(-25deg)');
    assert.equal(moonRange.style.transform, 'rotate(-25deg)');
    assert.ok(Math.abs(rotationAngle(moonMarker) - 290.2) < 0.001);

    const equatorial = ordinaryState();
    calculator.render({
        ...equatorial,
        result: {
            ...equatorial.result,
            sunriseAzimuthDeg: 66,
            solarNoonAzimuthDeg: 0,
            sunsetAzimuthDeg: 294,
        },
    });
    frames.shift()!();
    assert.match(path.getAttribute('d')!, / A 30 30 0 0 0 /,
        'a northern midday Sun chooses the counterclockwise arc across north');

    const unavailable = ordinaryState();
    calculator.render({
        ...unavailable,
        result: {
            ...unavailable.result,
            sunriseAzimuthDeg: null,
            solarNoonAzimuthDeg: null,
            sunsetAzimuthDeg: null,
            daylightState: 'unavailable',
            moonriseAzimuthDeg: null,
            moonVisibleMidpointAzimuthDeg: null,
            moonsetAzimuthDeg: null,
            moonVisibilityState: 'unavailable',
        },
    });
    frames.shift()!();
    assert.equal(range.hasAttribute('hidden'), true);
    assert.equal(moonRange.hasAttribute('hidden'), true);
}));

test('two-overlap Moon dates select a truthful active or upcoming band', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak', statusDelayMs: 0,
        requestFrame: callback => { frames.push(callback); return frames.length; }, cancelFrame: () => {},
        scheduleStatus: callback => { callback(); return 1 as unknown as ReturnType<typeof setTimeout>; },
        cancelStatus: () => {},
    });
    const lat = 39.7392;
    const lon = -104.9903;
    const zone = MountainTime.resolve(lat, lon);
    const date = '2026-08-26';
    const renderAt = (minute: number) => {
        const instant = MountainTime.civilToInstant(zone, date, minute)!;
        const result = SunPosition.calculate({ lat, lon, date, zone, ms: instant.ms })!;
        calculator.render({ ...ordinaryState({ zone, date, minute }), instant, result });
        frames.shift()!();
        return result;
    };
    const moonPath = () => calculator.element
        .querySelector('.bpb-sun-calculator__moon-visibility-path').getAttribute('d');

    renderAt(2 * 60);
    const earlyPath = moonPath();
    assert.equal(calculator.element.dataset.moonVisibilitySelection, 'active');

    const gap = renderAt(12 * 60);
    const upcomingPath = moonPath();
    assert.equal(gap.moonVisibilityIntervals.length, 2);
    assert.equal(calculator.element.dataset.moonVisibilitySelection, 'upcoming');
    assert.notEqual(upcomingPath, earlyPath, 'the compass switches to the upcoming evening interval');
    assert.equal(calculator.element.dataset.moonHorizon, 'below',
        'the below-horizon instant remains hollow while the band shows the next interval');

    renderAt(21 * 60);
    assert.equal(calculator.element.dataset.moonVisibilitySelection, 'active');
}));

test('polar Moon states do not invent a band', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const lat = 78.2232;
    const lon = 15.6469;
    const zone = MountainTime.resolve(lat, lon);
    for (const [date, state] of [
        ['2026-01-01', 'always-up'],
        ['2026-01-15', 'always-down'],
    ] as const) {
        const instant = MountainTime.civilToInstant(zone, date, 12 * 60)!;
        const result = SunPosition.calculate({ lat, lon, date, zone, ms: instant.ms })!;
        calculator.render({ ...ordinaryState({ zone, date }), instant, result });
        assert.equal(calculator.element.dataset.moonVisibility, state);
        assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-visibility-range').hasAttribute('hidden'),
            true);
    }
}));

test('event clocks own their DST labels and adjacent-day relation', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const denver = MountainTime.resolve(39.7392, -104.9903);
    for (const [date, minute, selectedLabel, eventLabel] of [
        ['2026-03-08', 90, 'MST', 'MDT'],
        ['2026-03-08', 210, 'MDT', 'MDT'],
        ['2026-11-01', 30, 'MDT', 'MST'],
        ['2026-11-01', 150, 'MST', 'MST'],
    ] as const) {
        const instant = MountainTime.civilToInstant(denver, date, minute)!;
        const result = SunPosition.calculate({
            lat: 39.7392, lon: -104.9903, ms: instant.ms, date, zone: denver,
        })!;
        calculator.render({ ...ordinaryState({ zone: denver, date, minute }), instant, result });
        assert.match(calculator.element.querySelector('.bpb-sun-calculator__limitation').textContent,
            new RegExp(`^Times in ${eventLabel},`));
        const clock = timeValueText(calculator.element)!;
        if (selectedLabel === eventLabel) assert.match(clock, /[AP]M$/);
        else assert.ok(clock.endsWith(` ${selectedLabel}`), 'a clock in another offset names its own zone');
        const text = calculator.element.querySelector('.bpb-sun-calculator__events-text').textContent;
        assert.match(text, new RegExp(`sunrise .*${eventLabel}`));
        if (selectedLabel !== eventLabel) {
            assert.doesNotMatch(text, new RegExp(`\\(${selectedLabel}\\)$`),
                'a selected-time label from another offset must not own the events');
        }
    }

    const denali = MountainTime.resolve(63.0695, -151.0074);
    const date = '2026-06-21';
    const instant = MountainTime.civilToInstant(denali, date, 12 * 60)!;
    const result = SunPosition.calculate({
        lat: 63.0695, lon: -151.0074, ms: instant.ms, date, zone: denali,
    })!;
    calculator.render({ ...ordinaryState({ zone: denali, date }), instant, result });
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__events-text').textContent,
        /sunset .*\(next day\).*\(AKDT\)$/);
}));

test('finite position remains visible when rise and set metadata is unavailable', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const state = ordinaryState();
    calculator.render({
        ...state,
        result: {
            ...state.result,
            solarNoonMs: null,
            sunriseMs: null,
            sunsetMs: null,
            daylightState: 'unavailable',
        },
    });
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__direction').textContent, /282° WNW/);
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__events-text').textContent, /Sunrise and sunset unavailable/);
    assert.equal(calculator.element.dataset.layoutState, undefined);
}));

test('finite Sun and Moon positions remain visible when Moon phase metadata is unavailable', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { frames.push(callback); return frames.length; }, cancelFrame: () => {},
    });
    const state = ordinaryState();
    calculator.render({
        ...state,
        result: {
            ...state.result,
            moonIlluminationFraction: null,
            moonPhase: null,
            moonPhaseIndex: null,
            moonPhaseLabel: null,
        },
    });
    frames.shift()!();
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__direction').textContent, /282° WNW/);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-direction').textContent,
        'Moon 315° NW');
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-name').textContent,
        'Phase unavailable');
    assert.equal(calculator.element.dataset.moonPhase, undefined);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-marker').hidden, false);
    assert.equal(calculator.element.dataset.layoutState, undefined);
}));

test('finite Moon phase remains visible when Moon position metadata is unavailable', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { frames.push(callback); return frames.length; }, cancelFrame: () => {},
    });
    const state = ordinaryState();
    calculator.render({
        ...state,
        result: {
            ...state.result,
            moonAzimuthDeg: null,
            moonDirectionLabel: null,
            moonElevationDeg: null,
            moonIsAboveHorizon: null,
            moonScreenAzimuthDeg: null,
        },
    });
    frames.shift()!();
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-direction').textContent,
        'Moon position unavailable');
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-name').textContent,
        'Waning Crescent');
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-marker').hidden, true);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__moon-visibility-range').hasAttribute('hidden'),
        false, 'daily Moon visibility remains available without an instantaneous marker');
    assert.equal(calculator.element.dataset.layoutState, undefined);
}));

test('GPX prompts and unavailable selections stay inspectable without retaining a stale reading', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'gpx',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    calculator.setPrompt('Select a chart point to calculate the Sun and Moon.');
    const button = calculator.element.querySelector('button');
    const panel = calculator.element.querySelector('.bpb-sun-calculator__panel');
    assert.equal(button.disabled, false);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__header-message').textContent,
        'Select a chart point');
    button.click();
    assert.equal(panel.hidden, false);
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__empty').textContent,
        /Select a chart point/);
    const message = calculator.element.querySelector('.bpb-sun-calculator__message');
    assert.equal(message.hidden, false);
    assert.equal(calculator.element.dataset.layoutState, 'placeholder',
        'the prompt keeps the populated layout in flow so chart hover cannot move itself');

    calculator.render({ unavailable: 'No track or ascent date is available.' });
    assert.equal(button.disabled, false);
    assert.match(calculator.element.textContent, /No track or ascent date is available/);

    calculator.render({ ...ordinaryState(), zone: null });
    assert.equal(button.disabled, false);
    assert.doesNotMatch(calculator.element.textContent, /Level-horizon sunrise/);

    calculator.render(ordinaryState());
    assert.equal(calculator.element.dataset.layoutState, undefined);
    assert.equal(message.hidden, true);
}));

test('only a subject with no readings at all gets the short message', () => withDom(dom => {
    const mount = dom.window.document.getElementById('mount');
    const style = dom.window.document.createElement('style');
    style.textContent = css;
    const host = dom.window.document.createElement('div');
    host.style.width = '440px';
    mount.append(style, host);
    const prompt = { availability: 'prompt', unavailable: 'No track or ascent date is available.' };
    const never = { ...prompt, noReadings: true };
    const create = () => {
        const calculator = createCalculator({ mount: host, mode: 'gpx',
            requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {} });
        calculator.setPrompt('Select a chart point.');
        calculator.setExpanded(true);
        return calculator;
    };
    const height = (calculator: SunView) => calculator.element.getBoundingClientRect().height;
    const calculator = create();
    const reserved = height(calculator);
    const layout = calculator.element.querySelector('.bpb-sun-calculator__layout');
    assert.ok([...layout.querySelectorAll('input, .bpb-sun-calculator__reading, .bpb-sun-calculator__compass')]
        .every(node => dom.window.getComputedStyle(node).visibility === 'hidden'), 'empty readings are not exposed');
    calculator.render(never);
    assert.equal(calculator.element.dataset.layoutState, 'message', 'nothing to reserve');
    assert.ok(height(calculator) < reserved);
    calculator.render(prompt);
    assert.equal(height(calculator), reserved, 'an undated trailhead leaves room for dated points');
    calculator.render(ordinaryState());
    assert.equal(height(calculator), reserved);
    calculator.render(prompt);
    assert.equal(height(calculator), reserved, 'hovering between dated and undated points cannot resize the card');
    calculator.dispose();
}));

test('recoverable Peak failures retain controls and clear cleanly after a valid selection', () => withDom(dom => {
    const dates: string[] = [];
    const minutes: number[] = [];
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        onDateChange: date => dates.push(date),
        onMinuteChange: minute => minutes.push(minute),
        requestFrame: callback => { frames.push(callback); return frames.length; }, cancelFrame: () => {},
    });
    calculator.render(ordinaryState());
    frames.shift()!();
    calculator.setExpanded(true);
    const failed = {
        ...ordinaryState(), result: null, availability: 'recoverable',
        unavailable: 'Sun position is unavailable for this date and time.',
    };
    calculator.render(failed);
    const button = calculator.element.querySelector('button');
    const date = calculator.element.querySelector('input[type="date"]');
    const slider = calculator.element.querySelector('input[type="range"]');
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(date.disabled, false);
    assert.equal(slider.disabled, false);
    assert.equal(calculator.element.dataset.layoutState, 'recoverable');
    assert.match(calculator.element.textContent, /unavailable for this date and time/i);

    date.value = '2026-07-11';
    date.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    slider.value = '825';
    slider.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    while (frames.length) frames.shift()!();
    assert.deepEqual(dates, ['2026-07-11']);
    assert.deepEqual(minutes, [825]);

    calculator.render(ordinaryState({ date: '2026-07-11', minute: 825 }));
    assert.equal(calculator.element.dataset.layoutState, undefined);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__message').hidden, true);
    assert.match(calculator.element.textContent, /282° WNW/);
}));

test('timezone formatting failure is recoverable but an invalid subject remains terminal', () => withDom(dom => {
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    const brokenZone = Object.freeze({ timeZone: 'Etc/Unknown', offsetMs: 0, estimated: false });
    calculator.render({ ...ordinaryState(), zone: brokenZone, availability: 'ready' });
    assert.equal(calculator.element.querySelector('button').disabled, false);
    assert.equal(calculator.element.querySelector('input[type="date"]').disabled, false);
    assert.equal(calculator.element.querySelector('input[type="range"]').disabled, false);
    assert.match(calculator.element.textContent, /unavailable for this date and time/i);

    calculator.render({ availability: 'terminal', unavailable: 'Sun position is unavailable.' });
    assert.equal(calculator.element.querySelector('button').disabled, true);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__panel').hidden, true);
}));

test('bearing frames coalesce and cardinal text follows the shortest arc without status spam', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak', statusDelayMs: 0,
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: () => {},
    });
    calculator.render(ordinaryState({ azimuthDeg: 1, directionLabel: 'N', mapBearing: 359 }));
    calculator.setMapBearing(ordinaryState({ azimuthDeg: 1, directionLabel: 'N', mapBearing: 0 }));
    assert.equal(frames.length, 1, 'multiple bearing writes before paint use one frame');
    frames.shift()!();

    calculator.setMapBearing(ordinaryState({ azimuthDeg: 1, directionLabel: 'N', mapBearing: 1 }));
    frames.shift()!();
    const north = calculator.element.querySelector('[data-azimuth="0"]');
    assert.match(north.style.transform, /rotate\(-1deg\)/,
        '359 to 1 advances through north by two degrees, not backwards by 358');
    const statusText = calculator.element.querySelector('[role="status"]').textContent;
    calculator.setMapBearing(ordinaryState({ azimuthDeg: 1, directionLabel: 'N', mapBearing: 90 }));
    frames.shift()!();
    assert.equal(calculator.element.querySelector('[role="status"]').textContent, statusText);
}));

test('Sun and Moon indicators follow the shortest arc when their azimuth crosses north', () => withDom(dom => {
    const frames: (() => void)[] = [];
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'peak',
        requestFrame: callback => { frames.push(callback); return frames.length; },
        cancelFrame: () => {},
    });
    const sun = calculator.element.querySelector('.bpb-sun-calculator__sun');
    const moon = calculator.element.querySelector('.bpb-sun-calculator__moon-marker');

    calculator.render(ordinaryState({
        azimuthDeg: 359, directionLabel: 'N', moonAzimuthDeg: 359, moonDirectionLabel: 'N',
    }));
    frames.shift()!();
    assert.equal(sun.style.transform, 'rotate(359deg)');
    assert.equal(moon.style.transform, 'rotate(359deg)');

    calculator.render(ordinaryState({
        azimuthDeg: 1, directionLabel: 'N', moonAzimuthDeg: 1, moonDirectionLabel: 'N',
    }));
    frames.shift()!();
    assert.equal(sun.style.transform, 'rotate(361deg)',
        '359 to 1 advances through north by two degrees instead of reversing by 358');
    assert.equal(moon.style.transform, 'rotate(361deg)',
        'Moon position uses the same continuous north crossing as the Sun');
}));

test('theme, long timezone fallback, cleanup, and responsive CSS preserve the narrow layout contract', () => withDom(dom => {
    const zone = Object.freeze({ timeZone: null, offsetMs: -8 * 3_600_000, estimated: true });
    const calculator = createCalculator({
        mount: dom.window.document.getElementById('mount'), mode: 'gpx',
        requestFrame: callback => { callback(); return 1; }, cancelFrame: () => {},
    });
    calculator.setTheme('dark');
    calculator.render(ordinaryState({ zone }));
    assert.equal(calculator.element.dataset.theme, 'dark');
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__limitation').textContent, /^Times in UTC−8 \(estimated\), /);
    assert.equal(calculator.element.querySelector('.bpb-sun-calculator__header-zone').textContent, 'UTC−8');
    assert.match(calculator.element.querySelector('.bpb-sun-calculator__events-text').textContent,
        /sunrise .* · sunset .* \(UTC−8, estimated from longitude\)$/);
    assert.match(css, /max-inline-size:\s*min\(100%,\s*calc\(100vw - 1rem\)\)/);
    assert.match(css, /min-inline-size:\s*0/);
    assert.match(css, /prefers-reduced-motion: reduce[^}]*[\s\S]*moon-marker[^}]*[\s\S]*chevron\s*\{\s*transition:\s*none/s);
    assert.match(css, /bpb-sun-calculator__time\s*\{[^}]*block-size:\s*44px/s);
    assert.match(css, /::-webkit-slider-runnable-track/);
    assert.match(css, /::-moz-range-track/);
    calculator.dispose();
    assert.equal(dom.window.document.querySelector('.bpb-sun-calculator'), null);
}, { width: 390 }));
