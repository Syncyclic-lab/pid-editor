# P&ID Studio — Architecture & Module API

A static (GitHub Pages) TypeScript + Vite app. No backend. Everything runs in the browser.

```
src/
  core/      geometry (geom.ts), entity types (types.ts), Drawing database with undo (document.ts),
             entity transforms/grips/curves (entity-utils.ts), colors (ACI), linetypes, text metrics
  render/    flatten.ts  entity -> primitives (poly/arc/text/image/wipe) in WORLD coords
             scene.ts    prim cache + R-tree: query, hitTest, windowSelect, near
             canvas-draw.ts / renderer.ts / view.ts  canvas output, overlay (cursor, grips, preview)
  app/       app.ts (App controller), commands.ts (CommandDef / CommandContext), input.ts,
             snap.ts (osnap/ortho/polar), clipboard.ts, builtin.ts (core commands),
             drag-move.ts (pipes follow what is dragged), box-grips.ts (resize/turn handles), wheel.ts (trackpad or wheel)
  ui/        shell.ts (top bar, drawers, tools by subject), toolbelt.ts (bar at the bottom), hintbar.ts + hints.ts
             (prompts in plain words), context-bar.ts (buttons beside the selection), finder.ts (all tools + search),
             keyboard.ts, shortcuts.ts (shortcut index), menu.ts, start.ts, loupe.ts, overview.ts (map of the sheet), dialog.ts (forms, toasts, menus),
             properties.ts, layers.ts, dom.ts (h() helper), icons.ts, tool-icons.ts
  io/        project.ts (.pidx save/open/autosave), cad/ (DXF/DWG), pdf/ (PDF/SVG/PNG)
  features/  draw/, modify/
  pid/       layers.ts (standard P&ID layers), library/ (symbols + panel), smart/ (P&ID tools)
  pha/       PHA workspaces: register.ts (PhaStore: nodes, R-/C- items), styles.ts (60 node styles),
             tools.ts (node + redline commands), prep.ts (PHA Prep mode), ink.ts (red pen, eraser), tag-card.ts, panel.ts, workspace.ts, persistence.ts
  live/      live view: protocol.ts (messages, ChangeTracker), transport.ts (Trystero / local),
             host.ts (LIVESHARE), viewer.ts (#live= boot path)
  sheets/    drawing sets: store.ts (IndexedDB), manager.ts (SheetManager), navigator.ts, switch.ts (top bar),
             titleblock.ts (DN/title/rev/tag extraction), export.ts (package splicing)
```

## Coordinates & units
* World space is **Y-up** (CAD convention), unitless "drawing units". Angles in **radians**, CCW from +X.
* `doc.settings.symbolScale` = drawing units per plotted millimetre. Symbols, text heights, arrows
  and `paper` linetypes are authored in plotted mm and multiplied by `symbolScale`.
  (1 for a mm drawing at 1:1; 1/25.4 for inch drawings; importers set it from the drawing size.)

## Entities (`core/types.ts`)
`line, polyline (pts, bulges, closed, width, arrows, cloud), circle, arc (CCW a0->a1), ellipse,
text (p = alignment point, height = cap height, align/valign), mtext ('\n' lines, width wrap, attach 1-9),
insert (block, p, sx, sy, rot, attribs[] in block-local coords), hatch (loops, pattern), wipeout,
point, dimension, image (asset key into doc.assets)`.
Common: `id, layer, color? (undefined=ByLayer | 'BYBLOCK' | 'FG' | '#rrggbb'), linetype?, lineweight? (mm),
ltscale?, z (draw order), data? (engineering key/values)`.

**Entities are immutable.** Never mutate an object from `doc.entities`. Use:
```ts
doc.tx('Label', () => {            // one undo step, one change event
  const e = doc.add({ type: 'line', layer: doc.settings.currentLayer, p1, p2 });
  doc.update({ ...other, layer: 'X' });            // replace by id
  doc.modify(id, (copy) => { copy.p1 = q; });       // copy is a deep clone
  doc.remove(id);
  doc.setLayer(layer); doc.setBlock(def); doc.setSettings({ ... }); doc.setAsset(key, dataUrl);
});
```
`doc.add` assigns `id`/`z`, defaults `layer`, creates missing layers. `doc.load(json)` replaces
the drawing (not undoable). `new Drawing()` creates a standalone drawing (importers can build one
and then `app.doc.load(d.toJSON())`). Blocks: `BlockDef { name, base, entities, attdefs, pid? }`.

Useful helpers: `core/entity-utils.ts` `transformEntity(e, mat)`, `translateEntity`, `entityGrips`,
`moveGrip`, `toCurves(e)` (segments/arcs for trim/extend/intersections), `asNew(e)` (strip id/z),
`entityLabel`. `core/geom.ts` has vectors, bboxes, affine `Mat` helpers (`matTranslate`, `matRotate`,
`matScale`, `matMirror`, `matInsert`, `matMul`, `matApply`), intersections, bulge/arc helpers.

## Rendering
`render/flatten.ts` turns any entity into primitives in world coordinates — **reuse it for every
output format** (PDF/SVG/PNG export, hit-testing). `flattenRoot(doc, e)` or `app.scene.prims(e)`
(cached). Colors in prims are resolved hex or `'FG'` (foreground: black on paper). Dash arrays are in
world units. `entityVisible(doc, e)` honours layer on/frozen. Layer `plot` flag must be honoured by
exporters. `renderer.requestRender()` after non-document visual changes; document changes redraw
automatically.

## Input (`app/input.ts`)
* One state machine turns mouse, pen and touch into the same few things: a point, a pick, a dragged object, a box, a stroke,
  or moving the sheet. A drag from the first point to the second counts as both (`dragStart` in the point options).
* `app/palm.ts` hears every pointer event first and drops those of the hand that holds a pencil, on the sheet and on
  buttons. The setting `pencil` turns to `only` when a pencil is first used: fingers then move the sheet and do not draw.
  A pencil aims like a finger (the point is where it is lifted), without the magnifier.
* With no command running, dragging an object moves it (`App.dragged`): pipes that end on it follow, using `app.anchorsOf`.
  A `PickScope` may refuse (`grabs`) or do the move itself (`drag`).
* `view.insets` is how much of the canvas the bars and drawers cover; `zoomExtents` keeps clear of it.
* The hint bar rewords prompts through `plainPrompt`. Commands keep precise prompts (they go to the log): add a line to
  `ui/hints.ts` when a new one reads badly. Options become buttons (`plainOption`).
* The shortcut index (`ui/shortcuts.ts`) lists tool letters from `EDIT_TOOLS` (`ui/toolbelt.ts`) and `pha/tool-lists.ts`, and typed
  forms from the registered commands. A new key in `ui/keyboard.ts` also needs a line in `COMMON`; a unit test checks it.

## Commands
```ts
app.register({
  name: 'LINE', aliases: ['L'], label: 'Line', icon: '<path d="M4 20L20 4"/>', // inner SVG, 24x24, stroke
  description: '...', run: async (ctx) => {
    let a = await ctx.point('Specify first point');            // click or type
    for (;;) {
      const r = await ctx.getPoint({ prompt: 'Specify next point', base: a, options: ['Undo', 'Close'],
                                     preview: (p) => [/* transient entities */] });
      if (r.kind === 'enter') break;                // Enter / Space / right-click
      if (r.kind === 'keyword') { /* r.value === 'Undo' */ continue; }
      ctx.doc.tx('Line', () => ctx.doc.add({ type: 'line', layer: ctx.doc.settings.currentLayer, p1: a, p2: r.p }));
      a = r.p;
    }
  },
});
```
* `ctx.getPoint`, `ctx.point`, `ctx.getSelection({prompt, filter, single})` (uses preselection),
  `ctx.getEntity({prompt, filter, options, allowEnter})`, `ctx.getString({prompt, default, spaces})`,
  `ctx.getStroke({prompt, preview, move})` (freehand), `ctx.getKeyword(prompt, options, def)`, `ctx.getNumber({prompt, default, base, mode})`.
* Esc throws `CancelError` (the runner handles it). The whole command is one undo group.
* `ctx.print(msg)` writes to the command history; `app.message(msg, 'success'|'warn'|'error')` also toasts.
* Preview entities need an `id` (any string) and `layer`.
* Typed input: `x,y`, `@dx,dy`, `@d<angle`, plain number = direct distance along cursor direction.
* `app.editors.push((e, app) => boolean)` — double-click handlers (return true if handled).
* `app.snap.providers.push((e) => [{ p, kind: 'port' }])` — extra snap points.
* `app.contextMenuProviders.push((app) => items)` — right-click menu items.
* Events: `app.on('selection' | 'command-start' | 'command-end' | 'new-drawing' | 'ready' | ...)`,
  `doc.on('change', (changeSet) => ...)`. Custom events via `app.emit(name, data)`.

## IO registry
```ts
app.registerImporter({ id, label, exts: ['.dxf'], open?: (file, app) => Promise<void>, insert?: (file, app) => Promise<void> });
app.registerExporter({ id, label, ext: '.pdf', export: async (app) => Blob | null /* null = cancelled */ });
```
`OPEN`, `IMPORT`, `EXPORT`, `PLOT` (uses exporter id `'pdf'`), drag-and-drop all go through these.

## Drawing sets (`sheets/`)
* Opening a PDF (`OPEN`, drag-and-drop) goes to `SheetManager.openFile`. The source PDF is stored once as a Blob
  (`set-src:<id>`), the set metadata as `set:<id>`, and each edited sheet as `set-sheet:<id>:<page>` (DrawingJSON
  with `tracking.sourceRef` and no embedded PDF). The classic single-page import is importer id `'pdf-page'` / `PDFIMPORT`.
* One `Drawing` is active at a time. Switching sheets persists the current one, parks its live state
  (`doc.detachState()`, undo included, up to 4 parked) and attaches or builds the target (`attachState` / `load`).
* `io/pdf/cad-plot.ts` undoes AutoCAD plotting before entities are built: SHX strokes become texts (strings from the
  "AutoCAD SHX Text" annotations), strips of triangles become centre lines, linework drawn twice is dropped. It is
  switched by the `cadCleanup` import option, which drawings imported earlier do not have: their overlay export
  re-imports the page and matches entities by index, so an import option must never change what an old one yields.
* Plots without any text: `io/pdf/stroke-text.ts` compares strokes and small fills with the letters of the Hershey
  fonts and of a TrueType font as outlines (`stroke-fonts.ts`), and makes texts of the rows that read well. It runs in
  the import worker, on this computer. `cadCleanup` with the `readLettering` option (missing in drawings imported
  before it, which must come out as they did) also joins bubbles plotted in pieces and triangles plotted one by one.
  Only the drawing gets texts: the PDF is not changed, and an overlay export draws just the texts that were edited.
  The sheet index reads sheets without text the same way (`SheetManager.readLettering`), one after the other in a
  worker of its own, and remembers that it did (`SheetMeta.lettering`).
* Start over (`start-over.ts`, `SheetManager.startOver`, command `SHEETRESET`) deletes a set's sheets, flags and PHA
  register but keeps the source. The metadata stays, marked `fresh`, so the set is still listed; the next opening then
  builds it as for a new file (drawings embedded in an exported package are restored again).
* Vectorizing runs in `io/pdf/vectorize.worker.ts` via `setVectorJobRunner`; when the worker is unavailable it runs inline.
* `app.sheetScope` lets features (reports) iterate the edited sheets; `app.saveTransforms` lets modules adjust
  JSON on `.pidx` save (sheets embeds just the sheet's own source page).

## Images
* An image is an `image` entity; its picture is an asset `image-<hash>` (`core/images.ts`), stored once however often it is used.
  Undo needs the pictures of deleted images, so they stay in `doc.assets` and `dropUnusedImages` leaves them out when a
  sheet, a project or the editable copy in a PDF is written.
* `io/pdf/images.ts` reads the images of a PDF page: `findImages` walks the operator list (strips that touch are one image),
  and `renderImage` lets pdf.js paint the page with everything but the images filtered out, so masks and clipping come out right.
  They are placed above the colored area they lie on, otherwise below everything, on the layer `IMAGES` (`UNDERLAY`, locked, when one
  fills most of the sheet). Pages imported as an underlay (scans) stay one picture.
* `tracking.images` holds their ids, hashes and boxes, apart from `hashes`: matching vectors by index is not affected. Sheets
  edited before images were read have no such list and get their images when they are opened (`addPageImages`).
* An overlay export paints over the box of a changed or deleted image and draws again, only there, whatever else is in it. The
  picture is still inside the file underneath.
* A picture is added with `IMAGEATTACH`, by dropping a file or by pasting (`App.addImage`). DXF export leaves images out.

## PHA (`pha/`)
* `PhaStore` holds the register (`workspace`, `nodes`, `items`, `current`); `window.pha` in the page. It is saved in
  `SetMeta.pha` for a drawing set (and `pha.json` in exported packages) or `doc.info.props.pha` for a single drawing.
* Node graphics carry `data['pha.node' | 'pha.kind' | 'pha.id']` on the `PHA-NODES` layer; redline markups carry
  `data['rl.id' | 'rl.kind' | 'rl.type' | 'rl.ref' | 'rl.node']` on `REDLINE`. The panel indexes these per sheet.
* Workspaces set `body.dataset.workspace`; Prep / Update hide `.edit-belt` and show their own belt (`.pha-toolbar`).
* `prep.ts` sets the app's `PickScope` (`App.setScope`): what can be picked (node graphics in Prep, everything else in the
  other workspaces; applied in `Scene.isSelectable` and `App.pickable`), which objects are picked together, how a grip moves a
  group, and which commands are refused. A new command that only looks or exports must be added to `PREP_COMMANDS`.
* Prep tools draw one highlight per command run (one undo step); on `command-end` the active tool is started again once the
  command queue and the sheet manager are idle.
* Working checkboxes and notes (`work.ts`, layer `PHA-WORK`, `data['pha.kind']` = `check` | `memo`, `pha.done` = `1` when ticked)
  are saved with the drawing but are not part of it. `isWorkMark` keeps them out of `plottable` (whatever the layer or
  "honour layers" says), DXF, the editable copy in a PDF (`work-marks.ts`), auto-group and change tracking. Each export
  dialog can include them; that choice is never remembered. A set sheet with nothing else on it is `marksOnly` and is
  exported as the original page. A new exporter must leave them out too.
* `PickScope.first` puts such a mark ahead of the lines under it; `PickScope.click` is what a click does instead of selecting.

## Live view (`live/`)
* The host (`LIVESHARE`) joins a Trystero room (`appId 'pid-studio-live'`, room and password from the link
  `#live=<room>.<key>.<host peer id>`; viewers ignore drawing data from any other peer). It sends a `full` snapshot on join and whenever the drawing is replaced (`ChangeSet.full`,
  e.g. a sheet switch), then `ops` patches built from change sets every 150 ms (only new assets are sent),
  `pha` with the register, and `view` (visible world box) when the host's view changes.
* A `#live=` URL boots the viewer path in `main.ts`: no autosave, no drawing sets, `app.run` limited to viewing
  commands, `doc.readOnly` (local edits throw) and `PhaStore.readOnly`. Patches apply via `doc.applyRemote`,
  which is not undoable and keeps the drawing clean. Modules that edit the drawing in the background must skip
  when `doc.readOnly` is set.
* Tests: `localStorage['pid-editor.live.transport'] = 'local'` switches to a BroadcastChannel transport
  (`tests/live/e2e-live.mjs`; `LIVE_NET=1` runs it over the real peer-to-peer transport).

## Auto-block (`autoblock/`)
* `App.importTransforms` run on every PDF / DWG / DXF import (`app.transformImport(json, { source, sheet })`,
  called by `io/cad`, `io/pdf/import-ui` and `sheets/manager.buildSheet`). Auto-block registers one; pages
  that are only an image (scans) are returned unchanged.
* Pipeline: `geometry.ts` (items, curves, boxes) → `detect.ts` (frame, clouds, connected clusters with
  long lines excluded, containment merge, text assignment, classification; thresholds in paper mm via the
  drawing's `unit`) → `frame.ts` (border, title-block regions, label/value fields, revision table rows incl.
  empty ones; `FrameTemplate` pins fields by position) → `match.ts` (chamfer distance over 8 orientations,
  legend targets preferred) → `apply.ts` (one block per object, texts → attributes, clouds → cloud polylines).
* Pipes are never part of an object: outlines are followed corner to corner (`closedLoops`), short and elbowed pieces
  that continue a run are set aside (`pipeStubs`), and boxes that hold valves or several bubbles are areas
  (`areaOutlines`). Where a loose line ends on an object becomes a port of its block (`bindPorts` → `pid.ports`).
* Auto objects carry `data['ab.src' | 'ab.kind' | 'ab.h' | 'ab.dh' | 'ab.match']`. `autoUnchanged(e, getBlock)`
  is true while the object and its definition are as imported; the PDF overlay export keeps those as
  the original page content instead of masking and redrawing them.
* Settings in `localStorage['pid-editor.autoblock.v1']`; client profiles (`FrameTemplate` + legend symbols in
  paper mm) in IndexedDB under `autoblock.profile:<id>`. `window.autoBlock` exposes them for tests.
* Block editor (`bedit.ts`): `BEDIT` replaces the reference with its definition's geometry tagged
  `data.bedit` (attributes as texts with `data.attdef`), `renderer.focus` fades the rest; `BCLOSE` rebuilds the
  definition through the inverse insert matrix and restores the reference (same id). Texts open where this reference shows
  them and are saved exactly there; other references do not change (`ownDefinition`).

## Groups
* What the code calls a block (`BlockDef` + `insert`, as in DWG/DXF) is called a **group** everywhere in the UI. Command
  names, file formats and identifiers keep "block"; "title block" is the drafting term and stays.
* `autoblock/group.ts` + `group-tools.ts`: `GROUPADD` and `GROUPREMOVE` (Add / Remove beside a picked group). They change only
  that group: `ownDefinition` copies a definition that others use, or that is not `auto`. Added texts become attributes, added
  symbols stay nested inserts marked `data['grp.in']`, which `groupedSymbols` finds for tag lists, numbering and search.
* `GROUP` (Ctrl+G, Group beside several picked things) makes a new group with `makeGroup`. All text that joins a group, when it
  is made, with Add or in Edit Group, becomes an attribute; wrapped text gives one per drawn line. `innerAttribs` lists the tags
  of symbols inside a group so they can be edited too. The dialog for a reusable library symbol, `BLOCK`, is "Create Symbol".
* `GROUPTEXT` (Add text in the Edit tag dialog, or beside a group without text) writes attributes where the user clicks.
* `autoblock/align.ts` (geometry) + `align-tools.ts`: text in an open group lines up. `app.guide`, set while a group is open,
  adjusts a drag and draws the guide lines; `CENTERTEXT` uses `roomAt`, the smallest closed shape around the text (loose lines
  and arcs that meet end to end count) or else the lines around it; `ALIGNTEXT` offers the `spotsAt` a picked part.
  Lined-up text is held by that side or middle (`holdBy`), so it stays lined up when its value or size changes.
* `GROUPREMOVE` swaps the group for its parts (`doc.silently`) while it is open; `closeOpenGroups` (an `openTransform`)
  puts the group back in a drawing that was saved in between.

## UI
* `shell.addButton(tab, group, { cmd: 'LINE', size: 'lg' | 'sm', label?, icon?, onClick?, el? })`.
  Tabs: `home, pid, insert, annotate, view, output`. Pre-created groups: `home/draw, home/modify,
  home/annotation, home/layers, home/clipboard, home/utilities, insert/block, insert/import,
  insert/reference, annotate/text, annotate/dimensions, annotate/markup, view/navigate, view/display,
  view/panels, output/export, output/plot`. New groups: `shell.addGroup(tab, id, label)`.
* `shell.addPanel({ id, title, side: 'left' | 'right', el, order })` for dock panels.
* `ui/dialog.ts`: `formDialog(title, fields)`, `openDialog`, `promptText`, `confirmDialog`, `toast`,
  `contextMenu`, `pickFile`, `setBusy`. `ui/dom.ts`: `h(tag, attrs, ...children)`.
* Module CSS goes in the module's own `.css` file imported from its `index.ts`. Use CSS variables
  from `src/styles.css` (`--panel`, `--border`, `--text`, `--muted`, `--accent`, `--input`).

## Testing
* `npx tsc --noEmit` — type check. `npx vitest run tests/<area>` — unit tests (node environment).
* Browser: dev server at `http://localhost:5173/` (`npx vite --port 5173`). `scripts/e2e-helpers.mjs`
  drives the app in headless Microsoft Edge via playwright-core: `openApp`, `runCommand`,
  `clickWorld`, `worldToClient`. `window.app` exposes the App for scripted checks.
