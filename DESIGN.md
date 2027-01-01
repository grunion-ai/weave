---
name: Weave
description: Product-wide text, corner, spacing, button, responsive layout and elevation rules for weave, with the public status page's own palette, type and layout.
colors:
  brand-blue: "#2563eb"
  canvas-light: "#eceff3"
  canvas-dark: "#0f1115"
  panel-light: "#ffffff"
  panel-dark: "#181b21"
  divider-light: "#d9dee6"
  divider-dark: "#2a2f38"
  text-light: "#18212f"
  text-dark: "#e6e8ec"
  secondary-light: "#586273"
  secondary-dark: "#a1a9b7"
  operational-light: "#21734b"
  operational-dark: "#78cda0"
  degraded-light: "#895b0c"
  degraded-dark: "#e9bb65"
  outage-light: "#b52c38"
  outage-dark: "#f28c95"
  unknown-light: "#76808e"
  unknown-dark: "#7d8797"
typography:
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "15px"
    lineHeight: 1.6
  headline:
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-.025em"
rounded:
  button: "6px"
  panel: "8px"
  day: "2px"
---

# Design System: Weave

## Overview

This is the design record for every weave surface. `brand/README.md` holds the identity: the rope mark, the wordmark, the palette and the Surfaces table every app colour comes from. `PRODUCT.md` records what the product is for.

Six sections hold rules that every surface in the app follows, and a test holds the app to each one: Text, Corners, Spacing, Buttons, Responsive layout and Elevation & Depth. The tokens for text, corners, spacing, buttons and elevation sit in one block at the top of `public/style.css`.

The front matter tokens and the Colors, Typography, Layout, Shapes and Components sections describe the public status page in `public/status.html`, `public/status.css` and `public/status.js`. The status page loads only `status.css`, so it keeps its own palette, type sizes and corners.

The status page follows Kyle's Anthropic reference through a calm, narrow reading layout: current availability first, recorded uptime next, then incident updates. The lowercase weave name and horizontal rope mark retain the existing identity. Native HTML, CSS, and JavaScript keep the page independent of a component framework or build step.

## Colors

Cool slate canvas surrounds white or charcoal panels. `prefers-color-scheme` selects the light or dark palette. The rope pairs brand blue with ink `#0c1b33` in light mode and sky `#60a5fa` in dark mode. Links use brand blue in light mode and `#8ab4ff` in dark mode.

Operational, degraded, outage, and unknown states use green, amber, red, and gray respectively. Every state also has a text label. Unknown day bars have reduced opacity. The overall summary uses a quiet state tint; its exact theme values remain in `public/status.css`.

## Typography

The status surface uses the native system stack throughout. Its wordmark is live text at 27px, weight 650, with `-.02em` tracking beside the inline rope SVG. The canonical brand lockup remains Outfit 600 in `brand/README.md`; this page does not load a web font.

The page heading is 30px, section headings 17px, and incident titles 16px. Secondary timestamps and monitoring details run from 11px to 13px. Incident update prose is 14px with a 68ch maximum width. Day details use tabular numerals.

## Text

Every text in weave, on every surface and at every view density, has one role. The role decides how a line wraps and what happens when it runs out of room. `public/style.css` holds each rule and `test/line-endings-gate-browser.test.mjs` holds the app to it (Issue #1306).

| Role | Wrap | Overflow |
| --- | --- | --- |
| Page and section titles | `text-wrap: balance` | Wrap, never cut |
| Prose and descriptions | `text-wrap: pretty` | Clamp on whole lines: five on a workspace or space page, three under a table title or a field label |
| Table cells | The line count the density sets through `--wv-lines`: 1 at Compact and Comfortable, 3 at Spacious | An ellipsis on the last whole line, the full value on hover |
| Chips and states | 1 row in a dense row (2 at Spacious, the rest counted in +N), wrapped on tiles and record pages | A state name stays readable in full somewhere on screen |
| Long unbroken values | `overflow-wrap: anywhere` | Never push the layout wider |

Text in a document stops at `--wv-measure`, 68ch in the font of each block: paragraphs, headings, lists and quotes, on the full record page and in the docked panel, in every document editor, read-only or not (Feature #433). A heading's rule line ends with its heading. Tables, pictures, code blocks, diagrams and embedded files keep the full width, and so does a paragraph that holds a picture. A list or a quote keeps the reading width with a picture inside it, and the picture stays within that width. One that holds a table takes the full width for the table, and its own text still stops at the reading width. A column narrower than 68ch, a phone's among them, is filled. `test/doc-reading-width-browser.test.mjs` holds the app to it.

A clamp always ends on a whole line: `.clamped` counts lines with `-webkit-line-clamp`, so a paragraph gap inside the fold can never slice the last one, and `max-height` never clamps text. An ellipsis or a clamp that ends on a whole line is a deliberate cut, not cut-off text (Feature #353). The same text keeps its role between densities; only its line count changes.

## Corners

Every corner in the app takes its radius from the element's size class, never from taste on the day (Feature #385). The five steps live in one block at the top of `public/style.css`, and `test/radius-scale.test.mjs` holds the app to them.

| Token | Radius | Used on |
| --- | --- | --- |
| `--wv-radius-chip` | 4 px | Inline elements 24 px tall or less: chips, tags, kbd, checkboxes, text badges, small text buttons |
| `--wv-radius-control` | 6 px | Controls 24 to 40 px tall: buttons, icon buttons, inputs, selects, nav rows, segmented controls |
| `--wv-radius-surface` | 8 px | Floating surfaces and in-page cards: menus, popovers, pickers, toasts, tooltips, board tiles, code blocks, the 36 px workspace tiles in the rail |
| `--wv-radius-panel` | 12 px | The main, dock, side, View and Share panels, dialogs, the command menu, bottom sheets and icon tiles over 40 px, such as the 46 px weave mark |
| `--wv-radius-pill` | 999 px | Toggles, number pills and wide pill buttons |

Corners are squircles (Feature #392). `--wv-corner` is `squircle`, and one rule gives it to every element and pseudo-element as `corner-shape`. A squircle reads tighter than a circular corner of the same radius, so where the browser supports `corner-shape` one `@supports` block restates the four sized steps at one and a half times the table: 6, 9, 12 and 18 px. A browser without `corner-shape` keeps the table and circular corners. A pill or a circle writes `corner-shape: round` beside its radius, and `test/corner-shape.test.mjs` fails one that does not.

Round things (avatars, dots, the 44 px phone buttons) take `50%`. Four rules sit on top of the table:

1. Nested corners are concentric, and the stylesheet computes them (Feature #392). A rounded container whose edge padding is smaller than its radius is a nest: it names that padding in `--wv-nest-pad`, pads with it, and sets `--wv-radius-inner` to `max(var(--wv-radius-chip), calc(var(--wv-radius-<its step>) - var(--wv-nest-pad)))`. Its rows take `border-radius: var(--wv-radius-inner)`. The nests are the chip menu, the editor's bubble and slash menus, the relation picker box and a View panel level. A container padded by its radius or more is no nest, and its children keep the step for their size.
2. An edge flush against another surface (table cells, full-bleed rows, a panel's attached header, the bottom of a sheet) is 0 on that edge.
3. One element has one radius on all its corners, unless rule 2 squares an edge.
4. A radius token from elsewhere is an alias of a step: `--tblr-border-radius` is the control step, `-sm` the chip step, `-lg` the panel step and `-pill` the pill step, so Tabler's own buttons and inputs follow the table.

The gate refuses a raw `border-radius` value that is not a step, `--wv-radius-inner`, `0`, `inherit` or `50%`. A stylesheet that also ships outside the app, as `public/chip.css` does in applets and exports, writes `var(--wv-radius-chip, 4px)`, with the step's own value as the fallback. `test/radius-baseline.json` counts the raw values left per stylesheet: zero in `style.css` and `chip.css`, and five in the status page's `status.css`, which loads neither and keeps the corners under Shapes below. A count may only fall.

## Spacing

Every padding, margin, gap and inset in the app sits on one scale: 0, 2, 4, 8, 12, 16, 20, 24, 32, 40 and 48 px, written `--wv-space-2` to `--wv-space-48` in the token block at the top of `public/style.css` (Feature #386). `test/space-scale.test.mjs` holds the app to five rules:

1. A spacing value is a step of the scale. The 2 px half step is for the inside of controls 24 px tall or less, and for focus-ring and hairline offsets.
2. Odd values (1, 3, 5, 7, 9 px and so on) are refused outright. A 1 px offset that keeps a border, a chip or a line box on its line writes `--wv-nudge`, and an inset measured from the inside of a 1 px border writes `calc(var(--wv-space-8) - var(--wv-nudge))`.
3. Siblings in one row share their horizontal inset. Every grid cell, text, document, link and chip alike, starts its text 12 px in, where its column header's label starts (`--wv-cell-text-x`). On a record, section names, field names, document text, Files, linked numbers and the **+ New** links all start under the title's first letter, `--wv-text-x` in from the pane's own padding, and a drag grip hangs in the space to their left (Feature #411).
4. Spacing never changes a row height: the density tokens `--wv-row-h` and `--wv-cell-h` own those, and the Text rules above own line counts.
5. `style.css` and `chip.css` hold no spacing value off the 4 px grid: nothing like 6, 10 or 14 px, only the 2 px half step and multiples of 4. A `calc()` of plain pixels is judged by its result, so a centreline built from a 22 px line and a 46 px chip passes when it comes out on the grid.

`test/space-baseline.json` counts per stylesheet the odd values (0 in `style.css` and `chip.css`) and the raw pixel values still off the scale. In `style.css` those are 4 px multiples the scale skips, such as 28 and 44 px, and the two terms of the rail centreline; `chip.css` has none. Em and rem spacing values are counted the same way: none under `.wv-tiptap`, so a document's blocks sit on the scale whatever their font size, and six elsewhere in `style.css`. The counts only fall. `chip.css` writes `var(--wv-nudge, 1px)`, since applets and exports read it without `style.css`; the status page's `status.css` keeps its own spacing under Layout below.

## Buttons

Every button takes its size from one table, so two buttons of the same kind cannot drift apart (Feature #387). `public/button-sizes.js` exports the rows for tests, and the token block at the top of `public/style.css` carries the same rows as `--wv-btn-<step>-*`; `test/button-sizes.test.mjs` keeps the two in agreement.

| Step | Height | Padding | Icon | Gap | Font | Radius | Used on |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `xs` | 20 px | 8 px | 16 px | 4 px | 12 px | control | Small actions inside a header cell or a chip row: `.btn.tiny`, the column menu, New field |
| `sm` | 24 px | 8 px | 16 px | 4 px | 12 px | control | Inline actions beside content: the date picker, a toast's close, a section's menu and eye |
| `md` | 28 px | 8 px | 16 px | 4 px | 12 px | control | Every `.btn-sm`, and every icon button in a view header's two rows, the sidebar toggle and the bug button |
| `lg` | 32 px | 12 px | 16 px | 8 px | 14 px | control | A plain Tabler `.btn`: dialog and form actions |
| `touch` | 44 px | 16 px | 20 px | 8 px | 16 px | pill | Phone header and toolbar buttons |
| `xl` | 52 px | 16 px | 24 px | 8 px | 16 px | pill | The phone search bar, the phone New button and the next-state button on a phone |

A step is a class: `.wv-btn-xs` to `.wv-btn-xl`, with `.btn` as `lg` and `.btn-sm` as `md`. Tabler's own button variables read the step, so a `.btn` gets its height from `--wv-btn-h`, not from its padding. `.wv-btn-square` makes an icon-only button a square at its step's height. A phone rule that grows a button to 44 px switches its step variables to the touch row; it never writes a pixel size of its own.

The next-state button (Feature #413) is a setting of the state field, off until someone turns it on. On a desktop it is an `md` button, 8 px after the state chip, at the left of the record header's second row; two state fields give two pairs, and a done or canceled record keeps its chip alone. Where the panel is too narrow the row wraps, and a label still too long for its line ends in an ellipsis. `NEXT_STATE_BUTTON` in `public/field-dialog-core.js` holds the default.

The update button in the account row (Feature #408) is decklet's, served from `public/vendor/update/`. Its styles read `--update-*` properties, and `.update-slot` in `public/style.css` fills them from the `md` step on desktop, the `sm` step in a narrow sidebar and the `touch` step in phone format. A fill and an icon carry its state, every state has a word, and no state draws an accent edge. It sits between the account's name and the menu, and nothing else in the row moves. In a sidebar narrower than its default 264 px it stands in the role's place under the name, so the name still reads in full (Feature #414). While the navigation is closed, the button that opens it carries an 8 px dot instead.

`test/button-sizes-browser.test.mjs` walks the workspace home, a table, the View panel, a docked record and a record page at 1440 and 390 px wide and fails on a visible button whose height and horizontal padding match no row. `test/button-held.json` holds today's exceptions under Issue #1880. `test/button-baseline.json` counts the raw padding, height, min-height and width declarations still written on button selectors (32, from 75), and the count may only fall.

## Responsive layout

The app has two formats: phone up to 719 px wide and desktop from 720 px (Feature #379). `test/shell-breakpoints.test.mjs` holds that switch and names each exception, and `test/responsive-doc.test.mjs` fails when a table in this section and the source disagree (Issue #1713). The start page and the status page load neither `style.css` nor `app.js` and keep breakpoints of their own.

### Breakpoints

Give a new rule the 719 or 720 px switch. The other window widths each serve the one surface named here. A width the breakpoint test refuses needs an entry in its `EXCEPTIONS`, with the reason.

| Width query | Measured on | What changes |
| --- | --- | --- |
| `max-width: 719px` | Window | Phone format: tables read as lists, menus and pickers open as bottom sheets, the sidebar is a drawer. `dockCoversScreen` in `public/app.js` |
| `min-width: 720px` | Window | Desktop format |
| `max-width: 1199px` | Window | The sidebar starts hidden. `tightShell` in `public/app.js` |
| `max-width: 1440px` | Window | From 1200 px up to here the sidebar tucks away while a record is docked, and comes back when the record closes. `dockTucksNav` in `public/app.js` |
| `max-width: 999.98px` | Window | Toasts span the top of the window. A named exception to the switch until Issue #2041 settles where they sit from 720 px |
| `max-width: 700px` | Window | A toolbar's search box fills the free width, and its control labels stop at 110 px |
| `max-width: 480px` | Window | The onboarding dialog tightens its padding and wraps its buttons |
| `max-width: 359px` | `entity-body` | A record's field names stack above their values, in desktop format |
| `min-width: 820px` | `entity-body` | A record's fields take two columns |
| `min-width: 1220px` | `entity-body` | A record's fields take three columns |
| `max-width: 820px` | `entity-split` | A record's side column drops below its fields |
| `max-width: 239px` | `nav-pinned` | In a sidebar narrower than its default 264 px, the update button stands in the role's place under the account name |

`entity-body`, `entity-split` and `nav-pinned` are container queries, so a docked record follows its panel's width and the account row the sidebar's, not the window's. Input type is a separate question from width: `hover: hover` guards what only a pointer can reveal, and `pointer: coarse` sizes touch targets on a screen of any width.

### Row density

The grid carries its density as `data-density`, written by `public/app.js`, and `style.css` sets the tokens from it.

| Density | Row, `--wv-row-h` | Cell, `--wv-cell-h` | Text lines, `--wv-lines` | Row in the phone list |
| --- | --- | --- | --- | --- |
| Compact | 32 px | 24 px | 1 | 68 px |
| Comfortable | 44 px | 28 px | 1 | 88 px |
| Spacious | 72 px | 56 px | 3 | 118 px |

### Phone list

In phone format a table page draws each row as a name line with a line of chips under it. The markup is the desktop grid's own cells. `public/phone-row.js` decides which fields show from the view's phone row setting, `public/app.js` writes the marks below, and `style.css` only reads them. A view with no saved setting has no lead field: its first state field opens the chip line, so every name starts at the same left edge (Feature #413).

A record's linked table follows the same row in phone format (Feature #428): `relatedGrid` adds the name, the state and select chips and the first text field with a value to each row's number cell, drawn by `phoneLeadEl` from `phoneRowCore.defaults` over the fields the eye button shows. A tap opens the record, the chips are not editable there, and the unlink x keeps its own 44 px column at the right end of the row.

| Mark | On | Meaning |
| --- | --- | --- |
| `.list-name` | A span in the ID cell | The record's name; hidden on desktop |
| `.phone-lead` | A span in the ID cell | The lead field's chip, beside the name, in a view that saved a lead |
| `data-phone-chip` | A field cell | The cell shows as a chip; the value is its place in the line, from 1 |
| `.phone-only` | A field cell | A chip whose field is not a visible column, so desktop hides it |
| `.phone-chips` | A span in a linked table's ID cell | The row's state and select chips, on up to two lines |
| `.phone-text` | A span in a linked table's ID cell | The first text field with a value, on one line |
| `data-phone-labels` | The grid | Each chip carries its field's name |
| `data-phone-wrap` | The grid | Chips wrap onto a second line, and the name keeps to one line except at Spacious |
| `.list-hide` | A chip cell | The chip did not fit the row |
| `data-more` | A chip cell | The `+N` count of what did not fit, drawn after the last chip shown |
| `.phone-count-only` | A chip cell | No chip fitted, so the cell shows its count alone |

`fitPhoneChipLines` measures the row and owns the last three marks: it clears them, then writes them again, on every fit.

## Layout

The centered shell has an 816px maximum width, including 28px horizontal padding. Sections follow one vertical reading path. The overall summary precedes the services panel; active incidents sit above resolved incident history. Dividers separate service rows and incident entries.

At 520px and below, shell padding becomes 20px, the page heading becomes 27px, and incident headings and footer content stack. Each service keeps all 90 day bars visible. Mobile bars are narrow; focus and selected-day text provide the detailed reading path.

## Elevation & Depth

A surface that lifts off the canvas takes one of three steps, written `--wv-shadow-1` to `--wv-shadow-3` in the token block at the top of `public/style.css` (Issue #1864). Each step is one ink, `rgba(var(--wv-shade-rgb), a)`, so a theme changes the ink in one place and never the geometry.

| Step | Shadow | Carries |
| --- | --- | --- |
| `--wv-shadow-1` | `0 1px 3px`, alpha .08 light and .35 dark | A resting surface against the canvas: panels, the sticky header, the skip link. `--wv-panel-shadow` is this step |
| `--wv-shadow-2` | `0 8px 24px`, alpha .18 | A surface floating over the page: popovers, menus, the slash menu, the selection bubble. `--wv-pop-shadow` is this step |
| `--wv-shadow-3` | `0 14px 30px` over `0 4px 10px`, alpha .16 and .12 light, .5 and .4 dark | A surface the pointer carries: a dragged row, column or chip. `--wv-lift-shadow` is this step |

A box-shadow that draws a ring or a rule rather than depth, a focus ring, a selected chip's outline, a table cell's bottom hairline, is not elevation: it has no blur, or it is `inset`, and it keeps its own value. `test/shadow-scale.test.mjs` counts the hand-set drop shadows left per stylesheet in `test/shadow-baseline.json`, fifteen in `style.css` today, and the count may only fall; each one that comes down takes the nearest step.

Stacking reads as one ladder. Every `z-index` in the app names a layer, `--wv-z-behind` through `--wv-z-toast`, declared in order on one line of the same token block, so the stack is read in one place instead of inferred from 36 hand-set numbers. The ladder runs in three bands: the content band (`behind`, `cell`, `raised`, `row-head`, `head`, `head-pin`, `pane-head`, `spill`, `tool`, `hint`) orders a grid's cells, its sticky heads and the popovers that spill out of a cell; the chrome band (`bubble`, `hot-strip`, `rail`, `pane`, `dock`, `fab`, `nav-scrim`, `peek`, `peek-rail`, `peek-phone`, `fullscreen`, `sheet`) orders the shell around the page, including the route loader, which shares the `peek` layer; and the overlay band (`skip`, `puck`, `tray`, `modal`, `share-pane`, `cmdk`, `tray-over-cmdk`, `readout`, `lift`, `tools`, `bug-fab`, `bar-dock`, `pop`, `toast`) orders everything that covers the app, with the slash menu's popover above the record header and the toast above all of it. A new element takes a layer that exists. `test/z-layer-scale.test.mjs` refuses a raw `z-index` and refuses a new stacking token of its own, and `test/z-baseline.json` holds the ladder's depth, which may only fall as later work merges two layers into one.

The status page uses flat tonal surfaces and one-pixel borders. It has no shadows or decorative motion. The tinted overall summary and white or charcoal service panel establish hierarchy against the slate canvas.

## Shapes

Summary and service containers have 8px corners. Standard buttons use 6px corners and a 40px minimum height. Day bars use 2px corners, reduced to 1px on mobile. Status dots and incident timeline markers are circular.

## Components

| Component | Implemented behavior |
| --- | --- |
| Header | Rope mark, lowercase weave name, and return link |
| Overall summary | Text status, state dot, last-check time, polite live announcement |
| Service row | Service name, current state, recorded-check uptime, last response time, 90 UTC day bars |
| Day history | Native buttons with descriptive labels; pointer, click, and focus reveal details; Left/Right and Home/End move through days using one tab stop per service |
| Monitoring explanation | Native details disclosure explaining recorded checks and unknown periods |
| Incidents | Separate active and resolved sections; newest update first; UTC timestamps; ten resolved incidents initially, with earlier entries on demand |
| Refresh and failure | Manual refresh, one-minute refresh while visible, retry button, explicit unavailable or delayed status |
| Footer | Independent status page link and refresh/time-zone note |

Focus outlines remain visible on links, buttons, and disclosure summaries. A refresh preserves the focused day when that day remains available. Unmeasured periods stay unknown; stale current checks and failed fetches do not imply operational health. The independent status link remains available in the footer when the application-hosted page can load.

## Do's and Don'ts

- Do preserve the incumbent rope geometry, strand pairs, and cool slate surfaces.
- Do pair status colors with labels and retain keyboard access to daily history.
- Do distinguish recorded-check uptime from unmonitored time.
- Do give new text one of the roles under Text. Set a line count through `--wv-lines` or `.clamped`, never a fixed height.
- Don't fabricate historical measurements or turn missing data into healthy periods.
- Don't introduce runtime dependencies, a build step, or visitor incident submission through this surface.
