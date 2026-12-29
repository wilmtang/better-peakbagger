// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — device-local ImgBB API key setting.
//
// The same worker routes the photo page uses own the credential; this page
// only configures it. A saved key is never read back here — the status line
// reports whether one exists, and the field stays entry-only. The optional
// api.imgbb.com permission can be requested when saving or independently
// for a saved key, for example after importing settings.

import { imgbbClient as ImgbbClient } from '../src/photos/imgbb-client.ts';
import { runtimeMessage as RuntimeMessage } from '../src/ui/runtime-message.ts';
import { optionsUtils as OptionsUtils } from './options-utils.ts';

export const IMGBB_ORIGINS = ['https://api.imgbb.com/*'];

export const initImgbbKey = ({ extensionApi = globalThis.browser || globalThis.chrome, flash }: { extensionApi?: typeof chrome; flash?: (message: string) => void } = {}) => {
    const keyEl = document.getElementById('imgbb-key') as HTMLInputElement;
    const saveEl = document.getElementById('imgbb-key-save') as HTMLElement;
    const grantEl = document.getElementById('imgbb-grant') as HTMLElement;
    const removeEl = document.getElementById('imgbb-key-remove') as HTMLElement;
    const statusEl = document.getElementById('imgbb-key-status') as HTMLElement;
    if (!extensionApi?.runtime || OptionsUtils.logMissingElements('ImgBB key setting', {
        'imgbb-key': keyEl,
        'imgbb-key-save': saveEl,
        'imgbb-grant': grantEl,
        'imgbb-key-remove': removeEl,
        'imgbb-key-status': statusEl,
    })) return { refresh() {} };

    const send = RuntimeMessage.bind(extensionApi);
    let busy = false;
    let revision = 0;

    const setStatus = (message: string, tone = '') => {
        statusEl.textContent = message;
        statusEl.classList.toggle('is-set', tone === 'set');
        statusEl.classList.toggle('is-error', tone === 'error');
    };

    const setBusy = (value: boolean) => {
        busy = value;
        OptionsUtils.setButtonBusy(saveEl, value);
        OptionsUtils.setButtonBusy(grantEl, value);
        OptionsUtils.setButtonBusy(removeEl, value);
    };

    const showGrant = (visible: boolean) => {
        if (!visible && document.activeElement === grantEl) statusEl.focus({ preventScroll: true });
        grantEl.hidden = !visible;
    };

    const render = (status: { configured: boolean; permissionGranted: boolean } | null, requested = false) => {
        // Keep local cleanup available even when the worker cannot check the key.
        const noKey = status?.configured === false;
        if (noKey && document.activeElement === removeEl) saveEl.focus({ preventScroll: true });
        removeEl.hidden = noKey;
        if (!status) setStatus('The key could not be checked. Reload Settings and try again.', 'error');
        else if (!status.configured) setStatus('No key saved on this device.');
        else if (status.permissionGranted) setStatus('ImgBB is configured on this device.', 'set');
        else if (requested) setStatus('Uploads still need access to api.imgbb.com.', 'error');
        else setStatus('Key saved. Uploads need access to api.imgbb.com.', 'error');
        showGrant(!!status?.configured && !status.permissionGranted);
    };

    // What the worker's status reports, read without it: the non-secret flag
    // saved beside the key, and the host permission. Null when unknown,
    // including before the worker has recorded the flag.
    const readLocalStatus = async (): Promise<{ configured: boolean; permissionGranted: boolean } | null> => {
        try {
            const local = extensionApi.storage?.local;
            if (!local) return null;
            const flag = (await local.get(ImgbbClient.FLAG_KEY) as Record<string, unknown> | undefined)?.[ImgbbClient.FLAG_KEY];
            if (typeof flag !== 'boolean') return null;
            const permissionGranted = flag && !!await extensionApi.permissions?.contains({ origins: IMGBB_ORIGINS });
            return { configured: flag, permissionGranted };
        } catch {
            return null;
        }
    };

    const readStatus = async () => {
        const response = await send({ type: 'PHOTO_IMGBB_STATUS' });
        // Without a usable reply (worker restarting, or older than this page
        // after an update), the flag stands in; no key must not read as an error.
        return response?.ok
            ? { configured: !!response.configured, permissionGranted: !!response.permissionGranted }
            : readLocalStatus();
    };

    const refresh = async () => {
        if (busy) return;
        const expected = ++revision;
        const status = await readStatus();
        if (expected === revision && !busy) render(status);
    };

    // permissions.request() needs the click's own user gesture. Firefox treats
    // any await before it, even permissions.contains(), as leaving the handler
    // and refuses the request, so it is the first call. Asking for a permission
    // already held resolves true without a prompt.
    const requestPermission = () => {
        try {
            return Promise.resolve(extensionApi.permissions?.request({ origins: IMGBB_ORIGINS }))
                .then(granted => !!granted, () => false);
        } catch {
            return Promise.resolve(false);
        }
    };

    const grant = async () => {
        if (busy || grantEl.hidden) return;
        const permission = requestPermission();
        revision++; setBusy(true);
        setStatus('Waiting for your browser…');
        try {
            await permission;
            // The key may have been removed elsewhere while the prompt was open.
            render(await readStatus(), true);
        } finally {
            setBusy(false);
        }
    };

    const save = async () => {
        if (busy) return;
        const key = ImgbbClient.cleanKey(keyEl.value);
        if (!key) {
            setStatus('Enter the API key from ImgBB, with no spaces.', 'error');
            keyEl.focus();
            return;
        }
        const permission = requestPermission();
        revision++; setBusy(true);
        setStatus('Saving key…');
        try {
            if (!await permission) {
                setStatus('Allow access to api.imgbb.com, then choose Save key again.', 'error');
                return;
            }
            // Access was granted even if storing a replacement key fails.
            showGrant(false);
            const response = await send({ type: 'PHOTO_IMGBB_SAVE_KEY', key });
            if (!response?.ok) {
                setStatus(response?.error?.message || 'The key could not be saved. Try again.', 'error');
                return;
            }
            if (ImgbbClient.cleanKey(keyEl.value) === key) keyEl.value = '';
            render({ configured: true, permissionGranted: true });
            flash?.('ImgBB key saved');
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (busy) return;
        revision++; setBusy(true);
        setStatus('Disconnecting…');
        try {
            const response = await send({ type: 'PHOTO_IMGBB_REMOVE_KEY' });
            if (!response?.ok) {
                setStatus('The key could not be removed. Try Disconnect again.', 'error');
                return;
            }
            keyEl.value = '';
            render({ configured: false, permissionGranted: false });
            // Uploaded photos keep their public URLs; only new uploads stop.
            flash?.('ImgBB disconnected. Uploaded photos are unchanged.');
        } finally {
            setBusy(false);
        }
    };

    saveEl.addEventListener('click', () => { void save(); });
    grantEl.addEventListener('click', () => { void grant(); });
    removeEl.addEventListener('click', () => { void remove(); });
    keyEl.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); void save(); }
    });
    // The photo page can add or remove the key while Settings stays open, and
    // a just-started worker records the flag after this page's first check.
    window.addEventListener('focus', () => { void refresh(); });
    extensionApi.storage?.onChanged?.addListener((changes, area) => {
        if (area === 'local' && Object.hasOwn(changes, ImgbbClient.FLAG_KEY)) void refresh();
    });

    void refresh();
    return { refresh };
};
