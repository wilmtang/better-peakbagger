// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — device-local Open-Meteo API key setting.
//
// The worker owns the credential (`src/background/open-meteo-routes.ts`); this
// page only configures it. Like the ImgBB key, a saved key is never read back:
// the status line reports whether one exists and the field stays entry-only.
// Save checks the key with one request to Open-Meteo before storing it, so a
// typo is caught here rather than discovered as missing weather later.

import { openMeteoKey as Key } from '../src/weather/open-meteo-key.ts';
import { runtimeMessage as RuntimeMessage } from '../src/ui/runtime-message.ts';
import { optionsUtils as OptionsUtils } from './options-utils.ts';

interface KeyIssue { at?: unknown; reason?: unknown; route?: unknown }

const FREE_STATUS = 'Using Open-Meteo’s free service.';
const SET_STATUS = 'Using your Open-Meteo plan on this device.';
const SAVED_STATUS = 'An Open-Meteo key is saved on this device.';

// One sentence for the reserved status column; Open-Meteo's own wording, which
// can be long, goes in the detail line below the controls.
const issueText = (issue: KeyIssue | null | undefined): { status: string; detail: string | null } | null => {
    if (!issue || typeof issue.at !== 'string' || !Key.isRoute(issue.route)) return null;
    const at = new Date(issue.at);
    if (Number.isNaN(at.getTime())) return null;
    const when = at.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return {
        status: `Open-Meteo declined this key for ${Key.ROUTE_LABELS[issue.route]} on ${when}. The free service was used.`,
        detail: typeof issue.reason === 'string' && issue.reason ? `Open-Meteo said: “${issue.reason}”` : null,
    };
};

export const initOpenMeteoKey = ({ extensionApi = globalThis.browser || globalThis.chrome, flash }: { extensionApi?: typeof chrome; flash?: (message: string) => void } = {}) => {
    const keyEl = document.getElementById('open-meteo-key') as HTMLInputElement;
    const saveEl = document.getElementById('open-meteo-key-save') as HTMLElement;
    const removeEl = document.getElementById('open-meteo-key-remove') as HTMLElement;
    const statusEl = document.getElementById('open-meteo-key-status') as HTMLElement;
    const detailEl = document.getElementById('open-meteo-key-detail') as HTMLElement;
    if (!extensionApi?.runtime || OptionsUtils.logMissingElements('Open-Meteo key setting', {
        'open-meteo-key': keyEl,
        'open-meteo-key-save': saveEl,
        'open-meteo-key-remove': removeEl,
        'open-meteo-key-status': statusEl,
        'open-meteo-key-detail': detailEl,
    })) return { refresh: async () => {} };

    const send = RuntimeMessage.bind(extensionApi);
    let busy = false;
    let revision = 0;

    // Unchanged text is not rewritten, so a focus refresh does not make the
    // live region announce the same state again.
    const setStatus = (message: string, tone = '', detail: string | null = null) => {
        if (statusEl.textContent !== message) statusEl.textContent = message;
        statusEl.classList.toggle('is-set', tone === 'set');
        statusEl.classList.toggle('is-error', tone === 'error');
        if (detailEl.textContent !== (detail ?? '')) detailEl.textContent = detail ?? '';
        detailEl.hidden = !detail;
    };

    // aria-disabled keeps focus on the pressed button through the check; the
    // busy guard below is what actually blocks a second activation.
    const setBusy = (value: boolean) => {
        busy = value;
        OptionsUtils.setButtonBusy(saveEl, value);
        OptionsUtils.setButtonBusy(removeEl, value);
    };

    const render = (configured: boolean, issue?: KeyIssue | null) => {
        removeEl.hidden = !configured;
        const problem = configured ? issueText(issue) : null;
        if (problem) setStatus(problem.status, 'error', problem.detail);
        else if (configured) setStatus(SET_STATUS, 'set');
        else setStatus(FREE_STATUS);
    };

    // The non-secret flag saved beside the key, read without the worker:
    // true or false, or null when storage itself cannot be read.
    const readKeyedFlag = async (): Promise<boolean | null> => {
        try {
            const local = extensionApi.storage?.local;
            if (!local) return null;
            const result = await local.get(Key.FLAG_KEY) as Record<string, unknown> | undefined;
            return result?.[Key.FLAG_KEY] === true;
        } catch {
            return null;
        }
    };

    const refresh = async () => {
        if (busy) return;
        const expected = ++revision;
        const response = await send<{ ok?: boolean; configured?: boolean; issue?: KeyIssue | null }>({ type: 'OPEN_METEO_STATUS' });
        if (expected !== revision || busy) return;
        if (response?.ok) {
            render(!!response.configured, response.issue);
            return;
        }
        // The worker can miss a reply (restarting, or older than this page
        // after an update). Whether a key is saved does not depend on it, so
        // no key never reads as an error; only an unreadable state does.
        const keyed = await readKeyedFlag();
        if (expected !== revision || busy) return;
        if (keyed === false) {
            render(false);
            return;
        }
        if (keyed) {
            // The flag proves a key is saved, not that Open-Meteo still
            // accepts it: a recorded decline is readable only by the worker.
            removeEl.hidden = false;
            setStatus(SAVED_STATUS);
            return;
        }
        // Unknown state must still offer local removal.
        removeEl.hidden = false;
        setStatus('The key could not be checked. Reload Settings and try again.', 'error');
    };

    const save = async () => {
        if (busy) return;
        const key = Key.clean(keyEl.value);
        if (!key) {
            setStatus('Enter the API key from Open-Meteo, with no spaces.', 'error');
            keyEl.focus();
            return;
        }
        revision++; setBusy(true);
        setStatus('Checking the key with Open-Meteo…');
        try {
            const response = await send<{ ok?: boolean; error?: { message?: string } }>({ type: 'OPEN_METEO_SAVE_KEY', key });
            if (!response?.ok) {
                setStatus(response?.error?.message || 'The key could not be saved. Try again.', 'error');
                return;
            }
            if (Key.clean(keyEl.value) === key) keyEl.value = '';
            render(true);
            flash?.('Open-Meteo key saved');
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (busy) return;
        revision++; setBusy(true);
        setStatus('Removing key…');
        try {
            const response = await send({ type: 'OPEN_METEO_REMOVE_KEY' });
            if (!response?.ok) {
                setStatus('The key could not be removed. Try Remove key again.', 'error');
                return;
            }
            keyEl.value = '';
            if (document.activeElement === removeEl) saveEl.focus({ preventScroll: true });
            render(false);
            flash?.('Open-Meteo key removed. Weather uses the free service.');
        } finally {
            setBusy(false);
        }
    };

    saveEl.addEventListener('click', () => { void save(); });
    removeEl.addEventListener('click', () => { void remove(); });
    keyEl.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); void save(); }
    });
    // A weather card can record a declined key while Settings stays open.
    window.addEventListener('focus', () => { void refresh(); });

    void refresh();
    return { refresh };
};
