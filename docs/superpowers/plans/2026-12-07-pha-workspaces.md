# PHA Workspaces, Redlines and Live View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PHA Prep / PHA Update / Edit workspaces with node highlighting, recommendation-linked redlines, a PHA panel with CSV exports, and a peer-to-peer live view.

**Architecture:** A new `src/pha/` module owns the PHA register (nodes, recommendations, clarifications), the workspace switch and toolbars, the node and redline commands, and the PHA panel. Markups are ordinary entities on layers `PHA-NODES` / `REDLINE`, tagged through `entity.data`. The register is stored with the drawing set (or in `doc.info.props.pha`). `src/live/` adds a Trystero (WebRTC/Nostr) host/viewer session that syncs the active drawing by entity upserts.

**Tech Stack:** TypeScript, Vite, vitest, playwright-core (browser tests), pdf-lib, trystero (new dependency).

**Spec:** `docs/superpowers/specs/2026-12-07-pha-redline-live-design.md`

## Global Constraints

- Nodes hold number and name only; at most 60 nodes.
- Node styles: 15 distinct colors × 4 line types (CONTINUOUS 1–15, DASHED 16–30, DOT 31–45, DASHDOT 46–60); per-node override allowed.
- Redline and node tools never modify or delete non-PHA entities; all work without picking objects (scans).
- Live key only in the URL fragment `#live=<room>.<key>`; no drawing data stored on any server.
- Viewer is read-only: no editing commands, no autosave, no IndexedDB writes.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Sheet switch, reload, package export → reopen: register and markups survive (test in Task 6 e2e).
2. The 61st node: refused with a message, not created (Task 1 unit test).
3. Redline tools on a scanned sheet (underlay only): every tool completes (Task 9 e2e on scan fixture).
4. Viewer joining mid-session and after a sheet switch sees the current drawing, not a stale one (Task 8 e2e).
5. Esc on the tag card leaves the markup untagged and listed under "Untagged" (Task 4 unit + Task 9 e2e).

---

### Task 1: Entity opacity + PHA register core

**Files:** Modify `src/core/types.ts` (EntityBase `opacity?: number`), `src/render/flatten.ts` (poly/arc prims `op?`), `src/render/canvas-draw.ts`, `src/io/pdf/pdf-export.ts`. Create `src/pha/register.ts`, `src/pha/styles.ts`. Test `tests/pha/register.test.ts`.

**Produces:**
- `NODE_MAX = 60`; `nodeStyle(n: number): { color: string; linetype: 'CONTINUOUS'|'DASHED'|'DOT'|'DASHDOT' }`.
- `interface PhaNode { id: string /* 'N-1' */; name: string; style?: { color: string; linetype: string } }`
- `interface PhaItem { ref: string /* 'R-12' | 'C-3' */; type: 'recommendation'|'clarification'; text: string; node?: string; priority?: 'H'|'M'|'L'; created: number }`
- `interface PhaRegister { v: 1; workspace: Workspace; nodes: PhaNode[]; items: PhaItem[]; current: { node?: string; last?: { type, ref } } }`, `type Workspace = 'edit'|'prep'|'update'`.
- `class PhaStore extends Emitter<'change'>`: `reg`, `addNode(name, id?) → PhaNode | Error('Up to 60 nodes')`, `renameNode`, `removeNode`, `setNodeStyle`, `nextRef(type)`, `upsertItem`, `removeItem`, `setWorkspace`, `load(reg)`, `toJSON()`.
- `nodesCsv(reg, sheetsByNode)`, `itemsCsv(reg, markups)`.

- [ ] Tests: 60 distinct styles, 61st refused; nextRef R-1.. / C-1.., honours manual R-12 → next R-13; CSV quoting; opacity prim flag.
- [ ] Implement; canvas: flush + globalAlpha per op; PDF: ExtGState per op (reset to 1).
- [ ] Commit.

### Task 2: Workspace switch and toolbars
`src/pha/workspace.ts`, `src/pha/pha.css`, hook in `src/main.ts` modules list. Segmented control in topbar; `prep`/`update` hide `.ribbon` and show `.pha-toolbar`; commands `WORKSPACE`, `PHAPREP`, `PHAUPDATE`, `EDIT`. Workspace stored in register.

### Task 3: Node tools
`src/pha/node-tools.ts`: `PHANODE` (new/rename/set current), `NODELINE` (polyline width 2.5 mm paper × symbolScale, opacity 0.45), `NODEAREA` (rect/polygon: hatch solid opacity 0.18 + outline polyline in node linetype), `NODEFLAG` (flag: small polygon + text 'N-3'), `NODEERASE` (pick entity with data `pha.node`). Layer `PHA-NODES`. Entities `data: {'pha.node', 'pha.kind'}`.

### Task 4: Redline tools + tag card
`src/pha/redline-tools.ts`, `src/pha/tag-card.ts`: `RLCLOUD`, `RLADD`, `RLDELETE`, `RLNOTE`; layer `REDLINE` (color #e0201b); tag card (Recommendation / Clarification / Esc untagged; Enter = last); tag bubble (circle/box + text ref) at markup bbox top-right; `data: {'rl.id','rl.kind','rl.type','rl.ref','rl.node','rl.at'}`; `RLTAG` re-tags a picked markup. Library symbols placed in `update` go to REDLINE in red.

### Task 5: PHA panel + CSV exports
`src/pha/panel.ts`: right dock panel 'pha' (Nodes / Items tabs); markup index built from active doc + `sheetDocs`; jump = open sheet, zoom to bbox, flash; inline edit; exports `PHANODECSV`, `PHACSV`.

### Task 6: Persistence (set + drawing + package)
`SetMeta.pha?: PhaRegister`; store loads on set open, saves on change; without set → `doc.info.props['pha']`; package export attaches `pha.json`; restore on reopen. Unit test with fixtures; e2e: reload + export/reopen.

### Task 7: Live host + protocol
`src/live/protocol.ts` (encode `hello`, `ops`, `sheet`, `pha`, `view`, `bye`; `applyOps(doc, ops)`), `src/live/host.ts` (Trystero joinRoom, peers, batching 150 ms, view 5 Hz), share dialog. Unit: applyOps reproduces host doc from a change sequence.

### Task 8: Live viewer
`src/live/viewer.ts`: `#live=` boot path in `main.ts` → read-only app (block `app.run` except view commands, hide ribbon/tools, banner, follow toggle, 20 s timeout message, session-ended message). E2E: two pages via a local in-memory transport stub + one real Trystero smoke test.

### Task 9: E2E, docs, deploy
Browser test `tests/pha/e2e-pha.mjs`: workspaces, every tool on vector + scan sheets, tag card, panel jump, CSV, reload, package round trip. README + ARCHITECTURE sections. Build, push, verify live.
