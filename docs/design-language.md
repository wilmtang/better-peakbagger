# Design language

Better Peakbagger is an instrument attached to a dense, old, trusted reference
site. It should look like a sharper part of Peakbagger: maroon page titles, navy
headings and links, ruled tables, the page's own type. It should never look like
a product landing page or a generic settings app.

This is the visual contract for every surface. Tokens live in
[`src/theme/panel.css`](../src/theme/panel.css) for extension pages. Sheets
injected into Peakbagger cannot load that file, so they repeat its values.

## Rules

1. **Color carries meaning.** Chrome is neutral. The page title is Peakbagger's
   maroon and section headings its navy. One blue marks selection, focus and the
   single primary action. Green, amber and red mean Strong/success,
   Probable/warning and failure. Map, weather and chart colors belong to their
   data.
2. **Lines, not boxes.** Group with space and a 1px rule. One rule separates two
   groups: rows that belong together share a card, never one card each. A border goes around a
   region that scrolls or floats, or that is the outermost block on an ascent
   page. A card inside a native table cell has only a header rule. Never nest a
   bordered box in a bordered box.
3. **Square by default.** Regions, cards and thumbnails have no radius. Controls
   use 3px. Things that float over content use 4px. Circles are for real circles:
   radio buttons, map marks, compass, slider thumbs, spinners. No pills.
4. **Only floating things cast a shadow**, always with a 1px border:
   `0 1px 4px rgb(0 0 0 / 30%)`. No glows. Gradients only plot data or draw the
   dots of a drag grip.
5. **Two weights.** 400, and 600 for headings, table headers and the value being
   read. No letter-spacing, uppercase labels or eyebrows.
6. **Few sizes.** Title 18px, section 15px (17px in Settings, which has three levels), subsection 14px, body and controls
   13px, secondary 12px, dense tables and axes 11px. Cards in Peakbagger pages
   inherit the page font.
7. **Say it once.** A checkbox is labelled by its row title, not again beside the
   box. Explain only what the reader cannot see: a cost, a limit, who receives
   data. Tags and counts are plain text; state is always a word, never only a
   color.
8. **No ornament.** No contour art, hero icons, dashed drop frames, tinted
   callouts with a colored side stripe, or logo tiles beside a title.

## Experimental features

The flask is the one tag with an icon, because it also has to work where no word
fits. Every turned-on experimental feature carries it, drawn by
[`src/ui/experimental-mark.ts`](../src/ui/experimental-mark.ts) in the
`experimental` color. The feature's `category` picks the form:

| Category | Mark |
| --- | --- |
| `card` | Flask and **Experimental** after the card's title |
| `page` | Flask on the corner of the icon that opens the page; the page itself shows the label after its title |
| `mapLayer` | Flask after the layer's name in the Overlays menu; the last line of its settings shows the label |

Hovering any of them shows the browser's own tooltip. The accessible name says
"experimental" wherever the word is not visible. Development installs add a
circled i with the feature's registry entry. It never sits inside another button
or a label. Settings needs no flask: its section already says Experimental.

## Dropdowns

Chrome pins its native arrow to the border of any recolored `<select>`, whatever
the padding. `src/theme/panel.css` draws an inset arrow on extension pages. Every
other dropdown calls `insetSelectArrow()` from
[`src/ui/select-arrow.ts`](../src/ui/select-arrow.ts). The arrow's inset equals
the text's. Map pickers are the exception. They keep the browser's look in light
and draw an arrow at the same control size in dark, so a theme change moves nothing.

## Palette

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| bg | `#ffffff` | `#1b1c1e` | page |
| card | `#f5f5f5` | `#26282a` | sidebars, toolbars, floating panels |
| canvas | `#1b1c1e` | `#1b1c1e` | photo surround, dark in both themes |
| border | `#d3d3d3` | `#404346` | rules |
| text | `#1a1a1a` | `#e4e4e2` | |
| sub | `#595959` | `#a9a9a6` | secondary text and placeholders |
| title | `#800000` | `#e79a9a` | the one page title, bold Arial |
| heading | `#000080` | `#8fb8ff` | section headings |
| link | `#000080` | `#7ab6ff` | links and text cues |
| accent | `#1f5597` | `#3b75bb` | primary fill and selection; its text is `accent-fg` |
| focus | `#1f5597` | `#7ab6ff` | focus ring |
| input-border | `#8c8c8c` | `#74787c` | at least 3:1 on its surround |

`danger`, `strong`, `probable` and `experimental` complete the set.

Two palettes are used inside Peakbagger pages:

- **Page cards** (weather, clouds, snow, Sun & Moon, GPX Analyzer, filters, ascent
  form) match the site: white, `#d3d3d3` and black text in light; the site
  theme's `#202224`, `#3a3f45`, `#e6e1d8` and `#7ab6ff` in dark.
- **Map controls and popups** use the panel tokens in both themes, including the
  native picker and zoom restyled by `src/theme/native-map-theme.ts`.

## Surfaces

- **Settings, drafts, climber lists, inbox.** The rail is a contents list:
  sections are weight 600, their entries 400, and a 2px bar marks the current one.
  Sections are headings over ruled rows, with no card. A checkbox hangs in a
  gutter at the left of its title, so all titles align; the title is its label.
  Links in a description stay outside the label. Other controls stay at the
  right.
- **Popup.** Title and icon actions in one row. Peaks are ruled rows. Strong and
  Probable are colored words, without a stripe or chip.
- **Photo Topos.** A full-window editor with bars that grow rather than clip.
  Header: title, views, undo, redo, New photo, Upload, Copy, Export. Then a
  grouped tool list, the canvas, and an inspector holding Title, Caption, file
  format, JPEG quality, report size and estimate; annotations in their own capped
  scroller; and the selection. Status bar: drawing action, status, upload note,
  save state, output summary, and at a fixed place zoom, Hand and viewport size.
  "Replace other tab's edits" is never truncated. The empty state is one line,
  one button, the resumable draft and the promise that files stay local. A drag
  over it draws a solid outline.
  Below 900px: header, actions, tools, canvas, status, inspector, in DOM order.
- **Library.** Square thumbnails with text under them; backup and recovery notes
  are ruled rows.
- **Access pages.** Left-aligned title, two short paragraphs, one button.
- **Peak map.** Compact header, neutral ground, ruled disclosures in the details
  rail.
- **Map controls.** Card fill, 1px input-border, 4px, matching Leaflet's zoom.
- **Peak and ascent cards.** A one-line header in the page font over a rule, like
  the native tables. Tabs are text with a 2px bottom rule and reserved width.
- **Beta filter bar.** 3px toggle buttons with counts, blue when on.
- **Ascent form.** Capture actions are ordinary buttons; progress is text and
  `aria-busy`. The drop target is a plain overlay.
- **Send-GPX buttons.** Neutral buttons that name the service.
- **Report editor.** Keeps its word-processor toolbar; square and unshadowed.
- **Climber controls, dialogs, toasts.** Neutral floating panels and buttons.

## Unchanged

Slope, fire, avalanche, land, cell, snow and weather data colors; map and topo
marks; Strong, Probable and failure hues; the site-wide dark theme; the icon;
keyboard behavior; reserved feedback space; 44px targets for coarse pointers.
