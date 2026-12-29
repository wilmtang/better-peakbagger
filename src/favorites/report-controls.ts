// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

export interface ReportControlRuntimeApi {
    runtime: {
        getURL(path: string): string;
    };
}

export interface RevealCounts {
    ignored: readonly unknown[];
    ignoredMatches: number;
}

export const reportStyle = (doc: Document): void => {
    if (doc.getElementById('bpb-report-visibility-style')) return;
    const style = doc.createElement('style'); style.id = 'bpb-report-visibility-style';
    style.textContent = `
.bpb-report-tools { font:13px/1.4 Arial,sans-serif; color:#595959; display:flex; align-items:flex-start; flex-wrap:wrap; gap:4px 10px; margin:8px 0; max-width:100%; }
.bpb-report-tools button { min-height:32px; padding:5px 8px; border:0; border-radius:3px; background:transparent; color:#000080; font:inherit; cursor:pointer; }
.bpb-report-tools button:focus-visible { outline:2px solid #1f5597; outline-offset:2px; }
.bpb-report-tools button:disabled { cursor:wait; }
.bpb-report-tools button[aria-busy="true"] { cursor:wait; }
.bpb-account-recovery { display:inline-flex; flex-wrap:wrap; gap:4px 10px; }
.bpb-account-recovery a { min-height:32px; display:inline-flex; align-items:center; }
.bpb-list-error { flex-basis:100%; }
#bpb-ascent-report-tools button[aria-controls] { min-inline-size:9em; flex-shrink:0; white-space:nowrap; }
.bpb-report-tools .bpb-report-reveal { min-inline-size:calc(9em + var(--bpb-report-count-width, 0ch)); flex-shrink:0; white-space:nowrap; }
/* The site's dark-theme button repaint must not promote this secondary action. */
#bpb-peak-report-tools .bpb-report-reveal { background:transparent !important; border:0 !important; color:#595959 !important; font-size:12px; }
#bpb-peak-report-tools .bpb-report-reveal:hover { text-decoration:underline; text-underline-offset:3px; }
.bpb-report-tools .bpb-report-favorites { border:1px solid #8c8c8c; background:#ffffff; }
.bpb-report-tools .bpb-report-favorites[aria-pressed="true"] { background:#e9eff7; border-color:#1f5597; color:#1f5597; }
.bpb-report-table-wrap { width:0; min-width:100%; overflow-x:auto; }
.bpb-report-status { color:#595959; font-size:12px; }
.bpb-report-utilities { display:flex; align-items:flex-start; flex-wrap:wrap; gap:4px 10px; }
.bpb-report-utilities .bpb-report-status { flex-basis:100%; order:1; }
.bpb-report-tools [hidden], .bpb-report-empty[hidden] { display:none; }
.bpb-report-empty { font:13px/1.5 Arial,sans-serif; padding:8px 0; }
.bpb-report-empty button { min-height:32px; }
html[data-bpb-theme="dark"] .bpb-report-tools { color:#b6b0a6; }
html[data-bpb-theme="dark"] .bpb-report-tools button { color:#7ab6ff; }
html[data-bpb-theme="dark"] .bpb-report-status { color:#b6b0a6; }
html[data-bpb-theme="dark"] #bpb-peak-report-tools .bpb-report-reveal { color:#b6b0a6 !important; }
html[data-bpb-theme="dark"] .bpb-report-tools .bpb-report-favorites { background:#2b2f34; border-color:#74787c; }
html[data-bpb-theme="dark"] .bpb-report-tools .bpb-report-favorites[aria-pressed="true"] { background:#26364a; border-color:#7ab6ff; color:#7ab6ff; }
html[data-bpb-theme="dark"] .bpb-report-tools button:focus-visible { outline-color:#7ab6ff; }
@media(max-width:600px) { .bpb-report-utilities { flex-basis:100%; } }
`;
    doc.head.append(style);
};
export const utilityButton = (
    doc: Document,
    label: string,
    handler: (event: MouseEvent) => void,
): HTMLButtonElement => {
    const button = doc.createElement('button'); button.type = 'button'; button.textContent = label;
    button.addEventListener('click', handler); return button;
};
export const accountRecovery = (doc: Document, api: ReportControlRuntimeApi): HTMLSpanElement => {
    const group = doc.createElement('span'); group.className = 'bpb-account-recovery'; group.hidden = true;
    const signIn = doc.createElement('a'); signIn.textContent = 'Sign in to Peakbagger';
    signIn.href = new URL('/Default.aspx', doc.location.href).href;
    const custom = doc.createElement('a'); custom.textContent = 'Use custom favorites…';
    custom.href = api.runtime.getURL('options/favorites.html');
    for (const link of [signIn, custom]) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    group.append(signIn, custom); return group;
};
export const paintReveal = (
    button: HTMLElement,
    status: HTMLElement,
    counts: RevealCounts,
    reveal: boolean,
    noun = 'reports',
): void => {
    const n = counts.ignored.length;
    button.classList.add('bpb-report-reveal');
    button.style.setProperty('--bpb-report-count-width', `${Math.max(0, String(n).length - 1)}ch`);
    button.hidden = n === 0;
    button.setAttribute('aria-pressed', String(reveal));
    button.textContent = `${reveal ? 'Hide' : 'Show'} ignored · ${n}`;
    button.setAttribute('aria-label', `${reveal ? 'Hide' : 'Show'} ${n} ignored ${noun}`);
    status.textContent = counts.ignoredMatches === n ? ''
        : counts.ignoredMatches === 0 ? 'None match filters' : `${counts.ignoredMatches} ${counts.ignoredMatches === 1 ? 'matches' : 'match'} filters`;
    status.hidden = n === 0 || !status.textContent;
    button.setAttribute('aria-description', reveal ? `${n} ignored ${noun} included; 0 hidden by ignore.`
        : `${n} ${noun} hidden because you ignored their climbers; ${counts.ignoredMatches} ${counts.ignoredMatches === 1 ? 'matches' : 'match'} current filters.`);
};
