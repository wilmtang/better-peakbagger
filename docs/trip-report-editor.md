# Trip-report and profile editor: markup, Markdown, and safety

## Profile biographies

The account editor (`/climber/climberedit.aspx`) uses the same Rich text,
Markdown with live preview, and Plain modes for its `ClimberText` biography.
The original textarea remains in the account form and is flushed synchronously
before native Save and other postbacks. Account fields and Save behavior stay
with Peakbagger. The existing editor enable/disable and preferred-mode settings
apply to both surfaces.

Profile markup receives the same conversion guard as reports. Unsupported tags
or attributes, including hidden biography sections, open in Plain mode and
remain unchanged until the user explicitly accepts conversion.

Ascent draft recovery, the TR drafts manager, automatic report credit, GitHub
ascent snapshots, and local-photo upload/Photo Topos return transactions remain
ascent-only. Biographies support images through hosted image URLs; the profile
editor does not store biography drafts locally or read other account fields.

`npm run verify -- profile-editor` checks desktop/narrow layouts, both themes,
200% zoom reflow, mode changes, image validation/retry, native Save flushing,
and layout stability in hidden browsers. Chrome loads the real unpacked
extension; Firefox renders the shipped profile bundle with settings APIs
stubbed. Native account submissions are intercepted in a masked fixture; this
does not prove live server acceptance or native browser focus behavior.

## Ascent reports

Peakbagger's ascent form does not accept ordinary HTML source. It accepts an
HTML-like dialect written with square brackets, such as `[b]bold[/b]`, then
turns those brackets into HTML when it displays the report. Every newline left
in the report also becomes a `<br>`.

Better Peakbagger keeps Peakbagger's `JournalText` textarea inside the original
form as the submitted source of truth. Rich text and Markdown are editing views
over that value; neither replaces the form or submits an ascent. The extension
flushes the active view synchronously before Preview, Save, an ASP.NET postback,
or page exit. If the feature is disabled while the page is open, it performs
that same flush, destroys its private editors, clears their source ownership,
and returns the form to the visible native textarea. Later Save, page-exit,
draft, and GitHub-snapshot work reads that native value.

## The 30-second model

There are three editing modes, but they do not pass their private document
formats directly to one another. They exchange one value through the original
`JournalText` textarea:

```text
                         submitted to Peakbagger
                                  ▲
                                  │ bracket-markup string
                                  │
                         JournalText textarea
                         (interchange + source of truth)
                           ▲          ▲          ▲
                           │          │          │
                    bracket string    │    bracket string
                           │          │          │
                    Rich converter    │    Markdown converter
                           │          │          │
                    TipTap document   │    CodeMirror string ──► preview HTML
                                      │
                                Plain mode
                         edits JournalText directly
```

The Markdown preview is not a fourth mode and never becomes source data. It is
a read-only rendering derived from the current CodeMirror string. The
allowlisted report AST is also not stored or passed between modes; it is a
short-lived intermediate value created during each conversion.

On every mode switch, the editor first flushes a dirty outgoing mode into
`JournalText`, then builds the incoming view from `JournalText`. The one
exception is an exact Markdown-source sidecar described below.

## Representations and ownership

| Representation | Owner | Data format | Role |
| --- | --- | --- | --- |
| Saved/form value | Peakbagger's `JournalText` textarea | String containing Peakbagger square-bracket markup and newlines | The only value submitted to Peakbagger and the interchange between modes |
| Rich document | [TipTap](https://tiptap.dev)/ProseMirror | Schema-constrained ProseMirror document; `getHTML()` exposes a clean HTML serialization | Editable Rich-mode state only |
| Markdown source | [CodeMirror 6](https://codemirror.net) | GFM Markdown string plus allowlisted inline HTML | Editable Markdown-mode state only |
| Markdown source sidecar | `state.mdSource`, and `source` in a Markdown draft | Exact Markdown string | Preserves the user's Markdown spelling when a round trip through bracket markup would rewrite it |
| Preview | A preview `<div>` | Generated safe HTML string | Read-only view of the current Markdown source; never parsed back |
| Report AST | `src/reports/report-markup.ts` | Plain JavaScript block/inline objects | Temporary common semantic form used only inside a conversion |
| Plain editor | The original `JournalText` textarea | The same bracket-markup string that will be submitted | Verbatim editing with no converter |

One report can therefore have several equivalent spellings:

```text
Markdown source    We climbed **Baker** under <span style="color:#2471a3">blue</span> skies.
Rich getHTML()     <p>We climbed <strong>Baker</strong> under <span style="color: rgb(36, 113, 163);" data-bpb-report-color="#2471a3">blue</span> skies.</p>
Report AST         paragraph(text, bold(text), text, color("#2471a3", text), text)
Saved JournalText  We climbed [b]Baker[/b] under [span style="color:#2471a3"]blue[/span] skies.
Preview HTML       <p>We climbed <b>Baker</b> under <span style="color:#2471a3">blue</span> skies.</p>
```

These values are semantically related, not byte-for-byte mirrors. Only
`JournalText` has submission authority.

Module ownership follows the same boundary: `src/reports/report-editor.ts` orchestrates
mode switches, dirty state, drafts, and `JournalText`; `src/reports/report-rich-editor.ts`
owns the TipTap schema and commands; `src/reports/report-md-editor.ts` owns only the
CodeMirror surface; and `src/reports/report-markup.ts` owns every format conversion,
sanitizer, and canonical serializer.

## Exact conversion paths

The orchestrator calls these converter entry points:

| Operation | Converter entry point |
| --- | --- |
| Enter Rich | `bracketToEditorHtml(JournalText.value)` |
| Flush a Rich edit | parse `richEditor.getHTML()` into a detached DOM, then `domToBracket(body)` |
| Enter Markdown without an exact sidecar | `bracketToMarkdown(JournalText.value)` |
| Flush a Markdown edit | `markdownToBracket(codeMirrorText)` |
| Refresh Markdown preview | `markdownToPreviewHtml(codeMirrorText)` |
| Enter or edit Plain | None; Plain is `JournalText` |

### Loading Rich mode

```text
JournalText bracket string
  → validate balanced bracket tags and attributes
  → safe HTML in a detached DOM
  → allowlisted report AST
  → generated editor HTML
  → TipTap parses HTML into its ProseMirror document
```

TipTap is rebuilt on every entry to Rich mode, so its undo history cannot cross
a mode switch. Loading may already produce a normalized or reduced Rich view,
but the original `JournalText` remains unchanged until the user actually edits
Rich mode.

### Editing and flushing Rich mode

```text
TipTap ProseMirror document
  → TipTap getHTML()
  → detached DOM
  → allowlisted report AST
  → canonical Peakbagger bracket string
  → JournalText
```

The schema is an early structural filter, but it is not trusted as the final
security boundary. The DOM-to-AST conversion validates the content again. A
Rich edit clears the Markdown-source sidecar because that old Markdown no
longer describes the document. TipTap may serialize a hex `style` value through
CSSOM as `rgb(…)`, so the Rich schema also carries its originally parsed color
token in `data-bpb-report-color`. The DOM converter revalidates that token; the
internal attribute never reaches `JournalText` or preview HTML.

#### Return and line breaks in Rich mode

Return follows the structure at the caret rather than always inserting the
same character:

| Caret context | Key | Result |
| --- | --- | --- |
| Paragraph or other prose block | Return | Starts a new block, normally a paragraph. Separate blocks are saved to `JournalText` with Peakbagger's two-newline paragraph separator. |
| Paragraph or other prose block | Shift+Return | Inserts a hard line break inside the same block, saved as one newline. |
| List item | Return | Starts the next list item; Return on an empty item exits the list. List items are intentionally single-spaced. |
| Preformatted block | Return | Inserts a literal newline. At the end of the block, three consecutive Returns exit back to a paragraph. |

The Rich surface also gives ordinary paragraphs a small bottom margin while
removing that margin inside list items. As a result, Return can look like two
lines in prose but one line in a list or preformatted block. This is structural
formatting, not intermittent key handling. It also means that Rich mode needs
only one Return for a new paragraph even though Peakbagger's native textarea
requires two newline characters.

### Loading Markdown mode

Normally the path is:

```text
JournalText bracket string
  → validate balanced bracket tags and attributes
  → safe HTML in a detached DOM
  → allowlisted report AST
  → generated canonical Markdown string
  → CodeMirror
```

If `state.mdSource` holds an exact Markdown string from the current editing
session or a restored draft, CodeMirror receives that string instead. This
avoids needless rewrites such as changing a user's list markers or emphasis
spelling merely because they visited another mode without editing it.

### Editing Markdown mode

CodeMirror only edits and highlights text. It does not parse, sanitize, or
render the report. The source pane uses GFM, list key bindings, and URL paste without the full
HTML authoring plugins. Raw HTML block tags are no longer automatically closed;
supported inline HTML still passes through the same report conversion pipeline.
Tables with lists or other block content in their cells use an allowlisted HTML
table in Markdown, since GFM pipe tables only support inline cell content. Rich
text, the Markdown preview, and saved bracket markup preserve those cell blocks.
Tables whose cells contain only a single paragraph continue to use pipe syntax.
The extension sends its string through two sibling outputs:

```text
CodeMirror Markdown string
  → Marked lexer tokens
  → allowlisted report AST ──→ canonical bracket string ──→ JournalText
                           └─→ generated safe HTML ───────→ DOMParser
                                                          └─→ adopted preview nodes
```

[Marked](https://github.com/markedjs/marked) is used only as
a GFM lexer. Its HTML renderer is never called. Raw HTML tokens become visible
text, while allowlisted HTML embedded in Markdown goes through the same
tag-to-detached-DOM parser used when loading
`JournalText`.

The preview and `JournalText` are printed from the same parsed semantics, so
they agree about supported structure and rejected input. The preview does not
prove pixel-for-pixel fidelity with Peakbagger's own stylesheet. The only HTML
parse happens after the allowlisted AST printer has escaped and serialized the
complete preview document; the editor adopts those parsed nodes without
assigning `innerHTML`. Toolbar and SVG icon markup is built directly as DOM
nodes.

### Plain mode

Plain mode exposes the original `JournalText` textarea. It does not pass the
source through the AST, detached DOM, TipTap, Marked, CodeMirror, or a
sanitizer. On entry, it performs one narrow presentation normalization:
zero-attribute `[br]`, `[br/]`, `<br>`, and `<br/>` spellings become newline
characters. Peakbagger renders those spellings identically, while newlines keep
the native textarea readable instead of presenting the report as one long line.

```text
explicit break tags → newlines
                         ↓
user keystrokes ↔ JournalText bracket string → Peakbagger form submission
```

Apart from that equivalent break spelling, Plain mode remains the verbatim
escape hatch, including for markup the Rich and Markdown converters do not
support. Break-shaped tags with attributes are not rewritten. Plain mode also
provides none of the semantic editors' safety filtering. Editing the native
textarea invalidates the exact Markdown-source sidecar, so a later switch to
Markdown regenerates its source from the current `JournalText` value.

## What sanitizes, and what only normalizes

Sanitizing decides whether content is allowed to reach `JournalText` or the
preview as active markup. Normalizing keeps allowed semantics but chooses one
canonical spelling or structure. Several components do only one of those jobs:

| Component | Sanitizes? | Normalizes? | What it actually does |
| --- | --- | --- | --- |
| TipTap schema | Partial, structural first pass | Yes | Refuses nodes and marks its schema cannot represent; turns editing operations and pasted content into a ProseMirror document, carrying the parsed color token across CSSOM serialization |
| CodeMirror | No | No | Stores a string, highlights syntax, continues lists, and manages Markdown undo history |
| Marked lexer | No | No | Tokenizes GFM syntax; Better Peakbagger, not Marked, decides which token types enter the AST |
| Markdown-token-to-AST mapper | Yes | Yes | Accepts known token types, validates links and images, parses the documented inline HTML and narrow figure/table forms, and keeps other HTML inert as visible text |
| Bracket-source parser | Yes | Yes | Requires balanced allowlisted tags, validates attributes, neutralizes unsupported tag-like source, and builds inert safe HTML |
| DOM-to-AST parser | Yes, authoritative for DOM input | Yes | Drops dangerous DOM nodes, unwraps unsupported elements to safe visible content where appropriate, and revalidates links, image sources, dimensions, raw inline colors, and TipTap-preserved color tokens |
| AST-to-bracket printer | No new validation | Yes | Serializes the already-validated AST, emitting canonical Peakbagger tags and escaping ordinary text that resembles HTML or bracket tags |
| AST-to-HTML printer | No new validation | Yes | Serializes the already-validated AST into allowlisted preview/editor elements with escaped text and attributes |
| AST-to-Markdown printer | No new validation | Yes | Serializes the already-validated AST into canonical Markdown plus safe HTML for features with no standard Markdown form |
| Preview `<div>` | No | No | Receives only AST-generated safe HTML and is never read back into source data |
| Plain mode | No | Break tags only | Presents zero-attribute break tags as equivalent newlines, then edits the submitted string directly |

Important normalization examples include:

- `strong` → `b`, `em` → `i`, and `strike`/`del` → `s` in saved markup;
- `font color="…"` → `span style="color:…"`;
- `p`, `div`, and `br` → Peakbagger's newline convention;
- loose legacy `- item` and `1. item` reports → real list tags after an edit;
- every table → `[table border="1"]`;
- DOM bold/italic/underline/strike styles → semantic AST marks;
- unsafe or unsupported source → escaped visible text, unwrapped visible
  children, or complete removal for dangerous elements, depending on where it
  entered.

## Mode-switch behavior

| Switch | What is flushed | What the destination receives |
| --- | --- | --- |
| Rich → Markdown | Dirty Rich document becomes canonical bracket markup; this clears `mdSource` | Canonical Markdown regenerated from `JournalText` |
| Markdown → Rich | Dirty Markdown becomes canonical bracket markup; exact Markdown remains in `mdSource` | Rich document regenerated from `JournalText` |
| Markdown → Rich → Markdown, with no Rich edit | Nothing is rewritten by Rich | The exact `mdSource` string is restored |
| Rich or Markdown → Plain | Dirty outgoing editor is flushed first | The actual `JournalText` string |
| Plain → Rich | Nothing is flushed by Plain | Rich document regenerated from the current `JournalText` string |
| Plain → Markdown | Nothing is flushed by Plain; Plain input has already cleared `mdSource` | Markdown regenerated from the current `JournalText` |

Dirty flags are deliberate. Merely opening Rich or Markdown may normalize or
omit unsupported content in that view, but does not overwrite the server value.
The first real edit serializes the entire active document, at which point those
normalizations become the new `JournalText`. Before Preview, Save, any ASP.NET
postback, or page exit, a pending dirty edit is flushed synchronously rather
than waiting for the typing debounce.

## Color conversion boundary

Color conversion follows the raw-token decision recorded in the archived
[color-conversion spike](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/trip-report-color-conversion-spike.md). For
ordinary DOM input, the converter reads the last raw inline `color` declaration
instead of `element.style.color`, then validates the token. For Rich output,
TipTap's internal `data-bpb-report-color` attribute preserves the parsed token
across its CSSOM-backed DOM serialization; the converter applies the same
validation again before constructing a color AST node.

Rich and Markdown accept three- and six-digit hex plus alphabetic tokens from
three through twenty characters. Accepted values are lowercased. An invalid
final declaration removes the color rather than falling back to CSSOM or an
earlier declaration. Four- and eight-digit alpha hex, five- and seven-digit
malformed hex, `rgb()`/`rgba()`, HSL, variables, URLs, quotes, and arbitrary CSS
remain inert or unstyled. Plain mode continues to preserve every spelling
verbatim except for its equivalent break-tag-to-newline presentation cleanup.

## Lossy import guard

Rich and Markdown deliberately omit, unwrap, or neutralize markup outside the
allowlisted report AST. `parseBracketWithDiagnostics()` returns that AST beside
structured `drop`, `unwrap`, and `neutralize` diagnostics. Detection is made at
the exact parser decision—unsupported tag or attribute, unsafe attribute, or
unsupported nesting—not by comparing serialized strings. Supported aliases,
legacy list structure, and whitespace normalization therefore remain safe and
do not produce false warnings.

Bare bracketed words such as `[this]` or `[sic]` are literal prose when they are
not real HTML tags and have neither attributes nor a matching closing tag.
They remain visible in Rich text and Markdown without a conversion warning;
after editing, their delimiters are entity-escaped in the submitted source so
Peakbagger cannot interpret them as tags. Real HTML/foreign-content tags,
attribute-bearing tokens and paired custom markup still use the guard.

When the server report has any lossy diagnostic, the editor starts in Plain
regardless of the saved mode preference. A concise status row names up to three
specific constructs, keeps the original `JournalText` visible and unchanged,
and offers one explicit **Convert anyway** action. Selecting Rich text or
Markdown while guarded chooses the intended destination but cannot switch modes
until that action is used. Conversion itself remains non-destructive until the
first edit; after acceptance, edit and Undo operate on the converted document,
not the unsupported source representation.

The same gate runs after **Restore draft** and after every Plain edit. Restoring
a lossy draft therefore stays in Plain even when its recorded mode was Rich or
Markdown. If the user repairs the unsupported source in Plain, the guard clears
without requiring conversion. If Plain introduces a new unsupported construct,
the guard is reinstated. The allowlist remains strict throughout; the action is
consent to the already-documented conversion, never permission to render unsafe
HTML.

## Supported Markdown

Markdown mode supports the GFM structures that have a useful, verified
Peakbagger equivalent:

| Markdown | Peakbagger output |
| --- | --- |
| `**bold**`, `*italic*`, `~~strike~~` | `[b]`, `[i]`, `[s]` |
| `` `inline code` `` | `[code]` |
| `#` through `######` headings | `[h1]` through `[h6]` |
| `> quote` | `[blockquote]` |
| `-`/`*` bullets and `1.` numbering, including nesting | `[ul]`/`[ol]`/`[li]` |
| GFM pipe tables | `[table border="1"]`/`[tr]`/`[th]`/`[td]` |
| Allowlisted HTML tables containing lists or multiple cell blocks | The same table tags, preserving nested `[ul]`/`[ol]`/`[li]` and paragraph breaks |
| fenced or indented code blocks | `[pre]` |
| `---` horizontal rule | `[hr]` |
| `[label](https://…)` and bare web URLs | `[a href="…"]` |
| `![alt](https://…)` | `[img src="…" alt="…"]` |
| `![alt\|300](https://…)`, `![alt\|300x200](https://…)` | `[img … width="300"]`, optionally with `height="200"` |
| `![](https://…/clip.mp4)` (also `.webm`, `.ogv`, `.ogg`, or `.m3u8`) | `[video src="…" controls …][/video]` |
| `![Video\|640](https://…)`, `![Video\|640x360](https://…)` | `[video … width="640"]`, optionally with `height="360"` |
| `![YouTube\|640x360](https://youtu.be/aqz-KE-bpKQ)` | A canonical, lazy YouTube player iframe that sends only Peakbagger's origin |
| two spaces plus newline, or an ordinary newline inside a paragraph | Peakbagger line break |
| a blank line | Peakbagger paragraph spacing |

The image-size suffix follows Obsidian's pixel convention. It changes the
image's dimensions, not its alt text, and each dimension must remain between 1
and 1,600 pixels. The source is still subject to Better Peakbagger's image URL
rules: HTTPS and root-relative Peakbagger paths work; an Obsidian vault-local
attachment path does not grant the extension access to that file.

Direct video uses the image form because Markdown has no standard video syntax.
An empty alt text and a recognizable media-file suffix creates a video; use
`![Video](https://…)` for a signed or extensionless direct media URL. The
Markdown preview and Rich editor show a native, non-autoplaying video control.
The saved report uses Peakbagger's `[video src="…" controls …][/video]` form,
including fixed native controls, metadata preload, inline playback, and a
no-referrer policy. Video pages
and iframe embeds are deliberately not supported, with one narrow exception:
a recognized YouTube watch, share, Shorts, Live, or embed URL is converted to a
canonical YouTube player iframe. Other video pages and all non-YouTube embeds
remain unsupported. The same `|width` or `|widthxheight` suffix used for images
sizes a direct video or YouTube player; Rich media controls resize with an
aspect-locked corner handle or the left/right arrow keys.
Height-only legacy media markup is represented canonically as `|x360`, so a
Rich/Plain → Markdown → Rich round trip does not discard that dimension.

Peakbagger-supported inline features without standard Markdown syntax use
allowlisted HTML inside Markdown, so Markdown mode remains portable text rather
than exposing Peakbagger's private bracket dialect:

```markdown
<u>underline</u>
<mark>highlight</mark>
H<sub>2</sub>O and x<sup>2</sup>
<small>aside</small>
<q>inline quote</q>
<span style="color:red">red</span>
```

The extension accepts only a single safe `color` declaration on `span` (or the
equivalent legacy `[font color="…"]` on import): three- or six-digit hex, or a
short alphabetic token. It does not accept arbitrary CSS.

## Supported Peakbagger markup

The following tags were verified against Peakbagger's rendered ascent-report
output and are represented in rich and Markdown modes:

- Inline: `b`, `strong`, `i`, `em`, `u`, `s`, `strike`, `del`, `small`,
  `mark`, `sub`, `sup`, `code`, `q`, `a`, `img`, `video`, the restricted
  YouTube `iframe`, and color-only `span`/`font`.
- Blocks: `h1`–`h6`, `blockquote`, `ul`, `ol`, `li`, `table`, `tr`, `th`,
  `td`, `pre`, and `hr`.
- Compatibility imports: `p`, `div`, and `br` are accepted, then normalized to
  Peakbagger's documented newline convention. Older Better Peakbagger reports
  whose lists were saved as `- item` or `1. item` lines import as real lists and
  are emitted as list tags after an edit.

Aliases normalize to one canonical spelling: `strong` becomes `b`, `em`
becomes `i`, and `strike`/`del` become `s`. Tables always receive
`border="1"`, matching the server-verified form that remains legible in
Peakbagger's report page.

The rich toolbar exposes the common actions without becoming a wall of
controls: block style (paragraph, six heading levels, quote, preformatted),
bold, italic, underline, strikethrough, link, image, direct video or YouTube, table, both list types,
horizontal rule, and undo/redo, with live active states that follow the caret.
Selecting an image or direct video reveals one lower-corner handle. A YouTube
player keeps the same editor-owned corner handle visible so its own clicks
remain available for playback; dragging it
resizes the media without distorting its aspect ratio, and the left/right arrow
keys on the focused handle provide precise adjustment. The resulting pixel
dimensions are stored in Peakbagger's existing `width`/`height` media
attributes and remain bounded to 1,600 pixels per axis.
Less-frequent inline formats — inline code, highlight, sub/superscript, small,
inline quote, and a named-color text palette — sit one click away behind the
"Aa" control. While the caret is inside a table, a contextual row offers
add/delete row and column, header-row toggle, and table removal.

### Format painter

The roller button copies formatting from the selection or caret, in Rich text
only. The other modes edit source text, which has no formatted selection to copy.

| Do this | What happens |
| --- | --- |
| Click, or Ctrl/Cmd+Alt+C | Copies the format. The next selection receives it and the painter ends. |
| Double-click, or Shift+Enter on the button | Stays armed for as many selections as you make. The button shows a short bar. |
| Select text with the pointer | Applies when the selection ends, including double- and triple-click. |
| Select text with the keyboard, then Ctrl/Cmd+Alt+V | Applies. A keyboard selection grows a key at a time, so it never applies by itself. |
| Esc, the button, or the × | Cancels. So do typing, opening another popover, changing mode, and pressing outside the editor. |

While armed, the button is pressed, the pointer over the text becomes a roller, and
a popover states what to do next. It floats like the other popovers, so nothing
moves. A plain click that selects nothing leaves the painter armed.

Painting replaces the target's inline formatting with the copied marks, which may
mean removing them, and is one Undo step. Undo does not end a double-click run.
The copied marks come from the first text selected. Links are neither copied nor
removed, since a link is a destination rather than a format.
The block style (paragraph, heading, quote or preformatted) follows only when the
selection covers whole blocks. Captions can be the source or target of inline
formatting but never give or take a block style. A selected photo has no format to
copy. `npm run verify -- layout-stability --surface=captions` drives these gestures
with a real pointer and keyboard, hidden, in Chrome and Firefox.

### Image captions

Click **Write a caption…** beneath any image in Rich text to start typing.
Captions are separate from the image's alt description. Select caption text to
format it with Bold, Italic, Underline, Strikethrough, **Aa** (highlight, inline
code, sub/superscript, small, inline quote and color), and Link. Bracket, Markdown
and preview conversions all keep that formatting.
The placeholder disappears while its empty field has the caret. In Rich text
and preview, captions use smaller, centered, italic secondary text so they stay
visually distinct from the surrounding report prose. Italic inside a caption
therefore turns upright in Rich text and preview so it remains visible;
Peakbagger's own page shows captions upright, where it appears italic.
Entering or clearing a caption keeps the photo and surrounding report steady,
including when the image is the report's last block. A following paragraph is
created only when keyboard navigation or Enter needs it.
Photo Topos also has an optional **Caption** field, which is inserted beneath
the photo or updates the caption when you save the photo back to the report.
The Rich editor's image-link panel uses the same optional **Caption** field;
adding a linked image there no longer presents caption text as an accessibility
description.
Existing alt text is retained separately. A photo-editor return preserves a
caption you changed in the report while the photo editor was open.
Click the caption to edit it, or select the photo and use **Edit caption**.
**Remove caption**, or deleting the caption's last character, keeps the image
and its dimensions and restores the empty placeholder. Arrow keys move between
normal report text and the image, skipping its caption. From a selected image,
Left/Up moves before it and Right/Down moves after it; an empty paragraph is
created when needed. Click the caption to enter it. Enter (or Shift+Enter) from
a caption starts an unformatted paragraph after the image.
Backspace at the start selects the whole figure;
another deletion removes the photo and caption together. Undo restores them.
A caption is one line of text, so block styles, lists, tables, rules and media
are disabled while editing one, and every tool except Undo and Redo is disabled
while the figure itself is selected. Typing and pasting stay literal: `**bold**`
remains those characters and pasted text arrives unformatted, because only the
toolbar and its shortcuts apply formatting.

A captioned photo is a block. Adding a caption to an inline photo splits the
surrounding prose without discarding its text or formatting. Existing image links
are preserved. Captions also work in list items and table cells. Empty captions
and their placeholders are not saved: they normalize to ordinary images.

Captions stay with their photo during resizing, local preview resolution, draft
restoration, Photo Topos replacement, and upload. In the document model a figure
contains the existing `image` node inside a constrained media block, followed by
a text-only caption block that accepts the report's inline marks. This keeps the established exact-occurrence photo
replacement and source-rewrite paths unchanged. The serializer removes editor
wrappers and emits a compact figure without layout newlines inside it:

```text
[figure][img src="https://example.com/ridge.jpg" alt="Rocky ridge" width="320"][figcaption]Looking north from the summit.[/figcaption][/figure]
```

Markdown preserves the explicit relationship through a narrow HTML form, rather
than guessing that nearby prose is a caption:

```html
<figure><img src="https://example.com/ridge.jpg" alt="Rocky ridge" width="320"><figcaption>Looking north from the summit.</figcaption></figure>
```

The caption can be edited in Markdown; returning to Rich restores the attached
caption. Caption formatting appears there as the same allowlisted inline HTML
(`<b>`, `<i>`, `<a href>`, `<span style="color:…">` and so on) rather than
Markdown delimiters, because this block is HTML to Marked. Delimiters and table
pipes in generated caption text are entity-escaped to remain literal. Plain mode
shows the bracket form, such as `[figcaption]Looking [b]north[/b][/figcaption]`.
The parser permits one image, optionally linked, followed by one caption of
formatted text. Malformed figures, arbitrary attributes/styles, and media, nested
figures or block structure inside a caption retain conversion diagnostics; the
figure path does not widen the general HTML allowlist.

Photo Topos' **Caption** field is plain text. Returning with the text unchanged
keeps the report's caption formatting; returning with edited text replaces the
caption with that plain text.

Live compatibility evidence: a saved
[Mount Niblock ascent](https://www.peakbagger.com/climber/ascent.aspx?aid=3358087)
reopened with two compact `figure`/`figcaption` pairs in Peakbagger's Trip Report
field. The public report renders both image/caption pairs in a separate logged-out
browser without the extension. Peakbagger's native page shows captions as plain,
left-aligned text; the centered italic styling described above applies to Rich
editing and preview. The original Save action was not observed during this check.
See the [archived verification record](https://github.com/wilmtang/better-peakbagger/blob/9bcb42a3e0572218f7fe244eeaacf6197fab54f1/docs/archive/report-image-captions.md).
That evidence covers plain captions. Formatted captions use the same inline tags
Peakbagger renders elsewhere, but a saved formatted caption has not been checked on
the live site.

### Photo topo editor and library handoff

The Rich toolbar's image popover preserves direct URL insertion and adds two
extension-owned paths: **Upload and edit…** and **Choose from library…**. These
toolbar actions do not put an ImgBB API key into the Peakbagger content script. The report surface sends only its cleaned climber/ascent/peak identity
to the worker, which opens `photos/photos.html` with a random return context
bound to the source tab/frame and editor tab.

An uploaded or reused library item returns only a clean local photo id, HTTPS
image URL, alt text, and an optional width-only display hint chosen in Photo
Topos. The hosted raster remains full resolution. The worker accepts that result once,
while the context is fresh, and the report editor revalidates it before
inserting a normal image node. Expired, replayed, mismatched-tab, malformed, and
non-Rich results fail closed. If the report tab disappears after ImgBB accepts
the upload, the upload remains in the local photo library; insertion is a later
operation and cannot roll it back.

With ImgBB configured and its optional host access granted, users can paste an
image directly into Rich text. The image is decoded and re-encoded without source
metadata, then saved to extension-owned IndexedDB before its TR draft is persisted.
Each source and flattened snapshot is bounded to 16 MiB; existing decoded-image
bounds still apply. A **Not uploaded** label and **Edit photo** action accompany
the image. Double-click opens an editable copy in Photo Topos; **Save and return**
updates the local report image without uploading. Autosave in that separate tab
cannot mutate the snapshot already accepted by the TR.

Local images use reserved `https://bpb-photo.invalid/<uuid>` references through
Rich text, Markdown, Plain, and draft restoration. The image node view resolves
pixels through report-scoped worker messaging; credentials never enter the content
script. These references are device-local and are not hosted image links.

A trusted Save Ascent click (either button) or implicit form submission grants a
bounded upload workflow. The report becomes temporarily inert while its remaining
photos upload sequentially. The worker owns credentials, report identity checks,
revision-checked upload journals, and confirmed public URLs. Only after all URLs
are available does the editor replace local references and resume native form
submission. After replacement, the worker verifies the report owner and exact
accepted image URL before recording a bounded, idempotent draft reference in
the photo library. Upload success alone does not count as insertion or prove a
server Save. Reference persistence failures retain the hosted URLs and retry
only bookkeeping on the next Save Ascent attempt. Native form validation resumes
through `requestSubmit`; the extension never clicks Save or bypasses validation with
`submit()`. Failures keep the report open. Confirmed uploads are reused, definite
provider refusals allow correction, and uncertain outcomes require reconciliation
in the photo library/ImgBB rather than automatic duplicate uploads.

`node scripts/verify-report-photos.mts` checks the real packaged extension in
hidden Chrome over an HTTPS Peakbagger fixture, including clipboard paste, draft
restoration, double-click editing, local return, and the final native form POST.
It mocks ImgBB and optional permission status, so it does not prove live uploads,
native permission prompts, or Peakbagger server acceptance. Screenshots go to
`tmp/report-photos` (or `BPB_REPORT_PHOTOS_OUTPUT`).

The complete upload, local-catalog, credential, recovery, and deletion
contracts live in [photo-topo-editor.md](photo-topo-editor.md).

## Deliberate restrictions

Peakbagger was observed rendering `iframe` markup, and the site accepts a much
broader HTML-shaped surface than a trip-report editor should expose. Better
Peakbagger therefore does **not** generate or execute:

- iframes other than a canonical YouTube player, plus `audio`, `object`, or
  `embed`;
- `script`, forms, controls, or event-handler attributes;
- HTML outside the documented inline allowlist and narrow figure/table forms;
- `javascript:`, `data:`, filesystem, browser-internal, or protocol-relative
  URLs;
- arbitrary `style` attributes.

Plain mode is the explicit verbatim escape hatch for an experienced user who
needs Peakbagger markup outside the allowlist. Merely opening Rich or Markdown
and switching modes does not rewrite the server value. Once content is actually
edited in Rich or Markdown, unsupported tag-like text is entity-escaped so it
will remain visible text after Peakbagger renders it instead of becoming active
HTML.

Links allow HTTP, HTTPS, `mailto:`, root-relative Peakbagger paths, and local
fragments. Images and direct videos are stricter: only HTTPS or root-relative
sources are emitted; image dimensions are bounded; the local preview uses a
no-referrer policy, and video never autoplays. A recognized YouTube URL is
instead emitted as a canonical iframe with `strict-origin-when-cross-origin`,
because YouTube rejects unidentified player requests with error 153.
Cross-origin player requests therefore identify only
`https://www.peakbagger.com/`, never the ascent path or query string. A remote
image, video, or YouTube player can make a request to its host when it is
visible in the Rich editor or Markdown preview. Media in the final saved report
is also loaded by Peakbagger and therefore makes a request to that host when
someone reads the report. Direct videos retain no-referrer in saved markup;
remote images use Peakbagger's page policy. These policies do not hide the
requesting browser's IP address or ordinary request metadata.

## Known gaps

- A remote image that fails to load cannot be double-clicked into the photo
  editor. A broken inline image renders as a small alt-text box, and selecting
  it on the first click shows its resize handle over that box, so the second
  click lands on the handle. A loaded image keeps the handle at its corner.
  Older reports whose image hosts have gone away are the likely case. Found
  when the editor tests moved to real browsers; the editor behavior is
  unchanged.

## Device-local trip report draft lifecycle

Trip report drafts are recovery snapshots for the trip-report field. They are separate
from the 30-minute prepared ascent drafts created by activity capture and from
the optional GitHub save-time snapshot. A TR draft uses extension
`storage.local`, not Peakbagger storage, `storage.sync`, or `storage.session`,
and never leaves the browser profile. It is not synced to another browser or
device and is not sent to Peakbagger, GitHub, or the extension developer.

`src/reports/report-editor.ts` owns persistence and recovery. The pure
`src/reports/report-drafts.ts` module is the shared identity, expiry, and limit contract
used by the editor and the manager in `options/drafts.ts`.

### Identity: one key per climber and form target

The key, rather than the stored object, carries the draft's editing target:

```text
bpbReportDraft:<cid>:a<aid>   existing ascent
bpbReportDraft:<cid>:p<pid>   new ascent opened for a known peak
bpbReportDraft:<cid>:new      new ascent with no ascent or peak id
```

`aid` takes precedence over `pid`, and a missing `cid` becomes the literal
owner segment `0`. Keys read by the manager must match the all-digit grammar;
an unrelated `storage.local` entry or malformed `bpbReportDraft:` key is never
treated as a TR draft. Opening a parsed key reconstructs the corresponding
`ascentedit.aspx` URL. The unknown owner `0` is omitted from that URL instead of
being sent as a real climber id.

Identity is form-scoped, not tab-scoped or revision-scoped. Two open tabs
editing the same ascent, two new-ascent tabs for the same `pid`, or two generic
new-ascent tabs for the same `cid` share one key. The worker serializes mutations
and compares the editor's observed storage generation before writing, so a stale
editor cannot replace another editor's newer recovery copy. A conflict retains
the current page text and offers **Copy Markdown**; it does not prove another tab
is currently open. There is no automatic merge.

Startup pruning completes before the editor reads its draft version and shared
deletion epoch. Otherwise retiring an unrelated expired draft could invalidate
this editor's absence snapshot and incorrectly reject its first autosave. Cleanup
of the current expired record also completes before editing begins. The shared
deletion barrier remains enforced for genuinely stale editors.

### Exact stored record

`storage.local` stores a structured object, not a JSON string. The current
writer produces this shape:

```ts
type ReportDraftRecord = {
  text: string;
  mode: "rich" | "markdown" | "plain";
  savedAt: number;
  storageGeneration?: string;
  source?: string;
  label?: {
    peak?: string;
    date?: string;
  };
  pendingSave?: {
    attemptId: string;
    requestedAt: number;
    identity: { cid: string; aid: string | null; pid: string | null };
  };
};
```

There is deliberately no schema version today. The fields have these exact
roles and authority boundaries:

| Field | New-write requirement | Meaning and constraints |
| --- | --- | --- |
| `text` | Required | The flushed `JournalText` value: Peakbagger bracket markup plus newlines. This is the recovery copy of the submitted representation. It is never TipTap HTML, a ProseMirror document, preview HTML, or Markdown. |
| `mode` | Required | The authoritative authoring mode at the write: `rich`, `markdown`, or `plain`. `plain` is written only after a live feature-disable handoff so later native edits can replace the prior recovery snapshot. Ordinary Plain mode and an editor disabled before initialization do not acquire autosave ownership. |
| `savedAt` | Required | `Date.now()` in milliseconds at the write. It drives ordering, display, expiry, and pruning; it is not an ascent time or content revision id. |
| `storageGeneration` | Worker-assigned | Opaque mutation identity used for compare-and-swap. Older records may omit it. |
| `source` | Markdown only | The exact CodeMirror string, including the user's Markdown spelling and whitespace. It is an authoring-fidelity sidecar; `text` remains the Peakbagger-facing value. Rich writes omit it because a Rich edit invalidates any earlier Markdown spelling. |
| `label.peak` | Optional | Display-only selected peak name, or the matching prepared-draft peak name when the native picker is not ready. It is trimmed and capped at 200 characters. The key, not this label, is identity. |
| `label.date` | Optional | Display-only raw trimmed `DateText`, capped at 20 characters. It is intentionally not normalized into the backup date identity. |
| `pendingSave` | Save attempt only | Recovery metadata recording a unique attempt marker, when Save began, and the exact Add/Edit form identity. It does not prove success or authorize deletion; the worker separately binds the matching marker to the sender tab. |

`label` is omitted when both members are empty. Label extraction is isolated in
its own `try`/`catch`: missing or changed optional form controls may make the
manager title less friendly, but cannot block saving the report. No other
ascent fields, cookies, GPX points, coordinates, page/provider URL fields,
preview HTML, report AST, or editor history are stored in a TR draft. The
report strings can of course contain links the author put in the report.

A normal Rich record has one report representation:

```js
{
  text: "Windy [b]summit[/b] day.",
  mode: "rich",
  savedAt: 1780000000000,
  label: { peak: "Example Peak", date: "7/21/2026" }
}
```

A normal Markdown record carries two representations of the same intended
report:

```js
{
  text: "Windy [b]summit[/b] day.",
  mode: "markdown",
  source: "Windy **summit** day.",
  savedAt: 1780000000000
}
```

Why keep both? `text` can be restored directly into Peakbagger's form and is
what Peakbagger would receive. `source` restores the exact Markdown editing
experience and is what **Copy Markdown** returns. Reconstructing Markdown from
`text` preserves supported meaning but can rewrite list markers, emphasis
spelling, whitespace, or safe inline HTML. Neither field contains Rich editor
state: Rich formatting survives because `text` encodes it as Peakbagger tags.

### Runtime validation and backward compatibility

The writer is stricter than the reader. New writes always provide the shape
above, but the shared `validRecord()` guard intentionally requires only a
non-array object with string `text` and finite numeric `savedAt`. This lets
older records without `mode`, `source`, or `label` remain recoverable.

Optional data is consumed defensively:

- restore uses the stored mode only when it is recognized; otherwise it keeps
  the current mode;
- the exact Markdown sidecar is used only when `mode === "markdown"` and
  `source` is a string;
- malformed or missing label members are ignored in favor of a key-derived
  fallback title;
- malformed optional fields do not invalidate otherwise recoverable `text`.

The minimal guard does not prove that `source` and `text` describe the same
semantics, nor does it authenticate a record. Page scripts cannot directly
access extension storage, but code changes and manual extension debugging can
still create inconsistent records. On such a record, `text` controls form
recovery while a qualifying `source` controls restored Markdown and the
manager's **Copy Markdown** output.

### Write path and decision order

Only Rich and Markdown modes autosave. An edit restarts an 800 ms timer; after
that pause, `saveDraftNow()` runs this sequence:

1. Cancel the pending autosave timer so the same edit does not leave a second
   scheduled write behind this attempt.
2. Return unless the editor has reached `rich` or `markdown`, or has explicitly
   handed ownership to the native textarea after live disable. This rejects
   ordinary Plain mode, an editor disabled before initialization, and page exit
   racing initialization; those states must not create `mode: null` records.
3. Synchronously flush a dirty editor into `JournalText`. Classification then
   sees the bracket representation a postback would submit, not stale private
   editor state.
4. Skip an unchanged snapshot. An untouched empty or generated-credit-only
   editor does not delete another tab's recovery copy.
5. Build `{ text, mode, savedAt }`, add exact Markdown `source` only in
   Markdown mode, and best-effort add `label`.
6. Serialize this editor's snapshots through the worker, comparing the last
   observed record/deletion version before each mutation. Explicitly cleared
   reports remove that version; recoverable reports replace it. Show the saved
   timestamp only after acknowledgement. A competing tab's change preserves
   its record and offers a recovery copy of this editor's text.

A `pagehide` handler also synchronously flushes and starts a best-effort
`saveDraftNow()`. Storage failure is deliberately non-blocking because the live
form value still belongs to Peakbagger; the UI does not claim success unless
the write resolves.

Plain mode edits `JournalText` directly and deliberately does not write, update,
or remove a TR draft. It therefore has the native textarea's recovery risks,
and a draft previously written in Rich or Markdown mode can remain unchanged
while the user continues in Plain mode. Live feature disable is narrower: it
cancels the pending editor timer, invalidates any queued callback, records the
handoff as `plain`, and keeps the existing Save/page-exit recovery path alive so
native edits and pending local photos remain recoverable without trusting the
destroyed Rich or Markdown state.

### What counts as no recoverable report

An empty editor is a deletion, not a zero-byte recovery snapshot. The writer
removes the matching key and clears its saved-status text when either condition
holds:

- `JournalText` contains only spaces, tabs, CR/LF line endings, or other source
  whitespace after the active editor flushes; or
- the canonical bracket document contains only the optional generated credit,
  with surrounding blank space or newlines.

The credit test does not duplicate the credit sentence, markup, browser store
URL, or a regular expression. At runtime the editor derives ignored canonical
documents from the same `REPORT_CREDIT` value it inserts. It records the raw
bracket form, the actual bracket → Markdown → bracket form, and, when a seeded
credit enters an editor, the real Rich or Markdown serialization. Those forms
matter because equivalent editor documents need not be byte-identical: TipTap
can split nested marks around a link, while Markdown can use safe inline HTML
for the `small` element.

Candidate bracket source is parsed into the allowlisted AST and serialized back
to canonical bracket markup. That removes insignificant outer whitespace and
editor spelling differences before comparison. A report with any user content
in addition to the credit remains recoverable and is stored normally. If
parsing unexpectedly throws, the writer fails toward data retention and saves
non-whitespace source; uncertainty must not delete the only local recovery
copy.

No credit marker or boolean is persisted. This is a write-time policy over
runtime-derived representations, not an installation migration that scans and
rewrites every historical draft.

### Recovery on form load

The editor reads only the key for the current climber and form; it does not scan
other drafts before deciding whether to offer recovery. It ignores a missing or
structurally unusable record, removes one older than 14 days, and removes a
whitespace-only stored `text`. It compares the remainder with Peakbagger's
server-rendered `JournalText` after normalizing CRLF/CR line endings to LF and
trimming both values.

Expiry, empty-record cleanup, and recovery-panel Delete supply the observed
saved time and storage generation. The worker compares them within its mutation
queue, preserving any newer same-key save. Detaching a failed Save's metadata
uses the same comparison; a successful rewrite returns the generation used by
the recovery offer. Terminal Save/Delete handling keeps its separate semantics.

- If the values match, no recovery prompt appears. For a Markdown draft, the
  exact `source` sidecar is adopted so a postback does not needlessly rewrite
  the user's Markdown spelling.
- If the values differ, the editor offers **Restore draft**, **Delete draft**,
  and **Manage drafts**. It never applies a differing draft silently.
  Switching modes or leaving the form preserves that offer. After deletion,
  leaving the untouched form cannot recreate the draft from the server copy.
- Restoring replaces `JournalText`, restores the recorded mode when valid, and
  reuses the exact Markdown sidecar when present. Opening a row from the manager
  returns to this same recovery gate; the manager cannot bypass it.

Both the persistent footer action and the recovery-panel action disable only
their own manager controls while the worker opens Settings. Report editing
remains available. A missing response, rejected runtime message, forbidden
sender, or tab-creation failure produces bounded live-region copy—“Couldn’t
open report drafts. Try again.”—then re-enables the actions for retry.

Restore is intentionally not an immediate storage write. The record remains
the recovery source until a later edit/autosave, explicit deletion, or a
worker-confirmed Peakbagger Save. The server copy is never overwritten merely
because a draft exists or because the manager's **Open** link was used.

### Retention and management

The nominal TTL is 14 days and the nominal global target is 30 drafts, newest
first. These are lazy cleanup rules, not timers or a hard write-time quota:

- Opening an editor removes expired records and prunes fresh records after the
  newest 30, oldest first. It preserves the current form's key even when that
  key falls in the excess set, so storage can temporarily contain 31 valid
  records rather than delete the report currently being edited.
- Opening Settings → **Trip report drafts** removes expired records, but does not enforce
  the 30-record target. A newly written 31st draft can therefore remain until a
  later editor initialization performs pruning.
- Deletion markers expire after 14 days; pruning also keeps the newest 60,
  with a one-minute protection window for recent Undo barriers and an exception
  for the active editor key. Retiring any draft key first advances one durable
  deletion epoch. Editors read it with their draft snapshot, so an old tab that
  observed absence cannot recreate cleared work after a marker is compacted.
  Existing record generations continue to order edits independently.

These are lazy cleanup rules. There is no expiry timer, write-time quota, or
background sweep, so expired or excess records can physically remain until an
editor or the manager next performs the relevant cleanup.

The manager reads all local storage but renders only parseable draft keys with
minimally valid records, newest first:

- title uses bounded `label.peak` and `label.date`, then a key-derived fallback;
- the mode badge says Markdown only for `mode === "markdown"`; historical
  records without that exact value follow the Rich-compatible fallback path;
- the excerpt uses exact Markdown `source` when qualified, otherwise converts
  bracket `text` to Markdown, collapses whitespace, and caps display at 160
  characters;
- **Copy Markdown** uses the same exact-source-or-convert rule; when clipboard
  access is missing or refused, the manager reveals that complete result in a
  labelled readonly textarea, focuses and selects it, and returns focus to the
  triggering control after Done or Escape;
- **Open** reconstructs the form URL, but the destination editor's normal
  compare-and-offer gate still owns Restore.

Deleting one or all drafts removes storage immediately and holds copies only in
the open manager page for a six-second Undo window. Before bulk deletion, the
button and the native confirmation both state the exact draft count; Cancel or
Escape leaves storage unchanged. Live `storage.onChanged` refreshes preserve an
active Undo row and the focused row/action. If that row disappears, focus moves
to a nearby available control or the empty-list state; refresh never takes
focus from another field. An Undo snapshot is not discarded until `storage.local.set()`
actually succeeds. A transient restoration failure therefore leaves an
actionable Undo control for retry instead of losing the manager's only copy.
If the window closes without Undo, or the manager itself closes, those
in-memory copies are no longer recoverable through the extension.

A confirmed, GitHub-mirrored Peakbagger Delete is terminal for the matching
draft. The deletion module records the worker transaction first, then signals
the editor to remove the draft and suppress page-exit autosave before the
original native Delete submitter is resubmitted. Cancelling the combined
confirmation or failing to prepare GitHub cleanup leaves both Peakbagger and
the local draft unchanged.

### Pending and confirmed Peakbagger Save

Clicking either Peakbagger **Save Ascent** button, or completing a valid
implicit form submission with no named submitter, flushes `JournalText`, refreshes
the local draft with `pendingSave`, captures the optional GitHub handoff once,
and registers a short-lived worker intent. The intent is bound to the exact
`cid` plus Add/Edit target and to the sending tab. The ordinary click → submit
sequence is idempotent. Named non-Save submitters such as Cancel, Delete, and
GPS Preview do not register an intent. The extension never clicks Save itself.

Peakbagger can return either the edit form with validation feedback or an
Add/Edit success view on the same URL. Validation, navigation, and network
failure leave the local recovery record in place; a new editor instance offers
it through the normal compare-and-restore gate. On a success view,
`ascent-saved.js` obtains the one unambiguous saved ascent id and asks the
worker to confirm it. For Edit, both the URL `aid` and reported saved `aid` must
equal the pending ascent. For Add, the unchanged URL `cid` and `pid` must equal
the pending form and the new positive `aid` must come from the bounded success
panel. The sender tab must also be the one that registered the intent.

Only that worker-confirmed match may remove the local draft. The stored
`pendingSave.attemptId` must still equal the worker intent; a newer same-key
draft from another tab is retained. The worker then consumes the pending
session record. It serializes registration, confirmation,
cancellation, tab cleanup, and expiry so a replacement intent cannot be
consumed by an older confirmation. It reports the exact removed draft key back
to the success surface; the still-live editor then enters terminal state so
`pagehide` or an already-running autosave cannot recreate the removed record.
Identity mismatch, duplicate confirmation, expired intent, or storage failure
fails toward retention. Explicit **Delete draft** still removes the local copy
and cancels a matching pending intent by user choice.

### Reviewer questions this design must keep answering

- **Can Rich HTML enter storage?** No. A dirty Rich document must pass through
  `domToBracket()` before `text` is built; `getHTML()` and ProseMirror JSON are
  never draft fields.
- **Can Markdown be reconstructed exactly from `text`?** No. Exact spelling is
  available only from qualifying `source`; conversion promises supported
  semantics, not byte identity.
- **Can an empty or generated-credit-only page create a timestamped row?** No.
  The post-flush decision removes the key in Rich and Markdown, including after
  real content is deleted back to only credit.
- **Can a disabled, Plain, or not-yet-initialized editor write?** No. Only the
  two initialized autosave modes cross the write boundary.
- **Can display metadata retarget a draft?** No. Only the parsed key controls
  the Open URL and recovery lookup; `label` is presentation-only.
- **Can the manager silently apply a draft?** No. It can navigate, copy, and
  delete; the destination editor owns explicit Restore.
- **Does `storage.local` mean permanent or synced?** No. It is profile-local,
  subject to browser and extension storage lifecycle, and bounded only by lazy
  application cleanup.
- **Does one key mean one editing tab?** No. It means one climber/form target;
  same-target tabs are last-writer-wins.

## Preview fidelity

The extension editor's width is bounded by both its native form and the visible
viewport. Its toolbar, mode controls, draft recovery, and conversion warning
therefore reflow even when Peakbagger's surrounding table remains wider than
the window. The native form and Plain textarea keep Peakbagger's own sizing.

Markdown mode renders its preview live in a split pane beside the source
(stacked below it when the form column is narrow), re-rendering as you pause
typing and following the source pane's scroll position. The preview shows the
exact semantic structure the converter will save, with the extension's compact
editor styles. Peakbagger's report page owns the final colors, heading
alignment, font sizes, and margins, so the preview intentionally does not
claim pixel-for-pixel fidelity with that legacy stylesheet. Plain mode always
shows the exact bracket source.

## Regression boundaries

- Parser tests pin structured drop/unwrap/neutralize diagnostics for unsupported
  tags, attributes, and nesting, while proving aliases, legacy lists, and
  whitespace normalization remain warning-free.
- `test/reports/report-markup.browser.mts` pins Markdown tokens, bracket aliases, DOM
  import, canonical output, unsafe-input neutralization, raw color validation,
  TipTap color-token revalidation, and round trips.
- `test/reports/report-editor-mount.browser.mts`,
  `test/reports/report-editor-modes.browser.mts`,
  `test/reports/report-editor-media.browser.mts`, and
  `test/reports/report-editor-drafts.browser.mts` pin the native-textarea source of
  truth, untouched-value preservation, expanded rich DOM, toolbar active
  states, image-source validation, hex-color preservation after Rich and
  Markdown edits, undo isolation across mode switches, mode switching
  (including invalidation of stale Markdown source after a Plain edit), the
  Plain-first conversion guard, explicit conversion, guarded draft restore, local
  drafts, whitespace-only and runtime-derived credit-only suppression, deletion
  back to credit-only in both editors, disabled-editor write rejection, and
  pre-postback flushing. The draft suite also pins live disable from both rich
  modes through native editing, pending autosave, Save snapshot, page exit, and
  restore. They drive the TipTap and CodeMirror instances through the mount's
  test handle.
- `test/reports/report-drafts.test.mts` pins key construction/parsing, edit URLs,
  compatibility record validation, fallback titles, and expiry arithmetic.
- `test/options/options-github.browser.mts` pins manager ordering, labels, exact Markdown copy
  versus bracket conversion, expiry cleanup, live refresh, and reversible
  single/bulk deletion.
- `test/project/manifest-capture.test.mts` pins the vendored parser before the converter
  and editor in the real content-script list.
- `npm run verify -- browsers` loads the unpacked extension in hidden Chrome and
  Firefox and exercises each store-specific credit, real typing, Ctrl/Cmd+B,
  the `1. ` input rule in Chrome, live
  toolbar states, the CodeMirror source pane with its live split preview,
  hex-color preservation across Rich and Markdown, toolbar table insertion and
  growth, and draft restoration against the masked ascent form fixture.

## Peakbagger render test
```
=== BETTER PEAKBAGGER TAG TEST ===

--- Emphasis ---
Bold b: [b]bold[/b]
Strong: [strong]strong[/strong]
Italic i: [i]italic[/i]
Emphasis em: [em]emphasis[/em]
Underline u: [u]underline[/u]
Strike s: [s]strike[/s]
Strike strike: [strike]strike[/strike]
Strike del: [del]deleted[/del]
Small: [small]small[/small]
Mark: [mark]highlight[/mark]
Sub: H[sub]2[/sub]O
Sup: x[sup]2[/sup]
Code: [code]inline_code()[/code]

--- Headings ---
[h1]Heading 1[/h1]
[h2]Heading 2[/h2]
[h3]Heading 3[/h3]
[h4]Heading 4[/h4]
[h5]Heading 5[/h5]
[h6]Heading 6[/h6]

--- Quotes ---
[blockquote]Block quote line.[/blockquote]
Inline q: [q]quoted[/q]

--- Links ---
Link: [a href="https://www.peakbagger.com/"]Peakbagger[/a]
Link new tab: [a href="https://www.peakbagger.com/" target="_blank"]new tab[/a]

--- Images ---
Image: [img src="https://www.peakbagger.com/image/header.jpg" alt="test"]
Image sized: [img src="https://www.peakbagger.com/image/header.jpg" width="120"]

--- Video / embeds ---
Iframe: [iframe width="320" height="180" src="https://www.youtube.com/embed/aqz-KE-bpKQ"][/iframe]
Video: [video src="https://file-examples.com/storage/fee96acbae6a5a8fda1faee/2017/04/file_example_MP4_480_1_5MG.mp4" controls][/video]

--- Lists ---
[ul][li]bullet one[/li][li]bullet two[/li][/ul]
[ol][li]number one[/li][li]number two[/li][/ol]

--- Table ---
[table border="1"][tr][th]Peak[/th][th]Elev[/th][/tr][tr][td]Rainier[/td][td]14411[/td][/tr][tr][td]Baker[/td][td]10781[/td][/tr][/table]

--- Structure / misc ---
Rule below: [hr]
Preformatted: [pre]two   spaces
new line[/pre]
Div: [div]div content[/div]
Span color: [span style="color:red"]red[/span]
Font color: [font color="green"]green[/font]

--- Warned-against (test anyway) ---
Paragraph: [p]paragraph[/p]
Break here[br]after break

=== END TEST ===
```


## Instagram posts

Paste an HTTPS Instagram `/p/…/` or `/reel/…/` link on its own line in Rich text
or Markdown. Pasting Instagram's copied embed code into an empty paragraph/line
also works: BPB extracts one validated permalink and discards the supplied HTML
and scripts. Links inside prose and code stay ordinary text/links. Tracking
parameters are removed; share/redirect URLs are not followed automatically.
Saved standalone post links labelled `instagram.com` or `www.instagram.com`
are recognized too. Links inside prose, custom captions and the separate
external-report URL field remain ordinary links.

The Rich image popover keeps direct-image hosting guidance short. Its circled
info button beside **Instagram posts** explains that post/Reel links belong on
their own line in the report, rather than in the image URL field. Embedded posts
and captions require Better Peakbagger; readers without it see the saved link.
The tooltip opens on hover, keyboard focus or a tap, closes with Escape, and
does not move the insertion controls or writing surface.

### Recognition rules

BPB checks both **the destination URL** and **how it appears in the report**.
An Instagram hostname somewhere in a link is not enough.

1. **The destination is a supported post permalink.** It must use HTTPS and
   exactly `instagram.com` or `www.instagram.com`, with `/p/<shortcode>` or
   `/reel/<shortcode>`. The shortcode is 1–64 ASCII letters, digits, underscores
   or hyphens. A trailing slash is optional. Hostnames are case-insensitive;
   `p`/`reel` must be lowercase, and the shortcode's case is preserved. Other subdomains,
   deceptive suffix hosts, credentials, nondefault ports, encoded/extra path
   segments and paths rewritten by URL normalization are rejected. Explicit
   port 443 is accepted. URLs are limited to 2,048 characters.
2. **It stands alone in ordinary report prose.** A plain URL or one plain-text
   hyperlink must occupy its own line/paragraph, apart from whitespace. Native
   Peakbagger `<br>` line separators count. Text before or after the link on
   that same line keeps it inline. Use a top-level paragraph for predictable
   results; automatic import/preview recognition does not search inside lists,
   block quotes, table cells, headings or code blocks.
3. **A hyperlink's visible label identifies that destination.** The plain-text
   label must be the same post URL, `instagram.com`, or `www.instagram.com`.
   Hostname labels are case-insensitive. URL labels may differ in tracking
   parameters as long as they resolve to the same canonical post identity.
   Custom labels such as “Summit photos” or “Instagram post” stay ordinary
   links, even when they stand alone. **Use link** deliberately uses that
   ordinary-link fallback. A hostname label pointing to a different website
   never qualifies.
4. **The link is in the report body.** The separate **URL Link to External Trip
   Report** field stays an ordinary link, including when it points to Instagram.
   Place a standalone link in the report body to get a post placeholder.

Accepted destinations are normalized to
`https://www.instagram.com/p/<shortcode>/` or
`https://www.instagram.com/reel/<shortcode>/`; query parameters and fragments
are discarded. BPB does not follow `/share/…` links or other redirects to find
a post, and does not turn profile, Stories, `/tv/…`, or arbitrary embed URLs
into players.

| Report content / context | Result |
| --- | --- |
| `https://www.instagram.com/p/ABC123/` on its own line | Post placeholder |
| `https://instagram.com/reel/ABC123/?igsh=tracking` on its own line | Reel placeholder; tracking removed |
| `[a href="https://www.instagram.com/p/ABC123/"]www.instagram.com[/a]` on its own line | Post placeholder; recognizes Peakbagger's shortened label |
| `See [a href="https://www.instagram.com/p/ABC123/"]www.instagram.com[/a]` | Ordinary inline link |
| `[a href="https://www.instagram.com/p/ABC123/"]Summit photos[/a]` on its own line | Ordinary link with a custom label |
| An existing post URL imported from code, a nested list/table, or the external-report field | Ordinary text/link; no automatic post block |
| A profile, Stories or `/share/…` URL | Ordinary text/link; unsupported destination |

For copied embed code, the importer requires one `blockquote` with class
`instagram-media`, one valid `data-instgrm-permalink`, and no conflicting post
identity. Malformed/ambiguous snippets or other prose outside that block are not
imported as a post. Input is bounded to 65,536 characters. Supplied scripts and
markup are discarded, never executed. Paste into an empty paragraph/line (or
select the entire existing paragraph/line to replace it).

These checks recognize a post; they do not prove it is public or embeddable.
They make no Instagram request. Recognition creates the placeholder; provider
loading still requires **Load post** or this device's automatic-load
consent. No link/image toolbar tool or Instagram API key is required.

The shared URL/label/standalone-line rules live in
[instagram-url.ts](../src/reports/instagram-url.ts), with regression examples in
[instagram-url.test.mts](../test/reports/instagram-url.test.mts) and the native
reader case in [report-security.test.mts](../test/reports/report-security.test.mts).

### Loading and privacy

Rich text, Markdown preview and saved-ascent readers show a compact inline row
with **Load post** and an **Instagram ↗** link. No Instagram metadata,
thumbnail or player is requested until loading is authorized. In Rich text,
**Use link** converts the block to a labelled ordinary link. The saved source
is always an ordinary canonical bracket link, useful to readers without BPB;
placeholder controls and scripts are never submitted to Peakbagger.

**Load Instagram posts automatically** in Settings → Capture & reports →
Trip report viewing defaults off and stays on this device. Turning it on loads
visible posts; turning it off unloads players. Manual loading grants only that
post for this visit. **Cancel**, **Hide post** and **Retry** keep the same action
in place. Pending/error states
remain compact; success expands once into the provider's captioned player. The
author's caption appears inside that isolated player after loading, not in the
blocked placeholder. BPB does not fetch, extract or save caption text separately.
When available, the provider's numeric content-height measurement determines
the initial player height, bounded to 320–1,600 pixels. Later resize messages
are ignored to prevent the report from bouncing; unusually long content or a
missing measurement uses the player's own scrolling area. Views
narrower than 320 pixels retain the external-link fallback. Changing editor
modes, hiding an ignored report, or leaving the page unloads its player.

Instagram controls availability and may require login or reject private,
deleted or non-embeddable posts. The external link remains available. Links
inside the player, such as the author's profile or **View more on Instagram**,
open in a new tab, where Instagram works normally. The player itself does not
gain forms, top-level navigation, Peakbagger access or extension APIs, and its
new tabs cannot navigate the report's tab.

### Dark mode

In **Settings → Capture & reports → Trip report viewing**, turn on
**Match Instagram posts to BPB’s theme** and accept the browser's optional Instagram permission.
Reload an already-open post afterward. This is separate from loading consent:
posts still wait for **Load post** unless automatic loading is enabled.

The helper follows BPB's light/dark theme, including changes while a post is
open. Headers, captions, links and icon controls are themed; photos and video
retain their colors. It does not change carousel navigation.

The browser's permission covers `www.instagram.com`; BPB activates its packaged
helper only in captioned embeds inside its own wrapper. It does not extract
caption text, media URLs or cookies. Turning the option off removes access and
restores native display. Without this permission, Instagram's original theme
remains available. The loading-width fix works with no Instagram permission:
BPB keeps the player's viewport width unchanged when loading completes, avoiding
the resize race that could leave Next available after the final video.

Run `npm run verify -- instagram` for the real packaged Chrome/Firefox fixture
matrix, including a same-origin lazy video loader, blocked parent/top access,
forms and navigation, and provider links that open an unsandboxed new tab
without navigating the report. `npm run verify -- instagram --live` checks public
post/Reel rendering, native captions, muted Reel playback and all ten slides of
the mixed carousel from the reported Mount Jefferson ascent, including its
final video's decoded frames and advancing playback. Avatar images cannot
satisfy the media-rendering assertion. The optional `BPB_INSTAGRAM_LIVE_POST`
environment variable adds one validated public permalink to that live check.
Add `--display` to exercise the optional display helper: live checks cover the
last valid slide, backward/forward navigation and
live dark/light transitions without reloading or filtering media. The fixture
checks identical pending/loaded viewport widths, focus and theme restoration.
Native terminal navigation is checked both with and without optional access. It pregrants access only in a disposable test manifest;
it does not prove the native permission prompt or change an installed profile.
The fixture substitutes provider content and normal
native form data; no live ascent is submitted and the OS clipboard is untouched.

## Saved-report protection

BPB adds an always-on response Content Security Policy to saved-ascent
documents. It blocks page scripts (including event handlers),
objects and base tags before parsing. The reader then rebuilds recognized report
cells through the existing allowlisted AST, removing active DOM, unknown frames,
forms and clobbering attributes. Native Quick Search has a packaged replacement;
native MasterMap frames and canonical YouTube players remain separate contexts.

Chrome uses packaged static declarative network rules. Firefox uses a synchronous
blocking response-header listener because its DNR implementation cannot exclude
Cloudflare challenge headers. Challenge responses bearing `cf-mitigated: challenge`
retain their site policy so the user can complete the normal site check. An
existing website CSP is preserved; BPB adds a separate restrictive policy.

The readable source for the packaged rules is
[`generate-report-protection.mts`](../scripts/generate-report-protection.mts).
Run it with `--write` after a policy change; tests reject stale generated JSON.
Firefox evaluates the same packaged expressions and priorities. Chrome limits
each compiled regular expression to 2 KiB, so small filename partitions and
folder exclusions compose the route instead of one oversized expression.
Document-only `allow` rules use priority 2, inverse map-folder denials use 3,
and ambiguity denials use 4; future main-document rules must respect this
priority contract. These are never `allowAllRequests` exceptions.

Single percent-encoded ASCII unreserved characters in ordinary profile/editor
paths no longer trigger report-only protection. Report aliases stay protected;
supported native MasterMap filename aliases retain their existing frame
exception. Nested escapes, encoded reserved/control/non-ASCII bytes, malformed
escapes, and residual dot/trailing-dot ambiguities remain conservatively
restricted on the path, including literal or encoded trailing dots on any
segment. Percent values in the query do not trigger that guard.
This does not assert how an unknown server recursively decodes or rewrites URLs.

When original report source contains executable script elements, supported event
attributes or navigable JavaScript URLs, a compact **scripts blocked** disclosure
appears beneath the report heading. It starts collapsed. **View code** shows the
source captured before sanitization as inert text, with a warning against running
or pasting it into the console. Blocked does not mean malicious: harmless Plain
mode scripts are disabled too. BPB Rich/Markdown output, escaped code examples,
data scripts and extension event listeners do not create a notice.

External scripts show their source tag only; BPB does not download their code.
The collector inspects at most 3,000 elements, 64 attributes per element and 64
sources, retaining at most 8,192 characters per source and 65,536 in total. Labels
are bounded separately. Detached `srcdoc` inspection shares those budgets, with
32,768 input characters and three levels of nesting. Partial inspection and
truncated source are labelled explicitly; no-source partial inspection says
**Script inspection limited**, without claiming the report is safe. Source stays
in page memory and is neither stored nor transmitted.

Inspection makes no requests, but it does not stop the browser's own loading.
The cell is rebuilt at DOM readiness, so the parser may already have started a
report's images, including images inside a `srcdoc` frame that the rebuild then
removes. The response policy still blocks scripts in that frame.

Pages with this notice reserve the native scrollbar gutter, so opening or
closing its source panel cannot shrink percentage-width report columns when
the page starts or stops scrolling. Route fixtures force classic Firefox
scrollbars in their disposable profile and compare trigger geometry and
available page width across disclosure states. Source changes also preserve
the heading, following content, focus and scroll position.

The native Chrome/Firefox fixtures pin script-type and namespace semantics,
including Gecko's whitespace-wrapped module compatibility difference. Its
extension-origin API selects this narrow quirk; report markers cannot grant
trust. A future browser change that aligns those semantics will require updating
the compatibility behavior and native-count fixture together.

Native Instagram frames and scripts in saved ascents are blocked before network
contact. Loading a post requires the extension-owned per-post flow. Images,
video and stylesheets hotlinked from Instagram can load like those from any other
host: blocking them needs either access to Instagram's hosts or Chrome's
unscoped `declarativeNetRequest` permission, which warns "Block content on any
page". This protection applies to BPB readers; Plain
markup submitted to Peakbagger is still the author's responsibility for readers
without BPB. This is not a guarantee against an already-compromised site or a
pre-existing service worker synthesizing documents outside the network stack.

Run `node scripts/verify-report-security.mts chrome` and the `firefox` variant
after building. `chrome --baseline` deliberately removes the response rules from
a disposable copy and must fail on observed script execution. The fixture never
submits report content or reads live cookies.
`npm run verify -- report-security` also runs the route/priority fixtures in
both browsers, including the native and encoded MasterMap inside a protected
parent. Chrome checks every packaged expression against its real compiler.


### Instagram frame capabilities

The extension-owned `reports/instagram.html` wrapper is public only to Peakbagger.
It cannot choose or fetch an arbitrary URL. An isolated report surface obtains a
one-use, 60-second capability for one canonical post after a trusted activation
(or current automatic-loading consent). The worker binds it to the tab, source
document and a private nonce for that load. Cancellation revokes the nonce. The wrapper must claim it from a child
frame, and the worker rechecks the live source document before returning the URL.
Navigation, expiry and tab closure invalidate pending capabilities. The provider
runs inside a separate sandbox retaining only Instagram's own origin, without
extension APIs or Peakbagger-origin access. This permits Instagram's lazy video
loader; an opaque origin makes that request fail CORS and leaves carousel videos
blank. Scripts and same-origin access apply only inside the cross-origin provider
frame; forms and top navigation remain blocked. Popups are allowed and escape
the sandbox so provider links open as ordinary Instagram tabs; they gain no
access to the wrapper, Peakbagger or extension APIs. The wrapper's CSP pins
frame navigation to Instagram, and size messages require its exact origin and
actual child window. No remote script is loaded into the wrapper itself.
