# P&ID Studio

A browser-based editor for **piping & instrumentation diagrams**. Open a client's AutoCAD drawing (DWG/DXF) or a PDF, mark it up with CAD-grade tools and an ISA 5.1 / ISO 10628 symbol library, and export it back to PDF or DXF. Everything runs locally in the browser; no files are uploaded anywhere.

You need no CAD experience to use it: the tools you reach for most sit in one bar at the bottom, a hint at the top says what to do next, and things are moved by dragging them. It works the same with a mouse, a laptop trackpad, a finger or a pen. The AutoCAD LT features that matter for 2D P&ID work are still there (object snaps, ortho/polar, grips, layers, blocks and attributes, command names in the search box), with P&ID-specific tools on top.

**Live app:** https://syncyclic-lab.github.io/pid-editor/

![A valve picked, with its buttons beside it](docs/images/editor.png)

![The same on a tablet](docs/images/tablet.png)

## Getting around

| | Mouse | Trackpad | Touch |
|---|---|---|---|
| Move the sheet | hold the wheel, or the space bar, and drag | slide two fingers | drag blank space, or two fingers |
| Zoom | wheel | pinch | pinch |
| Pick | click; Shift adds | click; Shift adds | tap; **Pick more** adds |
| Pick with a box | drag | drag | hold, then drag |
| Move something | drag it | drag it | tap it, then drag it |
| More about it | right click | two-finger click | hold |

- **View** (`H`) is for looking around: drag anywhere to move, double-click or double-tap to zoom in, and nothing on the drawing can change. It is in the bar of every workspace.
- While you are zoomed in, a small map of the sheet shows where you are. Press or drag on it to go somewhere else (the menu turns it off).
- The sun or moon button in the top bar switches between light and dark mode.
- The bar at the bottom has Select, View, Line, Valve, Instrument, Equipment, Text, Image, Markup and Eraser. A tool with variants shows them just above the bar. **All tools** has the rest, by subject.
- **Image** adds a picture (logo, seal, photo) where you click; dropping a file on the sheet or pasting a copied picture does the same. Pick an image to move, size, turn, replace or delete it. Images inside an opened PDF are objects too, except on scanned sheets, which stay one picture. An export covers a deleted image, but the original page underneath still contains it. DXF files are written without images.
- **Find a tool, tag or sheet** (`/` or Ctrl+K) searches everything at once: tools by name or by AutoCAD command (`TR`, `OFFSET`), tags and text on the sheet, and sheets in the set.
- What you pick gets its own buttons (edit the tag, turn, flip, copy, delete), corner handles to resize it and a round handle to turn it. Pipes stay connected to a symbol that you move and stay square.
- While you place a point with a finger, a magnifier shows what is under it. A pen draws while the hand rests on the screen.
- To draw to an exact length, just type it. Library, Sheets, Details, Layers and PHA are panels that you open when you need them, from the menu or the tools that use them.

![Looking around with View, and the map of the sheet](docs/images/view.png)

## Features

**Open and save**
- DWG (via the LibreDWG WebAssembly build, loaded on demand) and DXF (R12 through 2018+): layers, linetypes, blocks with attributes, polylines with bulges, MTEXT, hatches, dimensions, splines.
- PDF import: vector geometry and real text are converted to editable entities (circles and arcs recovered from Béziers), or the page is placed as a locked raster underlay for scanned drawings.
- Export to vector PDF with searchable text, DXF (R2000/R12), SVG and PNG. Exported PDFs embed the native project, so they reopen fully editable.
- Native `.pidx` project files, with autosave and crash recovery in the browser.

**Drafting**
- AutoCAD-style commands and aliases (`L`, `PL`, `C`, `M`, `CO`, `TR`, `O`, …) in the search box, typed coordinates (`x,y`, `@dx,dy`, `@dist<angle`) and direct distance entry.
- **Shortcut index** (`?`, or the keyboard button at the top): every key and typed shortcut on one page, with a tab each for Edit, PHA Prep and PHA Update. Click one to run it; the search narrows the list.
- Object snaps (endpoint, midpoint, center, quadrant, intersection, perpendicular, nearest, insertion, node, symbol port), ortho, polar tracking, grid and snap.
- Selection by pick, window and crossing; dragging, resizing and turning by handles; Details and Layers panels.
- Draw: line, polyline, rectangle, polygon, circle, arc, ellipse, spline, hatch, wipeout, revision cloud, text, multiline text, dimensions and leaders.
- Modify: move, copy, rotate, scale, mirror, offset, trim, extend, break, join, explode, stretch, array, fillet, chamfer, lengthen, align, match properties, PEDIT, overkill.
- Copy and paste between drawings and browser tabs, including paste-to-original-coordinates and paste-as-group.

**Drawing sets (50–100+ sheet PDF packages)**
- Opening a multi-page PDF opens it as a drawing set: the first sheet is editable in about 0.2 s, and the rest are indexed in the background (bookmarks, page labels, title-block drawing number / title / revision, equipment and line tags).
- PDFs plotted by AutoCAD: SHX (stroke font) lettering comes in as editable text and thick pipes as lines; the sheet index reads drawing numbers from it.
- PDFs without any text (lettering plotted as lines or outlines): the lettering is read on your computer into editable text, for auto-group, the sheet list and search. The PDF itself is not changed.
- The source PDF is kept once in browser storage (IndexedDB). Sheets are vectorized on demand in a Web Worker; only recently used sheets stay in memory, with their undo history.
- **Sheets** panel: search by drawing number, title or tag (`P-205A`, `p205a`, line numbers), list or thumbnail grid, groups from the PDF bookmarks or drawing-number series, and All / Edited / Flagged filters.
- The sheet name in the top bar switches sheets, as do its arrows and PageUp / PageDown. Double-click an off-page connector to jump to the sheet it references.
- Scanned sheets are detected and placed as underlays automatically. Import options are under the panel's settings button; `PDFIMPORT` still imports a single page with the full options dialog.
- Export the current sheet, only the edited sheets, or the full package. Untouched pages are copied from the original PDF unchanged, and edited sheets carry their editable data, so a re-opened package resumes where you left off.
- **Start over** (in the menu, and next to each drawing on the start page) deletes all work on a drawing set, after asking, and keeps the PDF so you can begin again.
- Equipment, instrument, valve and line lists can cover the current sheet or all edited sheets.

**P&ID tools**
- Symbol library of valves, piping components, instruments, flow elements and equipment, plus border and title-block sheets. Includes search, drag-and-drop, favorites, and a personal library you can build from your client's own blocks.
- Inline symbols snap onto pipes, align to them and break the pipe automatically; `HEAL` removes a symbol and rejoins the pipe.
- Process, utility and ISA signal lines (electric, pneumatic, hydraulic, capillary, software, EM, mechanical), flow arrows, line jumps and line-number tags.
- Tag auto-numbering, renumbering and duplicate checks. New symbols go on from the last tag you typed for that kind: change a tank to T-126 and the next one is T-127.
- Revision clouds and deltas. Change tracking: take a baseline after importing a client drawing, then highlight and auto-cloud everything you changed.
- Equipment, instrument, valve and line lists, exportable as CSV.

**PHA workspaces**
- A switch at the top picks the workspace: **Edit** (drafting), **PHA Prep** (noding) or **PHA Update** (live redlining during the review). The choice is kept with the drawing set.
- **Nodes** hold a number and a name, up to 60 per study. Each node has its own color; after 15 nodes the colors repeat with a different line type (dashed, dotted, dash-dot), so all 60 are distinct. Highlight lines (`NODELINE`), areas (`NODEAREA`) and mark node boundaries with a flag (`NODEFLAG`) or, on crowded sheets, with just the numbered box (`NODELABEL`); `NODEERASE` removes one.
- A tool in **PHA Prep** stays on until you pick another one, click **Select** or press Esc (while drawing, Esc only drops the current highlight). It also stays on through undo, node changes and sheet switches.
- The drawing is locked in PHA Prep: only highlights and boundaries can be clicked, selected, moved, reshaped or erased. In Edit and PHA Update it is the other way round, so drafting and redlining never pick up a highlight.
- **Redlines** in PHA Update go on a `REDLINE` layer: red pen, cloud, new line, delete (X) and note with leader. After each markup a card ties it to a **recommendation** (`R-n`) or a **clarification** (`C-n`), or leaves it untagged; Enter re-uses the last reference. A bubble with the reference is drawn on the sheet. A note is typed on the sheet, right where you put it (Enter finishes, Shift+Enter starts a new line). Click a note and drag a corner to resize it, its middle to move it or the arrow to point it elsewhere; double-click it to change the text.
- **Valve**, **Equipment** and **Instrument** in PHA Update add proposed symbols in red: pick one from the palette (or type its name), then click where it goes. Valves turn onto the pipe under the cursor and hide it behind their body (not on scans); the drawing itself is not cut or changed, so erasing the markup leaves it as it was. Keep clicking to place more, R rotates, Enter finishes and asks for the recommendation once. Symbols are sized to match the instrument bubbles on the sheet, or pick a size in the palette, which also takes a tag number. Symbols placed from the Library panel in PHA Update are redlines too. Proposed symbols are left out of the equipment, instrument and valve lists and the tag check.
- The **PHA** panel lists recommendations, clarifications and untagged markups (filter by node) and the nodes with the sheets they appear on; click an entry to jump to its markup. Both lists export as CSV.
- The register is saved with the drawing set (and in exported packages as `pha.json`) or inside a single drawing.

**Live view (peer to peer)**
- `LIVESHARE` (**Share** in the top bar) gives a link. Anyone who opens it watches the drawing as you work: redlines, node highlights, sheet changes, the PHA register and, if they choose, your view. Viewers cannot edit.
- Browsers connect directly (WebRTC). Public Nostr relays are only used to find each other, and that exchange is encrypted with the secret key in the link. Nothing is uploaded to a server; closing the host tab ends the session.

**Smart auto-group**
- PDF, DWG and DXF uploads are grouped into one group per object (a block in DWG/DXF): the title block (drawing number, title, revision and every revision-table cell as attributes, blank rows included), valves, instruments (function and loop as attributes), equipment, off-page connectors and other symbols. Every text of an object is an attribute (double-click to edit); pipe runs, line ends and skid boxes stay loose. Revision clouds become cloud polylines. Scanned pages are left as they are.
- Objects are named from the built-in symbol library, or from a client's legend sheet (`ABLEGEND`: symbols with their descriptions). `ABTEMPLATE` learns a client's sheet frame so every sheet gets the same title-block fields. Both are kept in a client profile (`ABSETTINGS`).
- `AUTOBLOCK` runs it on demand (on the selection or the whole drawing); `BEDIT` edits a group in place with the rest of the drawing faded, `BCLOSE` saves or discards. `EXPLODE` turns an object back into loose geometry.
- Pick several things and press Group (or Ctrl+G) to make a new group. Any text in it, or added to it later, becomes an attribute you can edit with Edit tag. `BLOCK` (Create Symbol) makes a reusable library symbol instead.
- Pick a group and press Add to make text, lines or equipment part of it, picked from the sheet or made on the spot. Remove opens the group: pick what should come out. Other groups that look the same do not change.
- **Edit tag** has an Add text button: click a spot and type, and the text belongs to the group.
- **Edit group** opens a group. Text you drag lines up with the shapes, sides and texts around it (Shift drags freely). Center puts it in the middle of the tank or other shape it is in; Align puts it in, above, below or beside a part you pick. Text stays centered when it is resized or changed. Only that group changes, never others that look the same.
- Auto-group only changes drawing geometry; PHA nodes, redlines and the register are not touched. A large sheet takes well under a second.

## Performance

Measured in headless Edge on a desktop PC with synthetic P&ID content (pipes with flow arrows, lines, text, valve and instrument symbols):

| Entities | Full redraw | Pan/zoom frame | Undo of a 25% erase | DXF export / re-import | PDF export |
|---|---|---|---|---|---|
| 5,000 | 4 ms | 4 ms | 6 ms | 41 ms / 53 ms | 84 ms |
| 20,000 | 16 ms | < 1 ms | 22 ms | 119 ms / 155 ms | 261 ms |
| 50,000 | 47 ms | < 1 ms | 52 ms | 358 ms / 552 ms | 645 ms |

For a 100-sheet dense P&ID package (2.9 MB, about 3,000 entities per sheet):
- First sheet editable in 0.19 s, and all sheets indexed in 0.6 s.
- Opening another sheet takes about 50 ms; returning to a recent sheet takes about 3 ms.
- Exporting the full package with edits spliced in takes 0.18 s.

Large drawings pan and zoom against the last rendered frame and redraw fully once the view settles. The app downloads about 670 KB on first load; the DWG reader (7.7 MB WebAssembly), pdf.js and the PDF writer load only when first used.

## Development

```powershell
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (vitest)
npm run build      # type-check + production build to dist/
```

Browser tests in `tests/**/*.mjs` drive the app in headless Edge/Chrome via `playwright-core` (see `scripts/e2e-helpers.mjs`). `ARCHITECTURE.md` describes the module layout and APIs.

Pushing to `main` builds the site and deploys it to GitHub Pages (`.github/workflows/deploy.yml`).

## Licenses

DWG reading uses [`@mlightcad/libredwg-web`](https://github.com/mlightcad/libredwg-web), a WebAssembly build of GNU LibreDWG licensed under **GPL-3.0**. It is loaded on demand only when a DWG file is opened. Other dependencies (pdf.js, pdf-lib, jsPDF, dxf-parser, rbush) are under permissive licenses.
