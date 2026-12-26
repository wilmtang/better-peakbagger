# Site-page fixtures

Whole-page captures of Peakbagger (not the `PeakAscents.aspx` list — those live
in `../peakascents/`), used to ground the dark-mode contrast checks and to
develop against real site chrome without hitting the live site (which sits behind
a Cloudflare challenge for non-browser clients).

## Provenance & masking

These are **real captures saved from the live site** (browser "Save as MHTML",
then extracted to HTML) — not Wayback `id_` captures. They were taken from a
signed-in session, so every page carried the account holder's identity. All of
it has been **masked** before committing:

- Real name → the pseudonym **`Alex Doe`** (`Doe, Alex`).
- Real climber id (as `cid=`/`c=`/`d=`) → `900001`.
- The user's own ascent ids → fake ids; every non-Peakbagger link (Strava,
  Instagram, Flickr, YouTube, Mountain Project, blogs, …) → `https://example.com/`,
  as both `href` and any visible URL text. This keeps `<a href>` structure (so
  link-detection counts are unchanged) while removing social/identity URLs.
- On the two **personal** pages (`climber-*`), which are entirely the user's
  data, peak names + ids, ascent dates, ranges, US state codes, and the free-text
  bio (which held a home city and social handles) are additionally genericized.
- On the **Buddy List**, every third-party climber name/id, ascent id/date, peak
  name/id, elevation, and location is replaced with deterministic synthetic
  data. The fixture is a reduced structural extraction of the downloaded MHTML,
  not a retained copy of any buddy's activity history.
- The **Peak List** is likewise a reduced structural fixture with deterministic
  synthetic peaks, ranges, counties, elevations, ascent counts, and dates.

`test/project/fixtures-privacy.test.mjs` fails the build if a raw identifier reappears
(e.g. when refreshing a capture) — the banned identifiers live there only as
salted hashes, so the guard itself discloses nothing. Re-run the masking when
adding new captures.

Fixtures are **self-contained**: the site's `pb.css` `<link>` is replaced by an
inline `<style>` block (fetched from a Wayback `id_` capture of `pb.css`) and
MHTML `cid:` stylesheet leftovers are dropped.

| File | Original page | Exercises |
|---|---|---|
| `home-default.html` | `https://www.peakbagger.com/` | Site home page — mainly the shared header **banner** (`.mainbanner` / `.mainmenu` over `image/header.jpg`): title + nav links with inline `color:black` that must stay dark in dark mode. Grounds the dark-mode contrast test. |
| `peak-rainier.html` | `peak.aspx?pid=2296` (Mount Rainier) | A high-traffic **peak home page**: heading, stats tables (`table.gray`), a long public ascent list, map. Public peak identity (Rainier) is kept; only the account holder's identity is masked. |
| `peak-garibaldi.html` | `peak.aspx?pid=875` (Mount Garibaldi) | A second peak home page, for cross-checking site chrome across peaks. |
| `climber-home.html` | `climber.aspx?cid=…` (personal home page) | A climber's personal home/stats page, fully genericized. |
| `climber-ascents.html` | `ClimbListC.aspx?cid=…` (personal ascent list) | A climber's own ascent list (`ClimbListC.aspx`), fully genericized (peaks → `Sample Peak N`, dates → `2020-01-01`, etc.). The capture predates the December 2026 switch from sort, year and unit links to postback buttons; `test/helpers/postback-list.mts` rewrites it to the current markup, for one year or all years. |
| `climber-ascentedit.html` | `climber/ascentedit.aspx?cid=…` (Ascent Editor, new-ascent form) | The signed-in **ascent add/edit form**: `Form1` with the `JournalText` trip-report textarea plus its square-bracket hints row, `URLTB`, save/cancel buttons, GPX upload block, and dropdowns. Grounds the trip-report editor. Additional masking: the personal **BuddyList** (real names + climber ids of third parties) is replaced by four generic `Doe/Peak/Summit` entries, and the `jsDatePick_ltr.min.css` link is dropped for self-containment. The calendar tables are frozen at the July 2026 capture date. |
| `report-buddy-list.html` | `report/report.aspx?r=b&cid=…` (Buddy List) | Reduced structural extraction of the downloaded live MHTML. All row data is synthetic. Preserves the ASP.NET `#RGridView`, its six headers (including the non-link Ascent List header), and realistic link/cell shapes for sorter-only coverage. |
| `list-peak-list.html` | `list.aspx?lid=…&sort=ascent&cid=…` (Peak List) | Reduced structural extraction of the linked list layout. All row data is synthetic. Preserves the native account bar, the eight-column `table.gray`, blank spacer row, backend sort keys, numeric formatting, partial ascent dates, and a second map table so sorter selection stays scoped to the peak list. |
| `peak-provisional.html` | `peak.aspx?pid=-34225` (Icicle Buttress) | Exception to the live provenance above: a logged-out **Wayback `id_` capture** (2021-06-15), so it carries no account identity. Only third-party ad/analytics tags were removed and `pb.css` inlined. A **Provisional Peak** page: negative `pid`, unlabelled `<h2>2375 feet, 724 meters</h2>` elevation, DMS-first coordinate cell, `Country` instead of `Nation`, and the same Web Map Links/Gmap right table as main peaks. The 2026 live page adds a "last edited by" credit and a selected-reports table but keeps these fields. |

## Structural notes (shared site chrome)

- The header is a `<table style="background-image:url(image/header.jpg); height:60px">`.
  Row 1: `<td class="mainbanner">` holding the `Peakbagger.com` title link plus a
  `<td class="mainmenu">` with the Quick Search box. Row 2: several
  `<td class="mainmenu">` cells, each a nav link (`Peak Lists`, `Climbers`,
  `Ranges`, `Geography`, `Help`, `Search`, `Log In` / logged-in menu).
- Every banner link is an `<a>` with inline
  `style="... text-decoration:none; color:black"`. The dark theme's global
  `a { color: #7ab6ff !important }` would otherwise override that inline black and
  wash the links out over the light photo, so `src/theme/site-dark-css.js` re-darkens
  `.mainbanner a` / `.mainmenu a` back to `#000`.
