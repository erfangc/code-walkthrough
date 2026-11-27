# code-walkthrough

A [Claude Code](https://claude.com/claude-code) skill that answers "how does X work?" with a 3D walkthrough of the
code path, built from the code itself.

Ask Claude "walk me through what happens when a customer checks out". It reads the code for one concrete request,
writes down every call, query, transaction, queue message and outside call as a `trace.json`, checks that trace
against your source files and your SQL migrations, and builds one self-contained HTML page that plays the request
with three.js:

- each process is a glass chimney, and its call stack grows and shrinks inside it as frames are pushed and popped
- tables lie on the floor with their columns painted on top, and arrows run down to them for every read and write
- transactions, queues, pub/sub channels and outside services each have their own shape
- branches not taken appear as faint frames beside the stack
- findings (a pass-through method, a transaction held open across a network call, an N+1 query) are pinned to the
  frame where they were seen

![A walkthrough paused on a repository call, with the stack, two branches not taken and the step panel](docs/preview.jpg)

The page opens from disk with no server and no network. Hold Space to play, let go to stop, and turn, pan and zoom
around any step. Click a file reference to read the code beside the scene, and leave comments on a step to paste back
to Claude.

## Install

Clone the repository into your skills folder and install its two dependencies (three.js, and Playwright for
screenshots):

```bash
git clone https://github.com/erfangc/code-walkthrough ~/.claude/skills/code-walkthrough
```

```bash
cd ~/.claude/skills/code-walkthrough && npm install
```

For one project only, clone it into that project's `.claude/skills/code-walkthrough` instead.

`npm install` also installs Playwright, which `stills` uses to screenshot a built page. It needs a browser once:

```bash
cd ~/.claude/skills/code-walkthrough && npx playwright install chromium
```

Requires Node 18 or later.

## Use

In Claude Code, ask a question about how something works ("how does sign-up work?", "trace this request",
`/code-walkthrough`). Claude follows `SKILL.md`: it pins a scenario, reads the code, writes the trace, checks it,
builds the page and answers in chat with the page's path.

You can also run the script yourself, from anywhere inside the repository being walked through:

| Command | What it does |
|---|---|
| `node scripts/walkthrough.mjs new "<Title>" [--keep]` | Create a walkthrough folder with an empty `trace.json`: under `docs/walkthroughs/scratch/` (ignored by git), or under `docs/walkthroughs/` with `--keep` |
| `node scripts/walkthrough.mjs check <trace.json>` | Check the trace: its format, that every call returns and every transaction ends, that every `ref` points at a real line with that method on it, and that every table and column exists in the migrations |
| `node scripts/walkthrough.mjs build <trace.json>` | Check, then write `walkthrough.html` beside the trace |
| `node scripts/walkthrough.mjs keep <slug>` | Move a scratch walkthrough to `docs/walkthroughs/<slug>/` so it can be committed |
| `node scripts/walkthrough.mjs diff <old.json> <new.json>` | Frames added and removed between two traces of the same scenario, and how depth, hops, queries and transactions changed |
| `node scripts/walkthrough.mjs stills <walkthrough.html>` | Screenshots of chosen steps in both themes, and a label report (overlaps must be 0) |

Options for every command:

| Option | Default |
|---|---|
| `--root <dir>` | The git top level of the current directory |
| `--dir <dir>` | `docs/walkthroughs`, or `$WALKTHROUGH_DIR` |
| `--migrations <dir>` | The first of `db/migration`, `src/main/resources/db/migration`, `migrations`, `db/migrations` that exists, or `$WALKTHROUGH_MIGRATIONS`. Without migrations, tables are not checked |

## Try it

The gallery is a small trace of an online store that uses every part of the scene once:

```bash
npm run gallery:build && open gallery/walkthrough.html
```

## Files

| File | What it is |
|---|---|
| `SKILL.md` | The instructions Claude follows |
| `TRACE.md` | The trace format and the rules `check` enforces |
| `engine/template.html` | The 3D engine. Tuning constants (`LAYOUT`, `TIMING`, `LABELS`) are at the top |
| `engine/trace-model.js` | The one reading of a trace, shared by the page and the script |
| `engine/theme.css` | Colours and fonts for light and dark. Edit it to match your product |
| `scripts/walkthrough.mjs` | The command-line script |
| `gallery/` | The example trace and the migration it is checked against |

## Theming

The page takes every colour from the CSS custom properties in `engine/theme.css`: backgrounds, text, borders, one
accent and five hues (green, red, blue, purple, orange) for the kinds of events. Colours that the 3D scene reads must
be six-digit hex. Rebuild a walkthrough to pick up a new theme.

## Embedding in an app

Inside a WebView that exposes `window.ReactNativeWebView.postMessage`, the page posts its comments to the host instead
of keeping them in the browser:

- `{type: 'walkthrough-ready', page}` when it opens
- `{type: 'walkthrough-comments', page, comments}` whenever the comments change
- `{type: 'walkthrough-send', page, comments}` when the reader presses Send
- `{type: 'open-file', path, line}` from the code drawer's Open in editor button, shown when the host sets
  `window.WALKTHROUGH_HOST_OPENS_FILES = true`

A host can restore earlier comments by setting `window.WALKTHROUGH_SAVED_COMMENTS` before the page loads.

## License

MIT. three.js is MIT licensed and is inlined into each built page.
