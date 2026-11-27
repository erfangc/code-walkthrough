---
name: code-walkthrough
description: Show how one request or workflow runs through the codebase as a 3D walkthrough in the browser, from the code itself. Read the code path for one concrete scenario, write it down as a trace (processes, call stacks, database writes and transactions, queues, outside calls, branches), check the trace against the code and the migrations, and build one self-contained HTML page that plays it with three.js on the viewer's own machine: stacks of frames pushed and popped in glass chimneys, arrows down to the tables on the floor, queues and pub/sub channels as pipes floating above the stacks, with hold-to-play, stepping, speed, a code drawer and comments. Triggers on "how does X work", "walk me through how X works", "visualize the code path", "show me the flow of", "trace this request", "code walkthrough", "/code-walkthrough".
---

# Code walkthrough

A walkthrough answers one question about how the code works ("what happens when a customer checks out?") by following
one concrete request through it. The research is yours: read the code and write what it does as `trace.json`.
Everything after that is fixed: `walkthrough.mjs check` holds the trace to the code, and `walkthrough.mjs build` puts it
into the engine, which lays out and animates any valid trace the same way.

Read `TRACE.md` (the format) before writing a trace, and `gallery/trace.json` for a small example that uses every part.

`<skill>` below means the directory this file is in. Run the script from inside the repository being walked through;
it finds the repository's root with git. If `<skill>/node_modules` is missing, run `npm install` in `<skill>` first.

## Files

| File | What it is |
|---|---|
| `TRACE.md` | The trace format and the rules `check` holds a trace to |
| `engine/trace-model.js` | The one reading of a trace: frames, stacks, transactions and the numbers `diff` compares. Used by the page and by every command |
| `engine/template.html` | The engine: chimneys, frames, the database floor, transactions, channels, arrows, the label placement, the camera and the controls. Never edited per walkthrough. Its tuning constants (`LAYOUT`, `TIMING`, `LABELS`) are at the top |
| `engine/theme.css` | The colours and fonts, light and dark. Swap it to match a product |
| `gallery/trace.json` | A small trace that uses every part once: build it and take its stills after any engine change |
| `scripts/walkthrough.mjs` | `new`, `check`, `build`, `keep`, `diff` and `stills` (run it with no arguments for usage) |

## Options

Every command takes these; defaults suit most repositories.

- `--root <dir>`: the repository the trace's `ref`s are relative to. Default: the git top level of the current directory.
- `--dir <dir>`: where walkthroughs live, relative to the root. Default: `docs/walkthroughs` (or `$WALKTHROUGH_DIR`).
- `--migrations <dir>`: the SQL migrations that create the schema, relative to the root. Default: the first of
  `db/migration`, `src/main/resources/db/migration`, `migrations`, `db/migrations` that exists (or
  `$WALKTHROUGH_MIGRATIONS`). Flyway `V<n>__*.sql` files are read in version order, anything else in natural name order.
  With none found, `check` skips the schema check and says so.

## Keep it or not: the user decides

- A quick question (the default): `node <skill>/scripts/walkthrough.mjs new "<Title>"` puts it under
  `<dir>/scratch/<slug>/`, which the script makes git ignore. Nothing to commit.
- When the user says the walkthrough documents something worth keeping ("document this", "keep it"):
  `new "<Title>" --keep`, or `keep <slug>` for one already in scratch. It goes to `<dir>/<slug>/`; commit its
  `trace.json` and `walkthrough.html` (the page is self-contained, so it opens from a clone with no build).

## Making one

1. **Pin the scenario.** One concrete input: which user, which record, which message or click. Write it as
   `scenario.input`. If the question is general ("how does sign-up work?"), pick the common path and say so.
2. **Find where the request comes in**: the screen and the call it makes, the route, or the job, the schedule or the
   queue that starts it. Read the project's own docs (README, CLAUDE.md, architecture notes) for which processes exist
   and how they talk.
3. **Follow it depth-first, one process at a time**, writing events as you read. For each method on the path: its
   class, its signature as declared, the line it is declared on, and what it calls. For each query: the table, the
   kind, whether a transaction is open (read the transaction annotations or calls, not the method name), and for an
   insert or update the columns it writes, read from the statement itself (an update's SET clause, never its WHERE).
   For each message out of the process: the route, the channel or the job, and the frame it lands in. A flow that
   crosses more than three processes: give one subagent each process, with the scenario, the format in `TRACE.md` and
   the entry point, and merge the event lists in causal order.
4. **Keep the picture readable.** One frame per call that crosses a class boundary. A private method only when it
   branches or does I/O. A framework's dispatch, a serializer, a proxy, a middleware chain: one `framework` frame. No
   getters, no mappers, no logging. Aim under about 70 frames; past that, fold a well-understood subtree into one frame
   and say so in its `note`.
5. **Record what you notice**, as `finding` events with a `ref`, only when you saw it in the code: a method that only
   forwards to another with the same parameters, a signature of loose primitives where a domain object belongs, a
   transaction held open across a network call, a query per item in a loop, a stack that is deep for what it does.
   Each finding shows on its step, pinned to its frame.
6. `walkthrough.mjs check <trace>` until it prints 0 errors. Read every warning: a moved line is fine to fix, a
   missing column usually means the wrong table.
7. `walkthrough.mjs build <trace>`, then `walkthrough.mjs stills <walkthrough.html>` and look at the contact sheet
   (`.work/stills-<theme>.jpg`): the label report must say no overlaps. `stills` needs Playwright's Chromium
   (`npx playwright install chromium` in `<skill>`).
8. **Answer the question in chat** in a few sentences, in the order the request runs, with the page's path and the
   findings worth acting on (each with `file:line`). The page is the evidence, not the answer.

## After large changes

`walkthrough.mjs check` on a kept trace shows which refs moved or disappeared. Re-research the parts that changed into
a new trace of the same scenario, then `walkthrough.mjs diff old.json new.json` lists the frames added and removed and
how the depth, the hops, the queries and the transactions changed.

## The engine

- **The page** is one file (about 730 KB): three.js r128, the trace and the theme are inlined, so it opens from disk
  with no network and renders on the viewer's graphics card. Light and dark follow the system, and T switches.
  **Holding Space plays, and letting go stops on the spot**, so the reader can zoom, pan and turn around a paused step.
  Enter plays on without holding. Only the step playing has an arrow and a label; H (or Earlier steps) shows earlier
  steps' arrows and labels, faded. ← and → step, [ and ] change speed, O shows everything, P hides the panel.
  `#step=12`, `#theme=dark`, `#play` and `#clean` in the link.
- **Moving around** works with a mouse, a trackpad or the keyboard, and `?` shows the controls on the page: drag to
  turn; two-finger scroll, right-drag, middle-drag, Shift-drag or W A S D to pan; pinch, the wheel or + and − to zoom;
  R and V to tilt; Q and E to turn. Double-click a spot to look at it; double-click a frame to jump to its call.
  Panning stops following the current step, and F resumes it.
- **Phones and touch screens.** Under 760 points wide the panel becomes a sheet and secondary controls move behind ⋯.
  One finger turns, two fingers pan and pinch zooms, a tap selects, and ▶ Hold plays while pressed.
- **Reading the code.** A file reference opens the **code drawer** beside the scene: the file around the cited line,
  Whole file to see all of it. C opens the current step's method, Escape closes the drawer. Served over HTTP from a
  folder that can reach the repository, the page fetches every cited file when it opens; opened from disk a browser
  refuses those fetches, and a reference is a plain relative link to the file.
- **Comments.** A click that does not drag selects what is under it (a frame, a table, a process, a channel, an outside
  service). M (or Comment) opens a comment on the current step and the selection; the Comments tab lists them, and
  Copy comments copies them as one message to paste back to the agent. When comments arrive, read the trace and the
  step they name before answering.
- **Labels.** Most text is painted on the objects. Floating labels are only for what has no surface: process names,
  the message on an arrow, a transaction, a channel, a branch not taken, a finding. They are scored per step, placed
  greedily at the first of eight positions that collides with nothing, shortened before they are dropped, and kept in
  place as the camera turns so they do not flicker.
- **Tuning.** Change `LABELS` or `LAYOUT` in the template only, then rebuild the gallery and run `stills`: overlaps
  must stay 0.
- **Pacing.** A step lasts its motion plus the time to read what it shows, from the words in its `note`, a finding's
  text or a branch's condition. So **a `note` is a request to stop and read**: write one where the reader needs an
  explanation, and leave it off a push or a pop the picture already explains. Pacing is never tuned per walkthrough.
- **Sandboxed hosts.** A host may serve the page sandboxed, where `localStorage` throws; the engine reads and writes
  settings through `store`, which falls back to memory. Never call `localStorage` directly.
