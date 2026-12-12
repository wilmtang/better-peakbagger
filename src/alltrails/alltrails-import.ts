// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/* global DataTransfer */

declare global {
    var __bpbAlltrailsImportStarted: boolean | undefined;
}

export interface AlltrailsImportOptions {
    gpx: string;
    filename: string;
    timeoutMs?: number;
}

export interface AlltrailsImportResult {
    ok: boolean;
    code: string;
    supplied: boolean;
    message: string;
}

export const ALLTRAILS_ORIGIN = 'https://www.alltrails.com';
export const ALLTRAILS_IMPORT_URL = `${ALLTRAILS_ORIGIN}/explore/custom-routes/new`;
export const ALLTRAILS_PERMISSION = Object.freeze({ origins: [`${ALLTRAILS_ORIGIN}/*`] });
// AllTrails publishes a 20 MB limit; use decimal bytes to avoid handing it a
// file above that limit when the service interprets MB in its usual form.
export const MAX_ALLTRAILS_GPX_BYTES = 20_000_000;

// Serialized by scripting.executeScript into the AllTrails tab's isolated
// world. It selects the file in AllTrails' visible route uploader and leaves
// the final Upload action to the user.
export async function prepareAlltrailsImport(
    { gpx, filename, timeoutMs = 20_000 }: AlltrailsImportOptions,
): Promise<AlltrailsImportResult> {
    const doc = globalThis.document;
    const view = globalThis.window;
    let supplied = false;
    const fail = (code: string, message: string): AlltrailsImportResult => (
        { ok: false, code, supplied, message }
    );

    // A single-page navigation can replace the destination during either wait.
    const onDestination = () => view.location.origin === 'https://www.alltrails.com'
        && view.location.pathname.replace(/\/+$/, '') === '/explore/custom-routes/new';
    const wrongPage = () => fail('wrong-page', 'AllTrails did not stay on its custom route builder. Import this GPX manually.');
    if (!onDestination()) return wrongPage();
    if (typeof gpx !== 'string' || !/^peakbagger-[1-9]\d*\.gpx$/.test(filename || '')
        || new Blob([gpx]).size > 20_000_000) {
        return fail('invalid-payload', 'The GPX transfer is invalid or larger than AllTrails’ 20 MB limit.');
    }

    const visible = (element: Element | null | undefined): boolean => element != null
        && element.getClientRects().length > 0
        && view.getComputedStyle(element).visibility !== 'hidden';
    const exactButtons = (root: ParentNode, label: string): HTMLButtonElement[] => [...root.querySelectorAll('button')]
        .filter(button => visible(button) && button.textContent?.trim() === label);
    const uploadDialogs = (): Element[] => [...doc.querySelectorAll('[role="dialog"]')].filter(dialog => {
        if (!visible(dialog)) return false;
        const headings = [...dialog.querySelectorAll('h1, h2, h3')];
        return headings.some(heading => heading.textContent?.trim() === 'Upload a route');
    });
    const wait = async <T>(read: () => T | null | undefined | false, description: string): Promise<T> => {
        const deadline = Date.now() + Math.min(30_000, Math.max(100, timeoutMs));
        let last: T | null | undefined | false;
        do {
            last = read();
            if (last) return last;
            await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        throw new Error(`AllTrails did not show ${description} before the timeout.`);
    };

    const checkDestination = (opened = false) => {
        if (!onDestination()) return wrongPage();
        if (!opened && uploadDialogs().length) {
            return fail('existing-preview', 'This AllTrails tab already has an upload to review.');
        }
        if (globalThis.__bpbAlltrailsImportStarted) {
            return fail('already-started', 'This AllTrails tab already received an import attempt.');
        }
        return null;
    };
    try {
        const existing = checkDestination();
        if (existing) return existing;
        const openers = await wait(() => {
            const candidates = exactButtons(doc, 'Upload a route');
            return candidates.length ? candidates : null;
        }, 'its Upload a route control');
        const beforeOpen = checkDestination();
        if (beforeOpen) return beforeOpen;
        if (openers.length !== 1 || !openers[0].isConnected || openers[0].disabled) {
            return fail('ambiguous-importer', 'AllTrails’ route uploader changed or is unavailable.');
        }
        const existingInputs = new Set(doc.querySelectorAll<HTMLInputElement>('input[type="file"]'));
        openers[0].click();

        const inputs = await wait(() => {
            const candidates = uploadDialogs();
            if (candidates.length !== 1) return null;
            // Dropzone mounts the hidden input under body, outside the modal.
            // Admit only a newly mounted Dropzone input while our one route
            // dialog is open; never borrow an unrelated or pre-existing input.
            // Also retain support for a control mounted inside the dialog.
            const files = [...doc.querySelectorAll<HTMLInputElement>('input[type="file"]')].filter(input =>
                candidates[0].contains(input) || (!existingInputs.has(input)
                    && input.parentElement === doc.body && input.classList.contains('dz-hidden-input')));
            return files.length ? files : null;
        }, 'its route upload file control');
        const accepts = inputs[0]?.accept.toLowerCase().split(',').map(value => value.trim()) || [];
        const beforeSupply = checkDestination(true);
        if (beforeSupply) return beforeSupply;
        if (uploadDialogs().length !== 1 || inputs.length !== 1 || !inputs[0].isConnected || inputs[0].files?.length || inputs[0].disabled || !accepts.includes('.gpx')) {
            return fail('ambiguous-input', 'AllTrails’ file uploader changed or already contains a file.');
        }

        globalThis.__bpbAlltrailsImportStarted = true;
        const transfer = new DataTransfer();
        transfer.items.add(new File([gpx], filename, { type: 'application/gpx+xml' }));
        inputs[0].files = transfer.files;
        supplied = true;
        inputs[0].dispatchEvent(new Event('change', { bubbles: true }));

        await wait(() => {
            const dialogs = uploadDialogs();
            if (dialogs.length !== 1) return null;
            const current = dialogs[0];
            const alert = [...current.querySelectorAll('[role="alert"]')]
                .find(element => element.textContent?.trim());
            if (alert) throw new Error(`AllTrails reported: ${alert.textContent?.trim() ?? ''}`);
            const filenameShown = [...current.querySelectorAll('[title]')]
                .some(element => element.getAttribute('title') === filename);
            const uploads = exactButtons(current, 'Upload');
            return filenameShown && uploads.length === 1 && !uploads[0].disabled;
        }, 'the route ready to upload');

        return {
            ok: true,
            supplied,
            code: 'prepared',
            message: 'Ready in AllTrails. Review the route and click Upload.',
        };
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return fail(
            supplied ? 'handoff-unconfirmed' : 'importer-unavailable',
            supplied
                ? `${detail} Check this AllTrails tab before sending again.`
                : detail,
        );
    }
}
