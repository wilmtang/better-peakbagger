// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Accessibility guard for the site-wide dark theme.
//
// The colors come straight out of the shipped stylesheet (src/theme/site-dark-css.ts
// is parsed here — it is the single source of truth), so editing a color in the
// theme re-runs it through these WCAG checks automatically. Each pair mirrors
// how a color actually lands in the page: a foreground the theme sets, over the
// background it sits on. The pairings are "grounded" by a separate test that
// asserts the target selectors match real elements in the captured fixtures, so
// we are not contrast-checking dead CSS.
//
// Standard: WCAG 2.1 AA — 4.5:1 for normal text, 3:1 for large text (headings).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureDom, loadPageWithBar } from '../helpers/fixture-page.mts';
import { darkCss } from '../../src/theme/site-dark-css.ts';
import { contrastRatio, parseColor } from '../../src/theme/dynamic-inline-colors.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// --- WCAG 2.1 relative luminance + contrast ratio ---
const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const luminance = (hex: string) => {
    const h = hex.replace('#', '');
    const n = h.length === 3 ? h.split('').map(x => x + x).join('') : h;
    const [r, g, b] = [0, 2, 4].map(i => parseInt(n.slice(i, i + 2), 16));
    return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
};
const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
};

// --- Parse the shipped dark stylesheet into { exact selector -> declarations } ---
const CSS = darkCss.replace(/\/\*[\s\S]*?\*\//g, '');   // strip comments

const parseRules = (css: string) => {
    const map = new Map<string, Record<string, string>>();
    for (const [, selText, declText] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const decls: Record<string, string> = {};
        for (const d of declText!.split(';')) {
            const i = d.indexOf(':');
            if (i < 0) continue;
            decls[d.slice(0, i).trim()] = d.slice(i + 1).replace(/!important/g, '').trim();
        }
        for (const sel of selText!.split(',').map(s => s.trim()).filter(Boolean)) {
            map.set(sel, { ...(map.get(sel) || {}), ...decls });
        }
    }
    return map;
};

const RULES = parseRules(CSS);

const P = 'html[data-bpb-theme="dark"]';
const fg = (sel: string) => {
    const d = RULES.get(`${P} ${sel}`);
    assert.ok(d && d.color, `theme declares no color for: ${sel}`);
    return d.color;
};
const bg = (sel: string) => {
    const d = RULES.get(`${P} ${sel}`);
    assert.ok(d, `theme has no rule for background selector: ${sel}`);
    const v = d['background-color'] || d.background;
    assert.ok(v, `theme declares no background for: ${sel}`);
    return v.split(/\s+/)[0]!;      // first token of a `background` shorthand
};

// --- The Ascent Beta Filter bar owns its own complete theme ------------------
//
// Its light values and their dark counterparts both live in the STYLE block of
// src/ascent/ascent-filter.ts, as --pbaf-* tokens reassigned under the dark
// scope. Resolving them here means the numbers checked below are the ones the
// browser computes, from the one file that declares them.
const filterSource = await readFile(path.join(root, 'src/ascent/ascent-filter.ts'), 'utf8');
const BAR_CSS = filterSource
    .match(/const STYLE = `([\s\S]*?)\n`;/)![1]!
    .replace(/\/\*[\s\S]*?\*\//g, '');

const BAR_RULES = parseRules(BAR_CSS);
const barTokens = (scope: string): Record<string, string> => Object.fromEntries(Object.entries(BAR_RULES.get(scope) || {})
    .filter(([key]) => key.startsWith('--pbaf-')));
const LIGHT_TOKENS = barTokens(':root');
const DARK_TOKENS = barTokens(P);

const resolveToken = (value: string, tokens: Record<string, string>) => {
    const match = /^var\((--pbaf-[a-z-]+)\)$/.exec((value || '').trim());
    if (!match) return value;
    const resolved = tokens[match[1]!];
    assert.ok(resolved, `no dark value for token ${match[1]}`);
    return resolved;
};
const barFg = (sel: string, tokens = DARK_TOKENS) => {
    const d = BAR_RULES.get(sel);
    assert.ok(d && d.color, `the filter bar declares no color for: ${sel}`);
    return resolveToken(d.color, tokens);
};
const barBg = (sel: string, tokens = DARK_TOKENS) => {
    const d = BAR_RULES.get(sel);
    assert.ok(d, `the filter bar has no rule for background selector: ${sel}`);
    const v = d['background-color'] || d.background;
    assert.ok(v, `the filter bar declares no background for: ${sel}`);
    return resolveToken(v.split(/\s+/)[0]!, tokens);
};

const NORMAL = 4.5;
const LARGE = 3.0;   // >= 18pt, or >= 14pt bold — headings

// name, foreground, background, threshold
const PAIRS: [string, string, string, number][] = [
    ['body text',            fg('body'),                                    bg('body'),                                    NORMAL],
    ['link',                 fg('a:link'),                                  bg('body'),                                    NORMAL],
    ['visited link',         fg('a:visited'),                               bg('body'),                                    NORMAL],
    ['hover link',           fg('a:hover'),                                 bg('body'),                                    NORMAL],
    ['h1',                   fg('h1'),                                      bg('body'),                                    LARGE],
    ['h2',                   fg('h2'),                                      bg('body'),                                    LARGE],
    ['h3',                   fg('h3'),                                      bg('body'),                                    LARGE],
    ['table th',             fg('th'),                                      bg('table.gray'),                              NORMAL],
    ['legacy bgcolor cell',  fg('[bgcolor="#FFFFFF"]'),                     bg('[bgcolor="#FFFFFF"]'),                     NORMAL],
    ['input text',           fg('input:not(.pbaf-control):not(:where(.bpb-map-layers *)):not(:where(.bpb-sun-calculator *))'),                bg('input:not(.pbaf-control):not(:where(.bpb-map-layers *)):not(:where(.bpb-sun-calculator *))'),                NORMAL],
    ['input placeholder',    fg('input::placeholder'),                      bg('input:not(.pbaf-control):not(:where(.bpb-map-layers *)):not(:where(.bpb-sun-calculator *))'),                NORMAL],
    ['filter bar text',      barFg('#pbaf-bar'),                            barBg('#pbaf-bar'),                            NORMAL],
    ['filter label',         barFg('.pbaf-label'),                          barBg('#pbaf-bar'),                            NORMAL],
    ['chip text',            barFg('.pbaf-chip'),                           barBg('.pbaf-chip'),                           NORMAL],
    ['chip hover text',      barFg('.pbaf-chip:hover'),                     barBg('.pbaf-chip'),                           NORMAL],
    ['chip disabled text',   barFg('.pbaf-chip:disabled'),                  barBg('.pbaf-chip'),                           NORMAL],
    ['chip pressed text',    barFg('.pbaf-chip[aria-pressed="true"]'),      barBg('.pbaf-chip[aria-pressed="true"]'),      NORMAL],
    ['chip count',           barFg('.pbaf-chip .pbaf-count'),               barBg('.pbaf-chip'),                           NORMAL],
    ['chip count pressed',   barFg('.pbaf-chip[aria-pressed="true"] .pbaf-count'), barBg('.pbaf-chip[aria-pressed="true"]'), NORMAL],
    ['filter words',         barFg('.pbaf-words'),                          barBg('#pbaf-bar'),                            NORMAL],
    ['filter words input',   barFg('.pbaf-words input'),                    barBg('.pbaf-words input'),                    NORMAL],
    ['month label',          barFg('.pbaf-month'),                          barBg('#pbaf-bar'),                            NORMAL],
    ['month grip',           barFg('.pbaf-month-grip'),                     barBg('#pbaf-bar'),                            NORMAL],
    ['month selection',      barFg('.pbaf-month select'),                   barBg('.pbaf-month select'),                   NORMAL],
    ['active month',         barFg('.pbaf-month select[data-active]'),      barBg('.pbaf-month select[data-active]'),      NORMAL],
    ['filter status',        barFg('.pbaf-status'),                         barBg('#pbaf-bar'),                            NORMAL],
    ['filter status bold',   barFg('.pbaf-status b'),                       barBg('#pbaf-bar'),                            NORMAL],
    ['filter reset',         barFg('.pbaf-reset'),                          barBg('#pbaf-bar'),                            NORMAL],
    ['filter reset hover',   barFg('.pbaf-reset:hover'),                    barBg('.pbaf-reset:hover'),                    NORMAL],
    ['filter reset idle',    barFg('.pbaf-reset[aria-disabled="true"]'),    barBg('#pbaf-bar'),                            NORMAL],
    ['filter note',          barFg('.pbaf-note'),                           barBg('#pbaf-bar'),                            NORMAL],
    ['filter note link',     barFg('#pbaf-bar .pbaf-note a'),               barBg('#pbaf-bar'),                            NORMAL],
    // Every column control, not just the date one: the others used to fall
    // through to the site sheet's blanket button rule and render as grey boxes.
    ['sort control',         barFg('.pbaf-table-sort'),                     bg('table.gray'),                              NORMAL],
    ['sort control hover',   barFg('.pbaf-table-sort:hover'),               bg('table.gray'),                              NORMAL],
];

// The same pairs must also hold in light mode, since one file now declares both.
const LIGHT_PAIRS: [string, string, string, number][] = [
    ['light filter bar text', barFg('#pbaf-bar', LIGHT_TOKENS),             barBg('#pbaf-bar', LIGHT_TOKENS),              NORMAL],
    ['light chip text',       barFg('.pbaf-chip', LIGHT_TOKENS),            barBg('.pbaf-chip', LIGHT_TOKENS),             NORMAL],
    ['light chip pressed',    barFg('.pbaf-chip[aria-pressed="true"]', LIGHT_TOKENS), barBg('.pbaf-chip[aria-pressed="true"]', LIGHT_TOKENS), NORMAL],
    ['light filter status',   barFg('.pbaf-status', LIGHT_TOKENS),          barBg('#pbaf-bar', LIGHT_TOKENS),              NORMAL],
    ['light filter reset',    barFg('.pbaf-reset', LIGHT_TOKENS),           barBg('#pbaf-bar', LIGHT_TOKENS),              NORMAL],
];

test('every dark-theme text/background pair meets WCAG AA', () => {
    for (const [name, f, b, min] of [...PAIRS, ...LIGHT_PAIRS]) {
        const ratio = contrast(f, b);
        assert.ok(
            ratio >= min,
            `${name}: ${f} on ${b} = ${ratio.toFixed(2)}:1 (need ${min}:1)`,
        );
    }
});

// WCAG 2.1 SC 1.4.11 Non-text Contrast: focus indicators and other UI component
// boundaries need 3:1. The text table above cannot see these — an `outline` is
// not a `color` — which is how a 2.38:1 focus ring shipped.
const NON_TEXT = 3.0;
const outline = (sel: string, tokens = DARK_TOKENS) => {
    const d = BAR_RULES.get(sel);
    assert.ok(d && d.outline, `the filter bar declares no outline for: ${sel}`);
    return resolveToken(d.outline.trim().split(/\s+/).pop()!, tokens);
};

// A ring is drawn outside its control, so it is checked against the surface
// behind it: the bar for the bar's own controls, the dark table for the column
// controls that live in the ascent table's header.
const FOCUS_PAIRS: [string, string, string][] = [
    ['chip focus ring',        outline('.pbaf-chip:focus-visible'),        barBg('#pbaf-bar')],
    ['reset focus ring',       outline('.pbaf-reset:focus-visible'),       barBg('#pbaf-bar')],
    ['words input focus ring', outline('.pbaf-words input:focus-visible'), barBg('#pbaf-bar')],
    ['month focus ring',       outline('.pbaf-month select:focus-visible'), barBg('#pbaf-bar')],
    ['month grip focus ring',  outline('.pbaf-month-grip:focus-visible'),   barBg('#pbaf-bar')],
    ['sort control focus ring', outline('.pbaf-table-sort:focus-visible'), bg('table.gray')],
    ['light chip focus ring',  outline('.pbaf-chip:focus-visible', LIGHT_TOKENS),  barBg('#pbaf-bar', LIGHT_TOKENS)],
    ['light reset focus ring', outline('.pbaf-reset:focus-visible', LIGHT_TOKENS), barBg('#pbaf-bar', LIGHT_TOKENS)],
    ['light words focus ring', outline('.pbaf-words input:focus-visible', LIGHT_TOKENS), barBg('#pbaf-bar', LIGHT_TOKENS)],
    ['light month focus ring', outline('.pbaf-month select:focus-visible', LIGHT_TOKENS), barBg('#pbaf-bar', LIGHT_TOKENS)],
    ['light sort focus ring',  outline('.pbaf-table-sort:focus-visible', LIGHT_TOKENS), '#ffffff'],
];

test('every focus indicator meets WCAG 2.1 non-text contrast', () => {
    for (const [name, ring, surface] of FOCUS_PAIRS) {
        const ratio = contrast(ring, surface);
        assert.ok(
            ratio >= NON_TEXT,
            `${name}: ${ring} on ${surface} = ${ratio.toFixed(2)}:1 (need ${NON_TEXT}:1)`,
        );
    }

    // Every focus-visible rule the bar declares must be covered above, so a new
    // control cannot add an unchecked ring.
    const declared = [...BAR_RULES.keys()].filter(sel => sel.includes(':focus-visible'));
    assert.ok(declared.length >= 4, 'expected the bar to declare focus rings');
    for (const selector of declared) {
        assert.ok(FOCUS_PAIRS.some(([, ring]) => ring === outline(selector)),
            `${selector} declares a focus ring that no pair above checks`);
    }
});

test('the native basemap picker keeps readable text and keyboard focus in dark mode', () => {
    assert.ok(contrast(fg('#selmap'), bg('#selmap')) >= NORMAL);
    for (const choice of ['#selmap option', '#selmap optgroup']) assert.ok(contrast(fg(choice), bg(choice)) >= NORMAL);
    const ring = RULES.get(`${P} #selmap:focus-visible`)!.outline!.split(/\s+/).pop()!;
    assert.ok(contrast(ring, bg('#selmap')) >= NON_TEXT);
});

test('map overlays use the BPB panel palette with readable control text in both themes', async () => {
    const panel = await readFile(path.join(root, 'src/theme/panel.css'), 'utf8');
    const palette = new Map([...panel.matchAll(/(--(?:light|dark)-[\w-]+):\s*(#[\da-f]+);/g)].map(([, name, value]) => [name!, value!]));
    const css = await readFile(path.join(root, 'src/maps/map-layers.css'), 'utf8');
    const rules = parseRules(css.replace(/\/\*[\s\S]*?\*\//g, ''));
    assert.equal(bg('#selmap'), palette.get('--dark-input-bg'), 'the neighboring native picker follows BPB inputs');
    assert.equal(bg('#selboxdiv'), palette.get('--dark-card'));
    for (const theme of ['light', 'dark']) {
        const tokens = rules.get(theme === 'light' ? '.bpb-map-layers' : ".bpb-map-layers[data-theme='dark']")!;
        for (const [mapToken, panelToken] of Object.entries({ paper: 'card', ink: 'text', muted: 'sub', border: 'border', accent: theme === 'light' ? 'accent' : 'link', 'input-bg': 'input-bg', 'input-border': 'input-border' })) {
            assert.equal(tokens[`--bpb-layer-${mapToken}`], palette.get(`--${theme}-${panelToken}`), `${theme} ${mapToken} follows BPB's palette`);
        }
        for (const token of ['ink', 'muted', 'accent']) assert.ok(contrast(tokens[`--bpb-layer-${token}`]!, tokens['--bpb-layer-paper']!) >= NORMAL, `${theme} ${token} contrast`);
        assert.ok(contrast(tokens['--bpb-layer-focus']!, tokens['--bpb-layer-paper']!) >= NON_TEXT);
    }
});

test('the GPX analyzer panel has one theming system, not two', async () => {
    const { gpxPanelCss } = await import('../../src/gpx/gpx-panel-css.ts');
    const panelRules = parseRules(gpxPanelCss.replace(/\/\*[\s\S]*?\*\//g, ''));
    const light = Object.fromEntries(Object.entries(panelRules.get('#bpb-gpx-analysis') || {})
        .filter(([key]) => key.startsWith('--bpb-gpx-')));
    const dark = Object.fromEntries(Object.entries(panelRules.get('#bpb-gpx-analysis[data-theme="dark"]') || {})
        .filter(([key]) => key.startsWith('--bpb-gpx-')));

    assert.ok(Object.keys(light).length >= 7, 'the panel palette should be tokenised');
    for (const name of Object.keys(light)) assert.ok(dark[name], `${name} has no dark value`);
    for (const name of Object.keys(dark)) assert.ok(light[name], `${name} has no light value`);

    // The panel and the floating 3D toggle beside it are steered by the same
    // attribute; the panel used to be painted from a JS palette instead.
    const analyzer = await readFile(path.join(root, 'src/gpx/gpx-analyzer.ts'), 'utf8');
    assert.match(analyzer, /container\.dataset\.theme = theme;[\s\S]{0,80}terrainButton\.dataset\.theme = theme;/,
        'one data-theme drives the whole surface');
    assert.doesNotMatch(analyzer, /panelBg|panelBorder|selBorder/,
        'the DOM palette must not survive alongside the stylesheet');
    // Chart.js takes colours as JS options, so that palette legitimately stays.
    assert.match(analyzer, /CHART_PALETTES/);

    // Text pairs the panel paints, in dark.
    const pairs: [string, string, string, number][] = [
        ['panel text', dark['--bpb-gpx-text']!, dark['--bpb-gpx-panel-bg']!, NORMAL],
        ['panel sub text', dark['--bpb-gpx-sub']!, dark['--bpb-gpx-panel-bg']!, NORMAL],
        ['panel muted text', dark['--bpb-gpx-muted']!, dark['--bpb-gpx-panel-bg']!, NORMAL],
        ['panel input text', dark['--bpb-gpx-text']!, dark['--bpb-gpx-input-bg']!, NORMAL],
    ];
    for (const [name, foreground, background, minimum] of pairs) {
        const ratio = contrast(foreground, background);
        assert.ok(ratio >= minimum,
            `${name}: ${foreground} on ${background} = ${ratio.toFixed(2)}:1 (need ${minimum}:1)`);
    }
});

test('every filter-bar theme token has a dark counterpart', () => {
    // The invariant that retires F13's failure class: the bar's theme has one
    // owner, so a control cannot ship with a light value and no dark one.
    assert.ok(Object.keys(LIGHT_TOKENS).length >= 20, 'the bar palette should be tokenised');
    for (const name of Object.keys(LIGHT_TOKENS)) {
        assert.ok(DARK_TOKENS[name], `${name} has no dark value`);
    }
    for (const name of Object.keys(DARK_TOKENS)) {
        assert.ok(LIGHT_TOKENS[name], `${name} has a dark value but no light one`);
    }

    // ...and every colour the bar paints goes through a token, so none can be
    // hardcoded past the dark reassignment.
    for (const [selector, declarations] of BAR_RULES) {
        if (selector === ':root' || selector === P) continue;
        for (const property of [
            'color', 'background', 'background-color',
            'border', 'border-color', 'outline', 'box-shadow',
        ]) {
            const value = declarations[property];
            if (!value || /^(?:transparent|none|0)$/.test(value)) continue;
            assert.match(value, /var\(--pbaf-/,
                `${selector} { ${property} } must use a --pbaf-* token, not ${value}`);
        }
    }

    // The site-wide sheet must not take the bar's theme back over.
    assert.doesNotMatch(CSS, /\.pbaf-(?!control)/,
        'src/theme/site-dark-css.ts must not declare filter-bar rules again');
});

test('the backup control light preference overrides every dark semantic color', async () => {
    const css = await readFile(path.join(root, 'src/ascent/ascent-backup.css'), 'utf8');
    const lightSelectors = new Set(Array.from(
        css.matchAll(/:root\[data-bpb-theme="light"\]\s+([^,{]+)\s*\{/g),
        match => match[1]!.trim(),
    ));
    for (const selector of [
        '.bpb-gh-control', '.bpb-gh-ok', '.bpb-gh-err', '.bpb-gh-link',
        '.bpb-gh-btn', '.bpb-gh-btn:hover:not(:disabled)', '.bpb-gh-btn:focus-visible',
    ]) {
        assert.ok(lightSelectors.has(selector), `${selector} must override OS-dark colors when the extension theme is light`);
    }

    assert.ok(contrast('#2f6b3f', '#ffffff') >= NORMAL, 'light success text must meet AA');
    assert.ok(contrast('#b42318', '#ffffff') >= NORMAL, 'light error text must meet AA');
});

// The popup used to carry its own light and dark palette, and this guard read
// the colours straight out of popup.css. Every extension panel now paints from
// src/theme/panel.css, so the guard follows the palette: one pass here covers
// the popup, Settings, and Photo Topos, and a new panel inherits the coverage
// instead of needing its own case.
test('the shared panel palette keeps its text contrast in both themes', async () => {
    const css = (await readFile(path.join(root, 'src/theme/panel.css'), 'utf8'))
        .replace(/\/\*[\s\S]*?\*\//g, '');
    const tokens = new Map(
        [...css.matchAll(/(--[a-z-]+):\s*(#[0-9a-fA-F]{3,6})\s*;/g)].map(([, name, value]) => [name!, value!]));
    // Mirrors color-mix(in srgb, <a> <pct>%, <b>) for the tinted surfaces the
    // panels paint cues and pressed states on.
    const mix = (a: string, b: string, percent: number) => {
        const parse = (hex: string) => {
            const h = hex.replace('#', '');
            const full = h.length === 3 ? h.split('').map(x => x + x).join('') : h;
            return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
        };
        const [x, y] = [parse(a), parse(b)];
        return `#${x!.map((value, i) => Math.round(value * percent + y![i]! * (1 - percent))
            .toString(16).padStart(2, '0')).join('')}`;
    };

    for (const theme of ['light', 'dark']) {
        const token = (name: string) => {
            const value = tokens.get(`--${theme}-${name}`) || tokens.get(`--${name}`);
            assert.ok(value, `the palette must declare ${theme} ${name}`);
            return value;
        };
        const confidence = { strong: token('strong'), strongBg: token('strong-bg'),
            probable: token('probable'), probableBg: token('probable-bg') };
        const pairs: [string, string, string, number][] = [
            ['body text', token('text'), token('bg'), NORMAL],
            ['card text', token('text'), token('card'), NORMAL],
            ['secondary text on a card', token('sub'), token('card'), NORMAL],
            ['secondary text on the page', token('sub'), token('bg'), NORMAL],
            ['link on a card', token('link'), token('card'), NORMAL],
            ['link on the page', token('link'), token('bg'), NORMAL],
            // The filled primary: its label is 13-14px, so it is normal text.
            ['primary button label', token('accent-fg'), token('accent'), NORMAL],
            ['failure text', token('danger'), token('danger-bg'), NORMAL],
            ['text inside a danger block', token('text'), token('danger-bg'), NORMAL],
            ['photo recovery notice', token('experimental-text'), token('experimental-bg'), NORMAL],
            ['strong match chip', confidence.strong, confidence.strongBg, NORMAL],
            ['probable match chip', confidence.probable, confidence.probableBg, NORMAL],
            // Cues drawn on an accent wash use --link, the accent that stays
            // legible as text; --accent itself is too close to its own tint.
            ['accent cue on a tinted card', token('link'), mix(token('accent'), token('card'), 0.13), NORMAL],
            ['active nav item', token('text'), mix(token('accent'), token('card'), 0.15), NORMAL],
        ];
        for (const [name, foreground, surface, minimum] of pairs) {
            const ratio = contrast(foreground, surface);
            assert.ok(ratio >= minimum,
                `${theme} ${name}: ${foreground} on ${surface} = ${ratio.toFixed(2)}:1`);
        }
        // The accent also carries meaning on its own — the focus ring and the
        // filled primary against the page — which is a non-text 3:1 boundary.
        for (const [name, surface] of [['page', token('bg')], ['card', token('card')]] as const) {
            const ratio = contrast(token('accent'), surface);
            assert.ok(ratio >= LARGE,
                `${theme} accent against the ${name}: ${ratio.toFixed(2)}:1`);
        }
    }
});

// A panel that re-declares a palette token has started a second palette, and
// the guard above would stop seeing what it actually paints.
test('no extension panel stylesheet declares a palette of its own', async () => {
    for (const sheet of ['options/options.css', 'photos/photos.css', 'popup/popup.css']) {
        const css = (await readFile(path.join(root, sheet), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
        assert.doesNotMatch(css, /^\s*--(bg|card|border|text|sub|accent|link|danger|shadow|strong|probable)[a-z-]*:/m,
            `${sheet} must take its palette from src/theme/panel.css`);
        assert.doesNotMatch(css, /\[data-bpb-theme/,
            `${sheet} must leave theme resolution to src/theme/panel.css`);
    }
});

test('dark theme preserves the native mountain motif behind page content', () => {
    const body = RULES.get(`${P} body`)!;
    const motif = RULES.get(`${P} body::before`)!;

    assert.equal(body['background-image'], 'none', 'the opaque native tile must not paint directly');
    assert.equal(body.position, 'relative', 'the body must contain the decorative layer');
    assert.equal(body['z-index'], '0', 'the body must isolate the negative decorative layer');
    assert.equal(motif['background-image'], 'url("/image/mewallp.gif")');
    assert.equal(motif['background-repeat'], 'repeat');
    assert.match(motif.filter!, /invert\(1\).*brightness\(4\)/);
    assert.equal(motif['mix-blend-mode'], 'screen');
    assert.ok(Number(motif.opacity) <= 0.1, 'the motif must remain subordinate to text');
    assert.equal(motif['z-index'], '-1', 'the motif must paint behind page content');
    assert.equal(motif['pointer-events'], 'none', 'the motif must never intercept input');
});

// The header banner sits on the untouched, light header.jpg photo. Its links
// must stay dark, not the light-on-dark link color used elsewhere (which washed
// out over the photo — the bug this guards against). A solid contrast target is
// undefined over a photo, so we require the text to read against white as a
// proxy for the light image.
test('header banner links stay dark enough for the light header.jpg photo', () => {
    const bannerLinks = [
        '.mainbanner a:link', '.mainbanner a:visited', '.mainbanner a:hover',
        '.mainmenu a:link', '.mainmenu a:visited', '.mainmenu a:hover',
    ];
    for (const sel of bannerLinks) {
        const color = fg(sel);
        assert.notEqual(
            color.toLowerCase(), fg('a:link').toLowerCase(),
            `${sel} must not use the body link color over the light banner photo`,
        );
        const ratio = contrast(color, '#ffffff');
        assert.ok(
            ratio >= NORMAL,
            `${sel}: ${color} vs white (light photo proxy) = ${ratio.toFixed(2)}:1 (need ${NORMAL}:1)`,
        );
    }
});

test('header navigation stays readable while the banner image is unavailable', async t => {
    for (const page of ['home-default.html', 'climber-home.html']) {
        const dom = new FixtureDom(await readFile(path.join(root, 'test/fixtures/pages', page), 'utf8'));
        t.after(() => dom.window.close());
        const { document, getComputedStyle } = dom.window;
        const banner = document.querySelector('.mainbanner')!.closest('table')!;
        const image = getComputedStyle(banner).backgroundImage;
        assert.match(image, /header\.jpg/);
        const original = getComputedStyle(banner).backgroundColor;
        document.head.append(Object.assign(document.createElement('style'), { textContent: darkCss }));
        document.documentElement.dataset.bpbTheme = 'dark';
        const fallback = parseColor(getComputedStyle(banner).backgroundColor)!;
        const background = fallback.a ? fallback : parseColor(getComputedStyle(document.body).backgroundColor)!;
        for (const selector of ['.mainbanner a', '.mainmenu a']) {
            const color = parseColor(getComputedStyle(banner.querySelector(selector)!).color)!;
            const ratio = contrastRatio(color, background);
            assert.ok(ratio >= NORMAL, `${page} ${selector} without photo: ${ratio.toFixed(2)}:1`);
        }
        assert.equal(getComputedStyle(banner).backgroundImage, image);
        document.documentElement.dataset.bpbTheme = 'light';
        assert.equal(getComputedStyle(banner).backgroundColor, original);
    }
});

test('generic dark form styling preserves report-editor color samples', t => {
    const dom = new FixtureDom(`<!doctype html>
        <html data-bpb-theme="dark">
        <head><style>${darkCss}</style></head>
        <body>
            <button id="generic">Save</button>
            <button id="swatch" class="bpb-re-swatch" style="background:firebrick"></button>
        </body>
        </html>`);
    t.after(() => dom.window.close());
    const style = (id: string) => dom.window.getComputedStyle(dom.window.document.getElementById(id));

    assert.equal(style('generic').backgroundColor, 'rgb(43, 47, 52)');
    assert.equal(style('swatch').backgroundColor, 'rgb(178, 34, 34)');
});

// Guard against contrast-checking dead CSS: every selector the pairs target
// must match a real element in the captured fixtures.
test('contrast pairs are grounded in real fixtures', async t => {
    const homeDom = new FixtureDom(await readFile(path.join(root, 'test/fixtures/pages/home-default.html'), 'utf8'));
    const climberDom = new FixtureDom(await readFile(path.join(root, 'test/fixtures/pages/climber-home.html'), 'utf8'));
    const peakDom = await loadPageWithBar('2296-rainier-default-recent-year.html', {
        url: 'https://www.peakbagger.com/climber/PeakAscents.aspx?pid=2296',
    });
    t.after(() => {
        homeDom.window.close();
        climberDom.window.close();
        peakDom.window.close();
    });
    const home = homeDom.window.document;
    const climber = climberDom.window.document;
    const peak = peakDom.window.document;

    const matches = (doc: Pick<Document, 'querySelector'>, sel: string) => doc.querySelector(sel) !== null;
    const anywhere = (sel: string) => matches(home, sel) || matches(climber, sel) || matches(peak, sel);

    // Shared site chrome + content, across either capture.
    for (const sel of [
        '.mainbanner a', '.mainmenu a', 'a', 'table.gray', 'h1', 'h2', 'th', 'input',
        '[style*="; color: maroon" i]',
    ]) {
        assert.ok(anywhere(sel), `no fixture element matches "${sel}"`);
    }
    // Filter bar is injected by ascent-filter.js onto the PeakAscents page.
    // `.pbaf-note` is omitted here: it renders only on the condensed
    // "Most Recent Year" view (ascent-filter's compact-notice branch), which no
    // current capture exercises — its colors are still contrast-checked above.
    for (const sel of [
        '#pbaf-bar', '.pbaf-chip', '.pbaf-label', '.pbaf-count', '.pbaf-status', '.pbaf-reset',
        '.pbaf-date-sort', '.pbaf-table-sort', '.pbaf-control',
    ]) {
        assert.ok(matches(peak, sel), `filter bar element missing from fixture: "${sel}"`);
    }

    // Nothing in the bar's stylesheet may target an element the code no longer
    // creates: a `.pbaf-divider` rule outlived its element and shipped for
    // months without anything catching it.
    const RENDERED_ONLY_ON_COMPACT_VIEW = new Set(['.pbaf-note']);
    const styled = new Set<string>();
    for (const selector of BAR_RULES.keys()) {
        for (const [, className] of selector.matchAll(/\.(pbaf-[a-z-]+)/g)) styled.add(`.${className}`);
    }
    assert.ok(styled.size >= 10, 'expected the bar stylesheet to name several classes');
    for (const selector of styled) {
        if (RENDERED_ONLY_ON_COMPACT_VIEW.has(selector)) continue;
        assert.ok(matches(peak, selector),
            `the filter-bar stylesheet styles "${selector}", which no fixture element matches`);
    }
});
