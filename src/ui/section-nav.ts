// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sidebar section navigation. Native anchors already scroll and deep-link;
// track the active link and reconcile nested-pane scrolling on hash changes.
// The feature is inert without sidebar markup, so options.js works without it.

interface NavEntry {
    link: HTMLAnchorElement;
    section: HTMLElement;
    parentLink: HTMLAnchorElement | null;
}

export const initSectionNav = (): void => {
    const nav = document.querySelector<HTMLElement>('.side-nav');
    const content = document.querySelector<HTMLElement>('.content');
    if (!nav || !content) return;
    // Level-1 links and always-visible level-2 links, in document order. A
    // sub-item's section is its subsection div, which follows its parent
    // section's heading in the DOM, so the last-top-≤-marker scan below
    // activates sub-items with no extra ordering logic. Each sub-item also
    // remembers its parent nav-item so the parent can be highlighted.
    const entries: NavEntry[] = Array.from(nav.querySelectorAll<HTMLAnchorElement>('a.nav-item, a.nav-subitem'))
        .flatMap(link => {
            const section = link.hash ? document.getElementById(link.hash.slice(1)) : null;
            if (!section) return [];
            const sublist = link.closest('.nav-sublist');
            const parentLink = sublist?.closest('li')?.querySelector<HTMLAnchorElement>(':scope > a.nav-item') ?? null;
            return [{ link, section, parentLink }];
        });
    if (!entries.length) return;
    const fragmentTarget = () => {
        const section = document.getElementById(location.hash.slice(1));
        if (!section || !content.contains(section)) return null;
        const owner = [...entries].reverse().find(entry => entry.section === section || entry.section.contains(section));
        return owner ? { ...owner, section } : null;
    };

    // Initial fragment navigation happens after this script runs. Override
    // the pane's CSS smooth behavior until that one native landing finishes;
    // otherwise a newly opened deep link visibly travels down the page.
    let initialScrollOverride = false;
    let initialScrollTarget: HTMLElement | null = null;
    let documentRestored = false;
    let distanceScrollRevision = 0;
    const offsetToSection = (section: HTMLElement) => section.getBoundingClientRect().top
        - content.getBoundingClientRect().top - (parseFloat(getComputedStyle(section).scrollMarginTop) || 0);
    const alignPaneToSection = (section: HTMLElement) => {
        // Narrow layouts put the content scroller below the horizontal
        // nav. Chromium's initial fragment landing can account for that
        // offset twice, so normalize against the actual scroll container.
        const delta = offsetToSection(section);
        if (Math.abs(delta) > 1) content.scrollTop = Math.max(0, content.scrollTop + delta);
    };
    const finishInitialScroll = (alignTarget: boolean) => {
        if (!initialScrollOverride) return;
        initialScrollOverride = false;
        if (alignTarget && initialScrollTarget) alignPaneToSection(initialScrollTarget);
        initialScrollTarget = null;
        content.style.removeProperty('scroll-behavior');
    };

    // Smooth motion helps readers keep their place over a nearby jump, but
    // becomes a delay when a dynamic section is thousands of pixels tall.
    // Keep native anchor/history behavior and override only the animation
    // for long jumps. The pixel cap also keeps a tall viewport from turning
    // a nominally "nearby" jump into a lengthy animation.
    const MAX_SMOOTH_SCROLL_VIEWPORTS = 2;
    const MAX_SMOOTH_SCROLL_PX = 1200;
    const prepareAnchorScroll = (section: HTMLElement, repeatClampedLanding: boolean) => {
        const revision = ++distanceScrollRevision;
        content.style.removeProperty('scroll-behavior');

        const viewportHeight = content.clientHeight;
        if (!(viewportHeight > 0)) return;
        const smoothLimit = Math.min(
            viewportHeight * MAX_SMOOTH_SCROLL_VIEWPORTS,
            MAX_SMOOTH_SCROLL_PX,
        );
        // Re-selecting a clamped fragment may correct a single pixel of layout
        // rounding. A native smooth correction can race the reader's next wheel.
        if (!repeatClampedLanding && Math.abs(offsetToSection(section)) <= smoothLimit) return;

        // Chromium performs fragment scrolling during the click's default
        // action; Firefox defers nested-scroller movement until rendering.
        // Span two frames so both see the override, using a timer only in
        // non-visual test environments without requestAnimationFrame.
        content.style.scrollBehavior = 'auto';
        if (repeatClampedLanding) content.scrollTop += offsetToSection(section);
        const restore = () => {
            if (revision === distanceScrollRevision) content.style.removeProperty('scroll-behavior');
        };
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => requestAnimationFrame(restore));
        } else setTimeout(restore, 0);
    };

    const navList = nav.querySelector<HTMLElement>('.nav-list');
    const revealActive = (active: HTMLAnchorElement | null) => {
        if (!active) return;
        const parent = entries.find(entry => entry.link === active)?.parentLink ?? null;
        // Narrow layouts hide subsections; reveal their visible parent chip.
        const link = active.getClientRects().length ? active : parent;
        if (!link?.getClientRects().length) return;
        const scroller = navList && getComputedStyle(navList).overflowX === 'auto' ? navList : nav;
        const row = link.getBoundingClientRect(), frame = scroller.getBoundingClientRect();
        const nearest = (start: number, end: number, min: number, max: number) =>
            start < min ? start - min : end > max ? end - max : 0;
        const inset = 8;
        // Scroll only the menu, never an ancestor or the reading pane. Keep
        // visible rows still and leave a little room around newly revealed rows.
        if (scroller.scrollHeight > scroller.clientHeight) {
            const top = frame.top + scroller.clientTop;
            scroller.scrollTop += nearest(row.top, row.bottom, top + inset, top + scroller.clientHeight - inset);
        }
        if (scroller.scrollWidth > scroller.clientWidth) {
            const left = frame.left + scroller.clientLeft;
            scroller.scrollLeft += nearest(row.left, row.right, left + inset, left + scroller.clientWidth - inset);
        }
    };
    let currentLink: HTMLAnchorElement | null = null;
    const setActive = (active: HTMLAnchorElement, reveal = false) => {
        if (active === currentLink && !reveal) return;
        currentLink = active;
        const activeParent = entries.find(entry => entry.link === active)?.parentLink ?? null;
        for (const { link } of entries) {
            if (link === active) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
            // The parent of the active sub-item gets the accent (unfilled)
            // treatment; every other link clears it.
            link.classList.toggle('nav-parent-active', link === activeParent);
        }
        revealActive(active);
    };
    window.addEventListener('resize', () => revealActive(currentLink));

    // Which link matches the current scroll position: the last section whose
    // top has scrolled up past a marker just below the content's top edge
    // (viewport-relative rects sidestep offsetParent assumptions). A bottom
    // clamp lets a short final section win once the scroll bottoms out.
    const ACTIVATE_MARGIN = 40;
    const atBottom = () => content.scrollHeight > content.clientHeight
        && content.scrollTop + content.clientHeight >= content.scrollHeight - 2;
    const activeFromScroll = () => {
        const visibleEntries = entries.filter(({ link, section }) =>
            !section.hidden && !link.closest('[hidden]'));
        if (!visibleEntries.length) return entries[0].link;
        if (atBottom()) {
            return visibleEntries[visibleEntries.length - 1].link;
        }
        const marker = content.getBoundingClientRect().top + ACTIVATE_MARGIN;
        let active = visibleEntries[0].link;
        for (const { link, section } of visibleEntries) {
            if (section.getBoundingClientRect().top <= marker) active = link;
            else break;
        }
        return active;
    };

    // Nav lock: a click or hashchange pins the target active and suppresses
    // the scroll-spy so the highlight can't sweep through intermediate
    // sections during the smooth scroll. Release on scrollend, or after a
    // short period with no scroll events for browsers that omit scrollend.
    // Do not recompute on release: a near-bottom target can be fully visible
    // without reaching the marker, but the explicit deep link still wins.
    let navLocked = false;
    let navLockTimer: ReturnType<typeof setTimeout> | null = null;
    let lastScrollTop = content.scrollTop;
    let explicitTarget: HTMLElement | null = null;
    const atClampedTarget = (section: HTMLElement | null) => section !== null && atBottom()
        && section.getClientRects().length > 0 && offsetToSection(section) >= -1;
    let pendingLinkClick: { hash: string; at: number } | null = null;
    const armIdleRelease = () => {
        if (navLockTimer !== null) clearTimeout(navLockTimer);
        navLockTimer = setTimeout(() => { navLocked = false; }, 250);
    };
    const lockTo = ({ link, section }: Pick<NavEntry, 'link' | 'section'>) => {
        explicitTarget = section;
        setActive(link, true);
        navLocked = !atClampedTarget(section);
        if (navLocked) armIdleRelease();
    };

    content.addEventListener('scroll', () => {
        // Fragment normalization can queue a final notification after scrollend
        // without moving the pane. It must not replace the explicit near-bottom
        // target with the scroll spy's final-section fallback.
        if (content.scrollTop === lastScrollTop) return;
        lastScrollTop = content.scrollTop;
        // Late settings can shorten the pane and move scrollTop while the
        // selected fragment is still clamped to its correct landing.
        if (atClampedTarget(explicitTarget)) navLocked = false;
        else if (navLocked) armIdleRelease();
        else {
            explicitTarget = null;
            setActive(activeFromScroll());
        }
    }, { passive: true });
    content.addEventListener('scrollend', () => {
        if (navLockTimer !== null) clearTimeout(navLockTimer);
        navLocked = false;
        if (documentRestored) finishInitialScroll(true);
        lastScrollTop = content.scrollTop;
    });
    for (const { link, section } of entries) {
        link.addEventListener('click', event => {
            // Modified clicks belong to the browser (for example, opening a
            // deep link in a new tab) and must not move this settings page.
            if (event.defaultPrevented || event.button !== 0
                || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            pendingLinkClick = link.hash && link.hash !== location.hash
                ? { hash: link.hash, at: Date.now() }
                : null;
            finishInitialScroll(false);
            prepareAnchorScroll(section, link.hash === location.hash && atClampedTarget(section));
            lockTo({ link, section });
        });
    }
    window.addEventListener('hashchange', event => {
        const fromLinkClick = !!pendingLinkClick
            && pendingLinkClick.hash === location.hash
            && Date.now() - pendingLinkClick.at < 1000;
        pendingLinkClick = null;
        finishInitialScroll(false);
        const target = fragmentTarget();
        if (!target) { explicitTarget = null; return; }
        if (fromLinkClick) {
            // Nearby sidebar clicks preserve the smooth scroll started before hashchange.
            content.scrollTop += offsetToSection(target.section);
            lockTo(target);
            return;
        }
        if (!event.isTrusted || !(content.clientHeight > 0)) {
            // Synthetic reveals (like Garmin's async reveal) and unlaid-out views
            // never started a native smooth scroll; finish synchronously.
            const previousBehavior = content.style.scrollBehavior;
            content.style.scrollBehavior = 'auto';
            alignPaneToSection(target.section);
            if (previousBehavior) content.style.scrollBehavior = previousBehavior;
            else content.style.removeProperty('scroll-behavior');
            lastScrollTop = content.scrollTop;
            lockTo(target);
            return;
        }
        // Programmatic or URL/history hash jumps must cancel any smooth fragment
        // scroll started by the browser before hashchange and re-verify landing
        // on the following frame so short viewports cannot stop mid-scroll.
        const revision = ++distanceScrollRevision;
        content.style.scrollBehavior = 'auto';
        alignPaneToSection(target.section);
        lastScrollTop = content.scrollTop;
        lockTo(target);
        const restore = () => {
            if (revision === distanceScrollRevision) content.style.removeProperty('scroll-behavior');
        };
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
                if (revision === distanceScrollRevision && fragmentTarget()?.section === target.section) {
                    alignPaneToSection(target.section);
                    lastScrollTop = content.scrollTop;
                }
                requestAnimationFrame(restore);
            });
        } else {
            setTimeout(restore, 0);
        }
    });

    // Initial state: honor a deep-link hash, otherwise the first section.
    const initial = fragmentTarget();
    if (initial) {
        initialScrollOverride = true;
        initialScrollTarget = initial.section;
        content.style.scrollBehavior = 'auto';
        lockTo(initial);
    } else setActive(entries[0].link);

    // Reload/history restoration can put the nested pane at zero without any
    // scroll event. Reconcile after the browser has shown the document instead
    // of waiting for scrollend from a scroll that may never happen.
    const restoreFragment = () => {
        if (!fragmentTarget()) { documentRestored = true; return; }
        documentRestored = false;
        content.style.scrollBehavior = 'auto';
        const align = () => {
            documentRestored = true;
            const target = fragmentTarget();
            if (!target) { content.style.removeProperty('scroll-behavior'); return; }
            initialScrollOverride = true;
            initialScrollTarget = target.section;
            content.style.scrollBehavior = 'auto';
            finishInitialScroll(true);
            lastScrollTop = content.scrollTop;
            lockTo(target);
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(align);
        else setTimeout(align, 0);
    };
    window.addEventListener('pageshow', restoreFragment);
    if (document.readyState === 'complete') restoreFragment();
};
