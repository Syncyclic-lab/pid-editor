# PHA redline mode and live group view — design

Status: draft for approval (2026-12-07)

## Why

During a PHA (process hazard analysis) the team walks the P&IDs node by node. The scribe has to mark up
the drawings while the discussion is happening, and every markup either supports a PHA recommendation or
is just a drawing clarification. Today the app has the pieces (REVCLOUD, AUTOCLOUD, change tracking,
revision marks), but they are spread over the ribbon and built for drafting, not for fast live markup, and
nothing links a markup to a recommendation. The team also needs to see the markups as they are made,
including people who are not at the scribe's screen.

## Goals

0. **Three selectable workspaces** matching how a PHA runs (decided by the user):
   - **PHA Prep**: noding and highlighting before the sessions.
   - **PHA Update**: live redlining during the sessions. Carries over the nodes from Prep, still allows noding, and offers the live view.
   - **Edit**: the full drafting feature set (everything the app does today, plus all PHA tools).
1. **Redline tools** (PHA Update): a focused, fast markup toolset. Markups never change the original drawing.
2. Every markup is tagged as either a **Recommendation** (linked to an R-number with its text) or a
   **Clarification** (drawing fix, short note). Recommendations and their markups cross-reference both ways.
3. A **PHA panel** lists recommendations and clarifications, filterable by node, and jumps to their markups on any sheet.
4. **Export**: redlined PDF/package (existing export) plus a recommendations CSV for the PHA report.
5. **Live group view**: the scribe clicks *Share live* and gets a URL. Anyone opening it sees the current
   sheet and the redlines appear as they are drawn. Viewers can follow the scribe's view or pan/zoom on their own. View only.

## Non-goals

- Several people editing at once; viewer comments, chat or voice.
- A relay (TURN) server for networks that block peer-to-peer (possible later).
- Smart auto-blocking of equipment / clouds / title blocks: a separate project, designed after this one.
- Recognizing symbols on scanned sheets.

## Anti-goals (failure even if it "works")

- A redline alters or deletes original drawing geometry.
- Markups or recommendations lost when switching sheets, reloading, or exporting and reopening.
- Drawing data stored on, or readable by, any third-party server during live sharing.
- Redlining slower than a pen on paper: no more than one small prompt per markup, and it can be skipped.

## Constraints (from the project)

- Static app on GitHub Pages, no backend. Everything runs in the browser.
- Entities are immutable and changed through `doc.tx`; each entity has a free `data` key/value bag
  (`core/types.ts`). Change events carry the changed entity ids (`core/document.ts`).
- Drawing sets (`src/sheets/`) keep one drawing active, store edited sheets in IndexedDB, and export packages
  with per-sheet `.pidx` attachments. 7 of the 11 sheets in the user's sample set are scans (underlay image only),
  so every redline tool must work without picking objects.

## Approaches considered (live transport)

1. **Peer-to-peer WebRTC — chosen by the user.** Browsers connect directly (DTLS-encrypted). Public relays are
   used only to introduce the peers; no drawing data is stored anywhere. Free, no setup. Some strict
   corporate networks block direct connections; fixing that later means adding a relay server.
2. Own relay (Cloudflare Worker on the user's account): works through firewalls, data passes only through the
   user's infrastructure; needs an account and setup.
3. Hosted realtime service (Firebase etc.): easiest, but client drawings would sit with a third party. Rejected.

Redline mode itself has one sensible shape: ordinary entities on a redline layer, tagged through `data`.

## Design

### Workspaces

A workspace switch sits at the left of the title bar, also as command `WORKSPACE` (`PHAPREP`, `PHAUPDATE`, `EDIT`):

```
[ Edit | PHA Prep | PHA Update ]
```

The choice is remembered per drawing set (or per drawing) and a newly opened set starts in the workspace used last.
Switching never changes the drawing; it changes which tools are shown. Pan, zoom, sheets, layers and Find
stay available everywhere.

- **PHA Prep**: slim toolbar with the node tools only. No recommendation tagging, no live view.

  ```
  Node: [N-3 Cooling water supply ▾]  + New node  ▮ Highlight line  ▧ Highlight area  ⚑ Boundary  ⌫ Erase  | Node list
  ```

- **PHA Update**: the redline toolbar below, plus the node tools in a compact menu (nodes from Prep carry over
  because they are stored with the set). Share live is here.

  ```
  Node: [N-3 ▾] ▮ ⚑ | ☁ Cloud  + Add  ✕ Delete  ✎ Note | Next: R-12 ▸ | ⤴ Share live
  ```

- **Edit**: today's full ribbon. The node and redline tools are also on the P&ID tab, so nothing is lost.

### Noding (PHA Prep, also available in Update and Edit)

- **Node record** (decided by the user): **number and name only** (N-1, N-2, ...; number editable). Up to **60 nodes**.
  Created with *+ New node*; the dropdown sets the current node.
- **Node style** (decided by the user: distinct colors, line type separates repeats): 15 distinct colors × 4 line
  types = 60 unique styles. Nodes 1–15 get the 15 colors with solid lines, 16–30 the same colors dashed, 31–45
  dotted, 46–60 dash-dot. The order of the color palette is chosen so neighbouring node numbers contrast
  strongly. *(builder's call: exact palette, readable on white paper and on the dark canvas)*
  The style is fixed by the node number, so a node keeps its look on every sheet and in every export;
  it can be overridden per node if two adjacent nodes look too alike.
- **Highlight line**: click points along a pipe → wide translucent polyline in the node color and line type.
- **Highlight area**: drag a rectangle or click a polygon → light translucent fill in the node color with an outline
  in the node's line type (equipment, packages), so repeated colors still tell apart.
- **Boundary**: a flag marker with the node number at the node's start/end points.
- **Erase**: click a highlight or flag to remove it (only node graphics, never drawing geometry).
- All node graphics go on layer `PHA-NODES`, drawn behind the drawing so linework stays readable, with
  `data`: `pha.node`, `pha.kind` (line/area/boundary). Works on scans.
- **Node list**: panel tab listing nodes with number, name, a style swatch (color + line type) and the sheets each appears on;
  click → jump to its highlights; export **Node list (CSV)**. Printing/exporting the PDF package gives the
  highlighted P&IDs for the PHA binder.

### Redline tools (PHA Update; also on the P&ID tab in Edit)

- All redline entities go on layer `REDLINE` (red, created on demand). Node highlights go on `PHA-NODES`.
  The original layers are never edited by these tools.
- Tools (all work on scans; none needs to pick objects):
  - **Cloud**: drag a rectangle (or click points for a polygon) → revision cloud.
  - **Add**: red polyline; library symbols placed while redline mode is on go to `REDLINE` in red.
  - **Delete**: drag a window → red cloud with an X through it ("remove this").
  - **Note**: pick a point, then a text location → leader + text.
- Each markup can be several entities (cloud + tag bubble + leader). They share a markup id.
  Entity `data`: `rl.id`, `rl.kind` (cloud/add/delete/note), `rl.type` (recommendation/clarification),
  `rl.ref` (`R-12` or `C-3`), `rl.node`, `rl.note`, `rl.at` (time).
- **Tag card**, shown after each markup, near it:
  - Recommendation: pick an existing R-number or create one (number, text, node, priority H/M/L).
    The next number is suggested, but the user can type their PHA software's number.
  - Clarification: next C-number, optional short note.
  - Enter accepts the last choice (several markups for one recommendation in a row); Esc leaves the markup untagged
    (it shows as "untagged" in the panel and can be tagged later).
  - A tag bubble with the ref (`R-12` / `C-3`) is placed at the markup's corner.
- New markups and recommendations take the current node (see Noding).
- Undo/redo: markup entities are normal drawing edits. The recommendation register is separate and not
  part of drawing undo; deleting a markup never deletes its recommendation.

### Recommendation register and storage

- `PhaRegister { workspace, nodes: {id, name, style?}[] (max 60), items: {ref, type, text, node, priority?, created}[] }`.
- With a drawing set open, the register belongs to the set (stored with the set metadata in IndexedDB and
  written into exported packages as an attachment `pha.json`, restored on reopen). Without a set it is
  stored in the drawing (`doc.info.props['pha']`) and saved in `.pidx`.
- **PHA panel** (right dock): node filter, list of recommendations and clarifications with text, node,
  markup count and sheets; untagged markups at the end. Click → open the sheet, zoom to the markup, flash it.
  Edit text/priority inline. Recommendations need not have markups.
- **Export**: the existing PDF and package exports include redlines. New "PHA recommendations (CSV)":
  ref, type, node, priority, text, sheets (drawing numbers). For a set, the markups' sheets come from
  the stored edited sheets.

### Live group view

- **Share live** (PHA Update toolbar; also Output tab in Edit) creates a session: random room id and key, URL
  `<app>/#live=<room>.<key>`. A dialog shows the link with a copy button and the viewer count; *Stop sharing* ends it.
  The key lives only in the URL fragment, which browsers never send to any server.
- Transport: Trystero (WebRTC, Nostr strategy) with the key as its password, so signaling is encrypted too.
  Default public STUN servers are used. Data goes peer-to-peer over encrypted data channels.
- Protocol (versioned; mismatch → "reload the page" message):
  - On join, the host sends `hello`: set name, sheet list, active sheet, PHA register, and the active sheet's full drawing (with its underlay image).
  - Drawing edits are batched (~150 ms) as upserts/removals of entities (plus layers, blocks and assets as they change).
  - A sheet switch sends the new sheet's drawing. Register changes send the register.
  - The view (center and scale) is sent at most 5 times a second.
- **Viewer**: the app opens read-only. No ribbon, no editing commands, no autosave or storage writes. A banner shows
  "Live: <set / sheet> — Following scribe". Panning or zooming stops following; a button resumes it.
  The PHA panel is visible read-only. Viewers see the scribe's current sheet only.
- Connection problems: if no host is reached within 20 s, explain that the presenter may have stopped sharing or
  a network may block peer-to-peer. On host stop/disconnect, show "Session ended" and keep the last view.
- Capacity: host sends to each viewer directly; aim for 10 viewers.

### Testing

- Unit: workspace switching (tool sets per workspace), node register and node CSV, register store, markup tagging/data, CSV, protocol encode/apply (entity upserts reproduce the host drawing).
- Browser: redline each tool on a vector sheet and a scan, tag, switch sheets, export package and reopen
  (register and markups restored); two browser pages host + viewer exchanging hello, edits, sheet switch, view follow, stop.

## Left to the builder

Icons, toolbar and card styling, tag bubble geometry, cloud arc size defaults, CSV column order,
exact Nostr relay list (Trystero defaults).
