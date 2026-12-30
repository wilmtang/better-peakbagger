// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one list in the Overlays menu: search, Edit, row order, moves and the
// footer. Built-in and custom overlays add their rows to it and keep owning
// what a row says. The page's map owner decides what an order draws.
import { isDefaultOverlayOrder, PINNED_OVERLAYS, resolveOverlayOrder } from './map-overlay-order.ts';
import { matchOverlay, type OverlayWord } from './overlay-search.ts';

export interface OverlayRow {
    /** The row and its settings, moved together. */
    item: HTMLElement;
    row: HTMLElement;
    checkbox: HTMLInputElement;
    disclosure: HTMLElement;
    name(): string;
    words?(): readonly OverlayWord[];
    /** False while something outside the menu, such as a switch in Settings, turns this layer off. */
    offered?(): boolean;
    /** Close this row's settings. */
    collapse(): void;
}
export interface OverlayRowElements {
    item: HTMLDivElement; row: HTMLDivElement; checkbox: HTMLInputElement; name: HTMLSpanElement; disclosure: HTMLButtonElement;
    spinner: HTMLSpanElement; value: HTMLLabelElement; label: HTMLSpanElement; amount: HTMLSpanElement; status: HTMLButtonElement; details: HTMLDivElement;
}

type Builder = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];
const builder = (doc: Document): Builder => (tag, className, text) => {
    const element = doc.createElement(tag);
    // The menu can sit inside Peakbagger's own page form. Stay out of it.
    if (['input', 'button', 'select'].includes(tag)) element.setAttribute('form', '');
    if (tag === 'button') element.setAttribute('type', 'button');
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
};
export function overlayIcon(doc: Document, className: string, box: number, path: string): SVGSVGElement {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'), line = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [key, value] of Object.entries({ class: className, viewBox: `0 0 ${box} ${box}`, 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(key, value);
    for (const [key, value] of Object.entries({ d: path, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) line.setAttribute(key, value);
    svg.append(line); return svg;
}
export const CHEVRON = 'm2 4 4 4 4-4';

let rowIds = 0;
export function createOverlayRow(doc: Document): OverlayRowElements {
    const node = builder(doc), id = `bpb-overlay-row-${++rowIds}`;
    const item = node('div', 'bpb-layers-item'), row = node('div', 'bpb-layers-row');
    item.setAttribute('role', 'listitem');
    const choice = node('label', 'bpb-layers-choice'), checkbox = node('input'), name = node('span', 'bpb-layers-row-name');
    checkbox.type = 'checkbox'; checkbox.id = id; choice.append(checkbox, name);
    // The value toggles the overlay like its name does. Trouble is a button,
    // so it cannot sit inside a label.
    const summary = node('div', 'bpb-layers-summary'), spinner = node('span', 'bpb-layers-spinner'), value = node('label', 'bpb-layers-value');
    const label = node('span', 'bpb-layers-value-label', 'Opacity'), amount = node('span', 'bpb-layers-value-number'), status = node('button', 'bpb-layers-row-status');
    spinner.setAttribute('aria-hidden', 'true'); spinner.hidden = status.hidden = true;
    value.htmlFor = id; value.append(label, amount); summary.append(spinner, value, status);
    const disclosure = node('button', 'bpb-layers-disclosure'), details = node('div', 'bpb-layers-details');
    disclosure.append(overlayIcon(doc, 'bpb-layers-chevron', 12, CHEVRON));
    details.id = `${id}-settings`; details.hidden = true;
    disclosure.setAttribute('aria-expanded', 'false'); disclosure.setAttribute('aria-controls', details.id);
    row.append(choice, summary, disclosure); item.append(row, details);
    return { item, row, checkbox, name, disclosure, spinner, value, label, amount, status, details };
}

interface Entry extends OverlayRow { grip: HTMLButtonElement | null; word: HTMLSpanElement; covered: HTMLParagraphElement; }
interface Drag {
    id: string; grip: HTMLButtonElement; pointer: number; startY: number; y: number; startScroll: number; scale: number;
    ids: string[]; sizes: { top: number; height: number }[]; from: number; to: number; moved: boolean; frame: number;
}
export interface OverlayOrderOwner { arrange(order: string[]): void; retry(): void; }
export type OverlayList = ReturnType<typeof createOverlayList>;

const DRAG_START = 5, EDGE = 28, CREEP = 6;

export function createOverlayList({ document: doc, onRefresh = () => {} }: { document: Document; onRefresh?: () => void }) {
    const win = doc.defaultView!, node = builder(doc), rows = new Map<string, Entry>();
    let order: string[] = resolveOverlayOrder(null, []), owner: OverlayOrderOwner | null = null;
    let editing = false, covering = false, failed = false, drag: Drag | null = null, menuFor = '', dragged = false, disposed = false;
    let countTimer: number | undefined;

    const head = node('div', 'bpb-layers-head'), field = node('div', 'bpb-layers-search'), input = node('input');
    input.type = 'search'; input.placeholder = 'Search overlays'; input.autocomplete = 'off'; input.spellcheck = false;
    input.setAttribute('aria-label', 'Search overlays'); input.maxLength = 80;
    const clear = node('button', 'bpb-layers-clear'); clear.setAttribute('aria-label', 'Clear search'); clear.hidden = true;
    clear.append(overlayIcon(doc, '', 12, 'm2 2 8 8M10 2l-8 8'));
    field.append(overlayIcon(doc, 'bpb-layers-glass', 14, 'M10.2 6a4.2 4.2 0 1 1-8.4 0 4.2 4.2 0 0 1 8.4 0m-1 3.2 3.3 3.3'), input, clear);
    const hint = node('div', 'bpb-layers-hint', 'Top row draws on top'), edit = node('button', 'bpb-layers-edit', 'Edit'); hint.hidden = true;
    head.append(field, hint, edit);
    const scroller = node('div', 'bpb-layers-scroller'), items = node('div', 'bpb-layers-list'), none = node('p', 'bpb-layers-none');
    items.setAttribute('role', 'list'); items.setAttribute('aria-label', 'Overlays, top first'); none.hidden = true; scroller.append(items, none);
    const foot = node('div', 'bpb-layers-foot'), notice = node('span', 'bpb-layers-notice'), retry = node('button', 'bpb-layers-link', 'Retry');
    const addLink = node('a', 'bpb-layers-add', 'Add custom layer…'), count = node('span', 'bpb-layers-count'), reset = node('button', 'bpb-layers-link', 'Reset order');
    // Always present, so a screen reader hears the first message.
    notice.setAttribute('role', 'status'); foot.append(notice, retry, addLink, count, reset);
    const live = node('span', 'bpb-layers-live'); live.setAttribute('role', 'status');
    const help = node('span', 'bpb-layers-live', 'Drag to reorder, or press the up and down arrow keys, Home or End. Press Enter for a menu.');
    help.id = `bpb-overlay-help-${++rowIds}`; help.hidden = true;
    const menu = node('div', 'bpb-layers-moves'); menu.setAttribute('role', 'group'); menu.hidden = true;
    let message = { text: '', error: false, beside: false };

    const text = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };
    const announce = (value: string) => { live.textContent = value; };
    // A layer that is switched off elsewhere, such as in Settings, keeps its
    // place in the order but is not part of the list anyone sees or moves.
    const offered = (entry: OverlayRow | undefined) => !!entry && entry.offered?.() !== false;
    const isOn = (entry: OverlayRow) => offered(entry) && entry.checkbox.checked && !entry.checkbox.disabled;
    const movable = () => order.filter(id => offered(rows.get(id)));
    const focusedInside = () => items.contains(doc.activeElement) ? doc.activeElement as HTMLElement : null;
    const place = () => {
        // Moving a node drops its focus, so put focus back where it was.
        const focused = focusedInside();
        [...PINNED_OVERLAYS, ...order, ...rows.keys()].filter((id, i, all) => rows.has(id) && all.indexOf(id) === i).forEach((id, index) => {
            const { item } = rows.get(id)!;
            if (items.children[index] !== item) items.insertBefore(item, items.children[index] ?? null);
        });
        if (focused?.isConnected && doc.activeElement !== focused) focused.focus({ preventScroll: true });
    };
    const paintFoot = () => {
        const shown = failed ? { text: 'Order not saved', error: true, beside: false } : message, filtering = !editing && !!input.value.trim();
        text(notice, shown.text); notice.toggleAttribute('data-error', shown.error); foot.toggleAttribute('data-notice', !!shown.text);
        if (!failed && doc.activeElement === retry) edit.focus({ preventScroll: true });
        retry.hidden = !failed;
        addLink.hidden = editing || !!shown.text && !shown.beside;
        count.hidden = !filtering; text(count, `${[...rows.values()].filter(isOn).length} on`);
        const standard = isDefaultOverlayOrder(order);
        if (failed && doc.activeElement === reset) retry.focus({ preventScroll: true });
        reset.hidden = !editing || failed; reset.setAttribute('aria-disabled', String(standard));
    };
    const refresh = () => {
        if (disposed) return;
        const query = editing ? '' : input.value.trim(), ids = movable(), cover = covering ? order.indexOf('sentinel') : -1;
        if (drag && drag.ids.join() !== ids.join()) finish(false);
        if (menuFor && !ids.includes(menuFor)) dropMenu();
        let shown = 0;
        for (const [id, entry] of rows) {
            const match = offered(entry) ? matchOverlay(entry.name(), entry.words?.() ?? [], query) : null, index = ids.indexOf(id);
            entry.item.hidden = !match; if (match) shown++;
            const covered = cover >= 0 && isOn(entry) && index >= 0 && order.indexOf(id) > cover;
            const word = editing && index < 0 ? 'On top' : match?.word ? match.word.text + (match.word.off ? ' off' : '') : covered ? 'Hidden' : '';
            text(entry.word, word); entry.word.hidden = !word; entry.row.toggleAttribute('data-word', !!word);
            entry.covered.hidden = !covered;
            entry.disclosure.hidden = editing;
            if (entry.grip) {
                entry.grip.hidden = !editing;
                entry.grip.setAttribute('aria-label', `Move ${entry.name()}, ${index + 1} of ${ids.length}`);
            }
        }
        none.hidden = shown > 0 || !query; text(none, none.hidden ? '' : `No overlays match “${query}”.`);
        clear.hidden = !input.value;
        paintFoot(); onRefresh();
    };
    const say = (value: string, { error = false, beside = false } = {}) => { message = { text: value, error, beside }; paintFoot(); };
    const collapse = () => { for (const entry of rows.values()) entry.collapse(); };

    const reveal = (id: string) => {
        const { item } = rows.get(id)!, top = item.offsetTop, bottom = top + item.offsetHeight;
        if (top < scroller.scrollTop) scroller.scrollTop = top;
        else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
    };
    const arrange = (next: string[]) => {
        order = next; message = { text: '', error: false, beside: false };
        place(); refresh(); owner?.arrange([...next]);
    };
    const move = (id: string, to: number) => {
        const ids = movable(), from = ids.indexOf(id), target = Math.max(0, Math.min(ids.length - 1, to));
        if (from < 0) return;
        if (from !== target) {
            // Move past the row it lands on, so layers not listed stay put.
            const next = order.filter(each => each !== id);
            next.splice(next.indexOf(ids[target]) + (target > from ? 1 : 0), 0, id);
            arrange(next); reveal(id);
        }
        announce(`${rows.get(id)!.name()}, ${target + 1} of ${ids.length}`);
    };

    const closeMenu = (restore = false) => {
        if (menu.hidden) return;
        const grip = rows.get(menuFor)?.grip;
        menu.hidden = true; menuFor = ''; grip?.setAttribute('aria-expanded', 'false');
        if (restore) grip?.focus({ preventScroll: true });
    };
    // Its row is going away, so focus in the menu has no grip to return to.
    const dropMenu = () => {
        const held = menu.contains(doc.activeElement);
        closeMenu(); if (held) edit.focus({ preventScroll: true });
    };
    const openMenu = (id: string) => {
        closeMenu();
        const { grip, item, name } = rows.get(id)!, ids = movable(), at = ids.indexOf(id), last = ids.length - 1;
        menu.setAttribute('aria-label', `Move ${name()}`);
        menu.replaceChildren(...([['Move up', at - 1], ['Move down', at + 1], ['Move to top', 0], ['Move to bottom', last]] as const).map(([label, to]) => {
            const button = node('button', '', label);
            button.disabled = to < 0 || to > last || to === at;
            button.addEventListener('click', () => { closeMenu(true); move(id, to); });
            return button;
        }));
        menuFor = id; menu.hidden = false; grip!.setAttribute('aria-expanded', 'true');
        // Above the list, so the scrolling part cannot clip it. Flip near the end.
        const host = menu.offsetParent as HTMLElement | null, scale = scaleOf(item);
        if (host) {
            const box = host.getBoundingClientRect(), row = item.getBoundingClientRect();
            const y = (edge: number) => (edge - box.top) / scale - host.clientTop + host.scrollTop;
            const below = y(row.bottom), end = host.scrollTop + host.clientHeight;
            menu.style.top = `${below + menu.offsetHeight + 4 > end ? Math.max(host.scrollTop + 4, y(row.top) - menu.offsetHeight) : below}px`;
        }
        menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    };

    // Pointer positions are on-screen pixels; offsets ignore any CSS zoom.
    const scaleOf = (element: HTMLElement) => element.offsetHeight ? element.getBoundingClientRect().height / element.offsetHeight : 1;
    const paintDrag = () => {
        const { ids, sizes, from, y, startY, startScroll, scale } = drag!, own = sizes[from], last = sizes.at(-1)!;
        const travel = Math.max(sizes[0].top - own.top, Math.min(last.top + last.height - own.top - own.height, (y - startY) / scale + scroller.scrollTop - startScroll));
        let to = from;
        sizes.forEach(({ top, height }, index) => {
            const middle = top + height / 2;
            if (index < from && own.top + travel < middle) to = Math.min(to, index);
            if (index > from && own.top + own.height + travel > middle) to = Math.max(to, index);
        });
        drag!.to = to;
        ids.forEach((id, index) => {
            const shift = index === from ? travel : index > from && index <= to ? -own.height : index < from && index >= to ? own.height : 0;
            rows.get(id)!.item.style.transform = shift ? `translateY(${shift}px)` : '';
        });
    };
    const creep = () => {
        if (!drag?.moved) return;
        const box = scroller.getBoundingClientRect(), before = scroller.scrollTop;
        if (drag.y < box.top + EDGE) scroller.scrollTop -= CREEP; else if (drag.y > box.bottom - EDGE) scroller.scrollTop += CREEP;
        if (scroller.scrollTop !== before) paintDrag();
        drag.frame = win.requestAnimationFrame(creep);
    };
    const finish = (commit: boolean) => {
        if (!drag) return;
        const { id, grip, pointer, ids, from, to, moved, frame } = drag;
        drag = null; win.cancelAnimationFrame(frame); doc.removeEventListener('keydown', dragKey, true);
        scroller.removeAttribute('data-dragging'); rows.get(id)?.item.removeAttribute('data-held');
        for (const each of ids) { const row = rows.get(each); if (row) row.item.style.transform = ''; }
        if (grip.hasPointerCapture?.(pointer)) grip.releasePointerCapture(pointer);
        if (!moved) return;
        // The click that ends a drag, even one Escape canceled, is not a
        // request for the menu. The next press starts over.
        dragged = true;
        if (commit && from !== to) move(id, to);
        grip.focus({ preventScroll: true });
    };
    const dragKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !drag?.moved) return;
        event.preventDefault(); event.stopPropagation(); finish(false); announce('Move canceled');
    };
    const bindGrip = (id: string, grip: HTMLButtonElement) => {
        grip.addEventListener('pointerdown', event => {
            // On a Mac, Ctrl-click is a right-click.
            if (event.button !== 0 || event.ctrlKey || !event.isPrimary || drag) return;
            dragged = false;
            const ids = movable();
            grip.setPointerCapture?.(event.pointerId);
            drag = { id, grip, pointer: event.pointerId, startY: event.clientY, y: event.clientY, startScroll: scroller.scrollTop, scale: scaleOf(grip), ids,
                // Names can wrap, so rows differ in height.
                sizes: ids.map(each => { const { item } = rows.get(each)!; return { top: item.offsetTop, height: item.offsetHeight }; }),
                from: ids.indexOf(id), to: ids.indexOf(id), moved: false, frame: 0 };
            doc.addEventListener('keydown', dragKey, true);
        });
        grip.addEventListener('pointermove', event => {
            if (drag?.grip !== grip || event.pointerId !== drag.pointer) return;
            // The release happened where the page could not see it.
            if (!event.buttons) { finish(false); return; }
            drag.y = event.clientY;
            if (!drag.moved) {
                if (Math.abs(drag.y - drag.startY) < DRAG_START) return;
                drag.moved = true; closeMenu(); scroller.setAttribute('data-dragging', ''); rows.get(id)!.item.setAttribute('data-held', '');
                drag.frame = win.requestAnimationFrame(creep);
            }
            paintDrag();
        });
        grip.addEventListener('pointerup', event => { if (drag?.grip === grip && event.pointerId === drag.pointer) finish(true); });
        for (const type of ['pointercancel', 'lostpointercapture'] as const) grip.addEventListener(type, event => { if (drag?.grip === grip && event.pointerId === drag.pointer) finish(false); });
        // A click from the keyboard or a screen reader has no press behind it.
        grip.addEventListener('click', event => { if (dragged && event.detail) return; if (menuFor === id) closeMenu(true); else openMenu(id); });
        grip.addEventListener('keydown', event => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            const ids = movable(), at = ids.indexOf(id), to = ({ ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 } as Record<string, number>)[event.key];
            if (to === undefined) return;
            event.preventDefault(); if (drag) return;
            closeMenu(); move(id, to); grip.focus({ preventScroll: true });
        });
    };

    const setQuery = (value: string) => {
        if (input.value !== value) input.value = value;
        collapse(); message = { text: '', error: false, beside: false }; scroller.scrollTop = 0; refresh();
        // Typing outruns speech, so say only where it settled.
        win.clearTimeout(countTimer);
        countTimer = win.setTimeout(() => {
            const query = input.value.trim(), found = [...rows.values()].filter(entry => !entry.item.hidden).length;
            announce(!query ? '' : found ? `${found} ${found === 1 ? 'overlay' : 'overlays'}` : `No overlays match ${query}`);
        }, 400);
    };
    const setEditing = (value: boolean) => {
        if (editing === value) return;
        finish(false); closeMenu(); win.clearTimeout(countTimer);
        const lost = !value && !!focusedInside()?.closest('.bpb-layers-grip');
        editing = value; input.value = ''; collapse(); message = { text: '', error: false, beside: false };
        field.hidden = value; hint.hidden = !value; help.hidden = !value; text(edit, value ? 'Done' : 'Edit'); edit.toggleAttribute('data-done', value);
        items.toggleAttribute('data-editing', value);
        refresh(); announce(value ? 'Reorder overlays. The top row draws on top.' : '');
        if (lost) edit.focus({ preventScroll: true });
    };
    input.addEventListener('input', () => setQuery(input.value));
    // Enter must not submit the page's own form, and there is nothing to submit.
    input.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
    clear.addEventListener('click', () => { setQuery(''); input.focus({ preventScroll: true }); });
    edit.addEventListener('click', () => setEditing(!editing));
    retry.addEventListener('click', () => owner?.retry());
    reset.addEventListener('click', () => {
        if (isDefaultOverlayOrder(order)) return;
        arrange(resolveOverlayOrder(null, order.filter(id => id.startsWith('custom:')))); announce('Default order restored');
    });
    scroller.addEventListener('scroll', () => closeMenu(menu.contains(doc.activeElement)));
    menu.addEventListener('focusout', event => { const next = event.relatedTarget as Node | null; if (next && !menu.contains(next) && next !== rows.get(menuFor)?.grip) closeMenu(); });
    const outside = (event: Event) => { const target = event.target as Node; if (!menu.contains(target) && !rows.get(menuFor)?.grip?.contains(target)) closeMenu(); };
    doc.addEventListener('pointerdown', outside, true);

    return {
        addLink, scroller,
        mount(panel: HTMLElement) { panel.append(head, scroller, foot, menu, live, help); refresh(); },
        add(id: string, row: OverlayRow) {
            const pinned = PINNED_OVERLAYS.includes(id), word = node('span', 'bpb-layers-word'), covered = node('p', 'bpb-layers-covered', 'Sentinel-2 covers this layer. Move it down or lower its opacity.');
            const grip = pinned ? null : node('button', 'bpb-layers-grip');
            word.hidden = covered.hidden = true; row.disclosure.before(word); row.row.after(covered);
            if (grip) {
                grip.hidden = true; grip.setAttribute('aria-expanded', 'false'); grip.setAttribute('aria-describedby', help.id); grip.title = 'Drag to reorder';
                row.disclosure.after(grip); bindGrip(id, grip);
            }
            rows.set(id, { ...row, grip, word, covered }); place();
        },
        remove(id: string) {
            const entry = rows.get(id); if (!entry) return;
            if (drag) finish(false);
            if (menuFor === id) dropMenu();
            entry.item.remove(); rows.delete(id);
        },
        /** A new owner starts from the stored order, so an old failure is not its own. */
        connect(next: OverlayOrderOwner) { owner = next; failed = false; paintFoot(); return () => { if (owner === next) owner = null; }; },
        order: (): readonly string[] => order,
        /** An order from storage. Never reported back. */
        setOrder(next: readonly string[]) {
            if (next.join() !== order.join()) { if (drag) finish(false); closeMenu(); order = [...next]; }
            place(); refresh();
        },
        setSaved(saved: boolean) {
            if (failed && saved) announce('Order saved');
            failed = !saved; paintFoot();
        },
        /** Whether Sentinel-2 now hides every overlay below it. */
        setCover(value: boolean) { covering = value; refresh(); },
        /** `beside` keeps the Add link, for a message about that link. */
        say, announce, refresh,
        /** For a control in this row that just went away. */
        focusRow(id: string) { const entry = rows.get(id); (editing && entry?.grip || entry?.disclosure)?.focus({ preventScroll: true }); },
        activeCustom: () => [...rows].filter(([id, entry]) => id.startsWith('custom:') && isOn(entry)).length,
        /** One Escape press undoes one thing. False when only the menu is left to close. */
        escape(): boolean {
            if (drag?.moved) { finish(false); announce('Move canceled'); return true; }
            if (!menu.hidden) { closeMenu(true); return true; }
            if (!editing && input.value) { if (doc.activeElement === clear) input.focus({ preventScroll: true }); setQuery(''); return true; }
            if (editing) { setEditing(false); return true; }
            return false;
        },
        /** The menu closed: the next open starts from the whole list. */
        close() {
            finish(false); closeMenu(); setEditing(false); win.clearTimeout(countTimer);
            input.value = ''; message = { text: '', error: false, beside: false }; live.textContent = ''; collapse(); refresh();
        },
        /** The menu opened: start at the top. Not on close, where the late scroll
         *  event would dismiss a location menu that the same press opened. */
        rewind() { scroller.scrollTop = 0; },
        dispose() {
            finish(false); disposed = true; win.clearTimeout(countTimer); doc.removeEventListener('pointerdown', outside, true);
            for (const part of [head, scroller, foot, menu, live, help]) part.remove();
        },
    };
}
