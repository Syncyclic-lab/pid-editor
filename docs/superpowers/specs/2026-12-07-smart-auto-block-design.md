# Smart auto-block — design

## Intent
Client drawings arrive as loose geometry: PDFs always, and badly made DWG/DXF files often. Thousands of
separate lines make them slow to work with. Every vector upload should come in with its typical objects
already turned into real blocks — equipment, valves, instruments, revision clouds and the sheet frame
(border, title block, revision block) — that select, move and copy as one object and can be edited as
blocks (attributes, block editor).

## Decisions (from the user)
- Scope: vector content of PDF, DWG and DXF uploads. Scanned sheets stay as pictures (no image recognition).
- One block per object. Identical symbols are NOT merged into a shared definition (renaming one instrument
  must never affect another).
- Detection = geometry rules (option 1) + naming by library matching (option 2).
- A **template**: the outer sheet frame (border, title block, revision update section), taken from a
  sample sheet, so every matching sheet's frame becomes a block with the same named fields.
- A **legend sheet**: the page that shows each symbol next to its description; it teaches the library
  matching the client's own symbols and names.
- PHA nodes and redlines are unaffected.

## Behaviour
- Runs automatically when a vector PDF page, a PDF drawing-set sheet, or a DWG/DXF is opened (setting,
  default on). `AUTOBLOCK` runs it on the current drawing (or a selection) as one undo step.
- Objects found:
  - **Frame**: border + title block + revision table → one block `TITLE BLOCK` with attributes for the
    drawing number, title lines, revision, date, scale and each filled revision-table cell (`REV1_DATE`…).
  - **Revision clouds**: closed chains of small arcs → one native revision-cloud polyline.
  - **Revision deltas** (triangle + number) → block with a `REV` attribute.
  - **Instruments**: bubble (circle, ~6–16 mm paper) + its contents; text inside becomes `FUNC`/`LOOP`
    (two lines) or `TAG` (one line) attributes, so existing tag tools and lists read them.
  - **Valves / other symbols**: compact connected clusters of short geometry that are not pipe runs.
  - **Equipment**: larger closed outlines with their contents.
- Naming: legend entries first, then the built-in library, by rotation/mirror-invariant shape matching.
  Matched blocks are named after the match (`GATE VALVE-14`) and carry its kind (valve / instrument /
  equipment), so equipment, instrument and valve lists work on PDFs. Unmatched: `VALVE-3`, `SYMBOL-12`…
- Blocks keep the original layers, colors and positions (base point = object center, scale 1, no rotation):
  the drawing looks identical. Each auto object records its source entity ids (`data['ab.src']`) and a
  hash, so PDF overlay export still treats untouched objects as original page content.
- **Block editor** (`BEDIT`): opens a block in place (its contents become editable, the rest is faded),
  `BCLOSE` saves (all references update) or discards. Attribute definitions appear as `{TAG=value}` text.
- **Profiles** (IndexedDB): named sets of {template, legend}, reusable across projects; the drawing set
  remembers its profile. `ABTEMPLATE` learns the template from the current sheet (review dialog, area
  re-pick); `ABLEGEND` learns legend symbols (review grid: rename / drop). `ABSETTINGS` toggles
  categories, matching and the active profile.

## Non-goals
Scans / raster recognition; merging identical symbols; editing the revision table across the whole set in
one step; exporting profiles inside packages.

## Approaches considered
1. Geometry rules — chosen (fast, no dependencies, explainable).
2. Library matching on top — chosen, extended with the legend sheet and template.
3. Image-based ML detection — rejected (model size, no training data, opaque).

## As built (2026-12-07)
- The active client profile is a global setting (ABSETTINGS), not stored per drawing set.
- Undoing one object is `EXPLODE` (back to loose geometry, attributes as text); `AUTOBLOCK` itself is one undo step.
- Equipment drawn with long lines (vessels, tanks) is found as a closed outline once the pipes hanging off it are pruned.
- A bow-tie is only ever named as a valve and a bubble as an instrument (legend symbols may override); a circle with a tangent discharge line is treated as a pump.
- Auto-block definitions carry `auto: true`; the library's Drawing Blocks list shows one per symbol type.
