# The UI harness — letting an agent see the app

## What problem this solves

Reviewing the app used to require a person: launch `pnpm tauri dev`, get the
app into the state you care about, look at it, and describe what you saw. An
agent could read the code and run `pnpm test:run`, but it could not *look* at
the product — so every judgement about whether something works or looks right
had to be relayed by hand, over and over.

The harness boots the **real** frontend — real components, real CSS,
real state machines — in headless Chrome against a fixture backend, and captures
it. The only thing replaced is the Tauri IPC boundary.

## Using it

```bash
pnpm harness &          # dev server on http://127.0.0.1:1425
pnpm harness:capture    # every scenario + every palette command
```

Output lands in `harness/shots/`: one PNG per capture, plus `report.md` (a
digest meant to be read directly) and `report.json` (the same data structured).
The runner exits non-zero if anything crashed, never settled, or asked for a
Tauri command with no fixture — so it gates CI as well as feeding a review.

```bash
node scripts/harness-capture.mjs                # scenarios only
node scripts/harness-capture.mjs --commands     # palette sweep only
node scripts/harness-capture.mjs hosting-       # filter by id prefix
node scripts/harness-capture.mjs --out /tmp/a   # capture somewhere else
node scripts/harness-capture.mjs --all --theme light   # force light (or dark / system)
```

A full run owns the output directory and clears it, so nothing stale can be
mistaken for current. A **filtered** run does not: it overwrites only what it
captures, leaves the rest of the directory alone, and stamps `report.md` with a
"Partial run" banner naming the filter. Otherwise re-capturing one scenario
would delete the set a reviewer is halfway through, and the report replacing
theirs would describe four files while the directory quietly held two runs at
once.

Interactively, open `http://127.0.0.1:1425/harness.html?scenario=<id>`. A
switcher at the bottom lists every scenario and states what the screen is
supposed to look like.

The plain dev server (`pnpm dev`, which is what the app's preview pane runs
when this repo is opened as a project) sends `/` here too whenever there is no
Tauri shell, carrying the query string along, so the preview opens on the
harness instead of crashing on `window.__TAURI_INTERNALS__`
(`devHarnessRedirectPlugin` in `vite.config.ts`; dev server only, never a
build, and `pnpm tauri dev` is unaffected).

Useful query parameters:

| Parameter | Effect |
| --- | --- |
| `scenario=<id>` | Which fixture set to load |
| `command=<palette id>` | Run one registered command once the app has settled |
| `project=<path>` | Open a workspace instead of the dashboard |
| `chrome=off` | Hide the harness's own switcher, for a clean capture |
| `freeze=off` | Re-enable animation, for watching a transition by hand |

### It never leaves Chrome running

The capture script (and the phone's `pnpm qa:web`) start headless Chrome
through `scripts/headless-chrome.mjs`, and a stray one is not just memory:
macOS hands links the user clicks to a *running* Chrome, headless or not,
and a leftover one swallowed the app's real sign-in pages that way. So
every browser these tools start:

- has its own profile under `TMPDIR` (`shipstudio-cdp-<tool>-…`; qa:web's is
  `qa-web-…/shipstudio-cdp-qa-web-chrome`), never your Chrome's;
- runs in its own process group, and the group is killed on normal exit,
  on an error (uncaught or unhandled), on SIGINT/SIGTERM/SIGHUP, and after
  a ceiling (`HARNESS_MAX_MS`, default 45 min; `QA_MAX_MS` / `--max-ms`,
  default 30 min), which also fails the run (exit 124);
- takes a free debugging port, never adopting one that already answers;
- is preceded by a sweep: an orphaned headless Chrome carrying this tool's
  profile marker (or the fixed profile older versions used) is killed at
  startup. A browser you opened, or a live run's, never matches
  (`orphanPids`, tested in `scripts/headless-chrome.test.mjs`).

Only SIGKILL of the script itself can still leave one, and the next run's
sweep closes it.

The capture script speaks the Chrome DevTools Protocol over Node's built-in
`WebSocket` and `fetch`. It has no npm dependencies on purpose — Playwright
would add a second browser download and a build step for roughly this much code.

## Two sources of coverage

**Scenarios** (`src/harness/scenarios/`) are hand-written states that are slow or
awkward to reach for real: an empty account, a fresh machine, 24 projects,
hostile project names, merge conflicts, a failed deploy, an expired credential.
Each carries a `looksRightWhen` caption naming what a reviewer should check, and
that caption is reproduced in `report.md`.

**The palette sweep** (`--commands`) runs every action in the Cmd+K registry, one
page load each. `CLAUDE.md` makes palette registration mandatory for every
user-facing feature, which turns the registry into the app's own inventory of
what a user can do — so this mode tracks the app automatically instead of
drifting from a hand-maintained list of screens. A feature that skips the
palette rule shows up as a coverage gap rather than quietly going unseen.

Commands are enumerated separately in the home and project contexts, because the
palette gates on where you are. Non-visual and navigational commands are skipped
via `SKIP_COMMANDS` in the runner, and every skip is listed in the report so the
list cannot quietly hide a broken feature.

## Provenance: which tree did these screenshots come from?

The capture runner refuses to screenshot a harness that is serving a different
checkout, and every report records the checkout path and HEAD it came from.

This exists because of a real failure. The runner originally checked only that
*something* answered on the harness port. On a machine running several
worktrees — four agent sessions and five worktrees, on the day this was
written — a capture attached to a neighbour's harness, screenshotted their
tree, and wrote seventy-one green checkmarks plus a report captioned with
*this* checkout's scenario names. Real images, wrong tree, no warning. Someone
was one screenshot away from reporting ten deployment states verified against a
build that did not contain the feature.

That is worse than any bug the harness was built to catch, because every other
failure here is loud: a missing fixture badges red, a crash fails the run, an
unsettled frame is marked unstable. This one wrote ✓.

So the harness now serves `/__harness/identity` (absolute repo root + git HEAD)
and the runner compares it against the directory it was invoked from, aborting
with both paths named. Two shapes of failure are caught: a server that cannot
answer the endpoint at all (stale, or unrelated), and one that answers with a
different root.

The check runs before **every** capture, not once at startup. `strictPort`
frees the port the moment a harness dies, so a server can be replaced partway
through a run — and when that happened, `ready` and `stable` both reported
healthy for pages serving a different product entirely. Those signals describe
the page that answered; neither can tell you it was the wrong page. If the root
or HEAD changes mid-run the sweep aborts and names the scenario it stopped at,
so captures taken before that point stay usable.

To run harnesses from several worktrees at once, give each its own port and
its own `TMPDIR` (the capture script keeps its Chrome profile there, so two
captures sharing one fight over it), the same in both shells:

```bash
export SHIPSTUDIO_HARNESS_PORT=1426 TMPDIR=$(mktemp -d)
pnpm harness &
node scripts/harness-capture.mjs --all
```

`strictPort` is deliberately still on: a harness that silently moved to another
port would reintroduce exactly the ambiguity this section is about.

## A scenario must prove its subject is on screen

A scenario declares `requires: '<selector>'`, and the capture fails if nothing
matches it.

A scenario is a claim about a surface. When that surface stops rendering — the
feature is not on this branch, a component was renamed, the click that opens a
popover silently stopped working, the capture attached to the wrong tree — the
run still produces a clean screenshot of *something*, captioned with this
scenario's name, and nothing says the subject is missing. Every hosting
scenario requires `.publish-dropdown-menu`, so a popover that fails to open is
a failure rather than a tidy picture of the workspace labelled "deployed and
openable".

This is the general form of a lesson that cost two sessions an evening: a
fixture written before or after its subject exists has an expiry date, and
nothing in a repo marks it. `requires` marks it.

Adding it found two of this repo's own scenarios reviewing nothing: `conflicts`
and `prs-open` carried populated fixtures but never navigated to the surface
they describe, so both were photographing the Preview tab. Both now reach their
subject and assert it.

### Edges that must line up

`sameColumn: ['<selector>', '<selector>@content', …]` measures each element's
left and right edges (`@content`: inside its padding and border) and fails the
capture if any two differ by more than 1px. The report's "One column" section
lists the numbers. The `agents-column-*` scenarios use it to hold the chat
header's content, the messages, the bars and the composer to one column.

## Fixtures that fail

A scenario's `commands` may hold a function, and a function that throws rejects
the call — `rejectsWith('…')` from `src/harness/reject.ts`. The same module has
`neverAnswers()` for a call that does not come back, which is the only way to
photograph a state that exists *while* a command is in flight ("Saving…",
"Loading your Vercel projects…") — a fixture that resolves has left that state
before the page settles.

This matters more than it sounds. Several of this app's surfaces are only
reachable through a failed call, so a fixture layer that can only resolve
confines the harness to every feature's happy path. The merge-conflict panel is
the clearest case: nothing opens it on success. It appears when `pull_and_merge`
rejects with a message containing `MERGE_CONFLICT:`, which is what the
`conflicts` scenario now does.

Worth knowing while writing such a scenario: `branch.resolveConflicts` in the
Cmd+K palette **cannot** open that panel. Its `when` predicate reads
`hasConflicts`, which `WorkspaceView.tsx:845` wires to `showConflictResolution`
— the flag that means the panel is already visible. The command therefore only
appears once you no longer need it, and its handler then re-sets a flag that is
already true. That is a product bug, reported separately; it is recorded here
so nobody spends an afternoon assuming their fixture is at fault.

## Surfaces more than one click in

`openSelector` reaches a popover in one click. A scenario that needs more says
so with `steps`, run in order after it:

```ts
steps: [
  { click: '.hosting-row-action button' },              // open the modal
  { fill: '.connect-modal-field input', value: 'tok' }, // type a token
  { click: '.connect-modal-actions button:last-of-type' },
]
```

Each step waits for its selector before acting, so a step that depends on the
previous one's render is not a race. `fill` writes through React's own value
setter and dispatches `input`: assigning `el.value` updates the DOM and leaves
React's state alone, which photographs a filled field above a still-disabled
Save button — a screen the app cannot actually produce.

**A step that never finds its control fails the capture**, and the sequence
stops there rather than clicking whatever happens to match on the wrong screen.
This is separate from `requires` on purpose: `requires` catches the *first*
step, and cannot catch a later one, because by then the surface it asserts is
already on screen. A token that never got typed still yields a perfectly good
picture of the modal.

Without this the whole hosting connect flow was unreachable — its modal opens
from a button inside the push popover — which is how it came to be the first
screen a new user touches with no scenario at all.

## Text being cut off

`report.md` lists every visible element whose content is wider than its box
(`text-overflow: ellipsis` or a line clamp, with `scrollWidth > clientWidth`),
per capture.

This is reported, never failed — plenty of truncation is deliberate. It exists
because truncation is technically visible in a screenshot and practically
invisible to a reviewer: a sentence clipped in a 184px column ends in a few
pixels of "…", and it is entirely possible to read a set of captures twice,
conclude they pass, and have missed that every status line lost its informative
half. That is a real account of what happened, not a hypothetical. The list
turns "look carefully" into something the runner can point at.

Check what got cut, not just that something did.

## Accessibility

`pnpm check:a11y` (`scripts/harness-a11y.mjs`) runs axe-core over every
scenario, in light and dark, with Reduce Motion emulated, and writes
`harness/a11y/report.md` (rules by count) and `report.json` (every node).
Same harness, its own Chrome; give it its own port and `TMPDIR` as above.

- **Fails** on a WCAG 2.1 A/AA violation, or a loop still running under
  Reduce Motion (`motion-reduced`, ours: base.css's floor stops every loop but
  a spinner and `data-motion="essential"`), beyond `scripts/a11y-baseline.json`.
  The baseline is per scenario, theme and rule, so a new violation anywhere
  fails while the known ones are worked down. `--update-baseline` after a fix
  shrinks it; it never grows unless that flag is passed on purpose.
- **Reported only:** best-practice rules (one `h1`, one `main`, heading order).
- `node scripts/harness-a11y.mjs agents-` scans one prefix; `--theme dark` one theme.
- A page that doesn't settle with several tabs open (a busy machine) is read
  again alone; one that never settles fails the run, since it wasn't read.
  `HARNESS_A11Y_TABS` sets the tabs (default 4).
- CI runs it as its own job and keeps the report as an artifact.

The fast half is `src/a11y.test.tsx`: axe in jsdom over the primitives and the
surfaces built from them (names, roles, states), with every `pnpm test:run`.
jsdom has no layout, so contrast is the harness scan's alone.

## The one rule that makes it trustworthy

**A command with no fixture is never given a plausible default.**

It is recorded, returned as `undefined`, listed in `window.__harness.unhandled()`,
shown as a red badge in the harness chrome, and reported per-capture. A fake
backend that answers everything with `[]` and `true` produces screenshots that
look correct and are meaningless — the exact "never assume data" failure that
the hosting rewrite exists to fix.

So a capture that reports unmocked commands is **incomplete, not passing**, and
its screenshot must not be used as evidence.

An empty array is a legitimate fixture: "nothing configured yet" is a real
backend answer. An invented value is not. That is the line.

## Adding a scenario

```ts
{
  id: 'branches-many',
  title: 'Branches — a busy repo',
  looksRightWhen: 'Long branch names truncate rather than overflow.',
  project: WORKSPACE_PROJECT,                    // open a workspace
  openSelector: '.source-control-push-button',   // clicked once settled
  clipSelector: '.publish-dropdown-menu',        // capture just this element
  storage: { 'shipstudio.onboardingMode': 'classic' },
  commands: { ...workspaceCommands, list_branches: [...] },
}
```

Register it in `src/harness/scenarios/index.ts`.

Every capture starts with the Chief's phone offer answered ("later"), since on
a fresh install it shows under any Chief reply; a scenario about the offer sets
`phoneOffer: true`. Copying always succeeds at once (the clipboard is stubbed:
in a shared browser only the focused tab may write) and "Copied" holds for the
capture instead of resetting after 2s.

Fixture shapes must be copied from the `invoke<...>` type at the real call site,
**including its snake_case/camelCase inconsistency** — the backend is not
uniform about casing, and a fixture that tidies it up tests a response the app
never receives. (`get_conflict_info` returns snake_case; `get_full_setup_status`
returns camelCase. Both are correct.)

Fixture layering:

| Layer | Contents |
| --- | --- |
| `base.ts` | A healthy, fully set-up machine; everything reachable from anywhere |
| `workspace.ts` | What opening a project asks for |
| `app.ts` | Dashboard and onboarding scenarios |
| `features.ts` | Populated branches, PRs, conflicts |
| `hosting.ts` | The ten push-popover deployment states |
| `hostingConnect.ts` | The connect flow: the token modal and the link picker |

Put a fixture in `base.ts` if the surface opens from the dashboard *and* from a
project — Help, Skills and MCP all do, and a fixture that exists only in the
workspace layer white-screens the dashboard path.

Use `clipSelector` for popovers and modals: the harness has no dev server and no
PTY, so the surrounding workspace shows a permanent "Starting dev server…"
spinner and an idle agent pane. Clipping keeps those artifacts out of frame.

## Measuring performance

Screenshots say what the Agents view looks like; `scripts/perf-agents.mjs` says
what it costs. It drives the `agents-stress` scenario — 40 agents, a 2,000-line
Chief of Staff chat served in 150-line pages exactly as `agents_messages`
serves them (markdown, code, result cards with 60-step timelines, approvals,
copy cards, images; a timeline's steps left out and read by `agents_turn_work`
when it opens, as `lazyWork` asks) — against a **production** React build,
because the dev server's development React measures React rather than the app.

```bash
node scripts/perf-agents.mjs --build                 # build, serve on 1805, measure everything
node scripts/perf-agents.mjs --build open,stream     # some phases only
node scripts/perf-agents.mjs --build --trace         # plus a main-thread breakdown per phase
INVAL=1 node scripts/perf-agents.mjs --build stream --trace   # and what invalidated style, most often first
node scripts/perf-agents.mjs --build --profile       # plus .cpuprofile files
node scripts/perf-agents.mjs --build --css "<rules>" # try a CSS change without rebuilding
```

`--build` runs `vite build --config vite.harness.config.ts` (unminified, into
the ignored `harness/perf-build/`) and serves it with `vite preview`; without
it the script measures whatever is already on `--port`. Chrome gets its own
profile and `--cdp` port (default 9711). Results land in `--out` (default
`$TMPDIR/perf-agents`) as JSON, and the run ends with the targets:

| Phase | What it does | Target |
| --- | --- | --- |
| `open` | All 2,000 lines loaded, switch to another agent and back | open < 100 ms, no long task > 50 ms |
| `background` | 10 status events/s for six other agents, chat open | `AgentChat` never re-renders |
| `openEvents` | The same plus the open agent's own, a new line every 5 s | < 10% main thread |
| `stream` | A 3.5 KB reply as 235 drafts, one per 40 ms | < 15% main thread |
| `reopened` | `openEvents` and `stream` again after reopening the chat | as above |
| `idle` | Six agents left "working", nothing else happening | < 3% main thread |

A sibling or descendant `:has()` in the chat's CSS is a measured cost, not a
style preference: `:has(+ .agent-chat__row--card)` made each streamed draft
restyle ~300 elements (11% of the main thread). Say what a line needs as a
`data-` attribute set in React (`data-actions`, `data-next` from
`useNextLine`) and select on that.

Long chats: `--lines 5000` serves a chat that long (the scenario reads
`?lines=`), and five more phases, not in `all`, measure what a long chat costs:

| Phase | What it does |
| --- | --- |
| `cold` | Page load to the chat's first rows; heap and DOM size |
| `scroll` | 120 px a frame up through every line (paging in), then down; frame times, long tasks; heap and DOM after, and 20 s after landing back on the newest line |
| `typing` | 70 keys into the composer, newest page and all lines mounted: main-thread ms per key, `AgentChat` renders |
| `arrive` | A reply with a timeline lands, five times: ms to on screen, what re-rendered |

```bash
node scripts/perf-agents.mjs --build --lines 5000 cold,scroll,typing,arrive,open
```

Two more, also not in `all`, cover moving around the view:

| Phase | What it does |
| --- | --- |
| `switch` | Opens 18 agents in turn from the sidebar, twice: ms from click to the chat on screen, first visit (its pages read) and again |
| `usage` | Opens the Usage view from the sidebar's usage row four times, then sits on it for 15 s |

`--ipc-ms <n>` makes every command answer `n` ms late (the harness's
`?ipcMs=`), standing in for the Mac's round trip. With instant answers, reads
made one after another that could have overlapped cost nothing; with a round
trip they show up in `switch` and `cold` (`--ipc-ms 15 switch,cold`).

Scrolling, here and in `open`'s set-up, dispatches a `wheel` before moving the
scroll: the chat follows the bottom unless the reader moved it. The phone's
counterpart is `pnpm qa:web --phases perf` (docs/mobile.md).

`openEvents` and `stream` scroll through all 2,000 lines first, so every one
of them is mounted: the worst case. A reopened chat mounts only its newest
lines (more come in as you scroll up), which is what `reopened` measures.

Render counts come from a stand-in React DevTools hook the script installs
before the page loads; CPU is measured with counting off. Main-thread share is
`Performance.getMetrics` task time over wall time. The page-side driver is
`window.__stress` (`start({ rate, open })`, `stop()`, `stream()`, `counts`),
present only on the `agents-stress` page.

Chrome is not WKWebView, so read the numbers as relative. Two known gaps:
Chrome composites `filter` animations and WebKit does not, and Chrome needs
no help to anchor scrolling while WebKit does.

## Reproducibility

A screenshot you cannot diff is not much use, so the harness works at being
deterministic:

- **Storage is wiped** before any app module reads it (`resetStorage.ts`),
  because captures share one Chrome profile and a preference written by an
  earlier capture would silently change a later one.
- **Motion is frozen** (`freeze.css`): animations, transitions, the xterm cursor
  and OverlayScrollbars thumbs.
- **External DNS is blocked**, so components that fetch the real internet (the
  GitHub contributions calendar) cannot make a run depend on the network.
- **Readiness is IPC quiescence**, not a fixed delay — the app has stopped
  asking the backend for things.
- **Each capture shoots until two consecutive frames agree**, and records
  `stable` in the report if it never settled.

About 80% of captures are byte-identical across runs. The rest vary in genuinely
async regions — terminal output, and the workspace panel toggles, which settle
open or closed differently between identical loads. Treat a byte difference
between two runs as a prompt to look at the image, not as a regression by
itself.

## What it cannot tell you

- **Nothing about Rust.** Backend logic, path validation and the git/provider
  adapters are not exercised; those have their own `cargo test` suites.
- **Chrome, not WebKit.** The app ships in a WKWebView. WebKit-specific
  layout bugs will not appear here — the CSP/terminal-font gotcha in
  `CLAUDE.md` is the standing example of a class of bug this cannot catch.
- **No PTY, no dev server, no network.**
- It proves the UI renders a given backend answer correctly. It does not prove
  that any provider or backend ever sends that answer.

## How an agent finds this

The entry point is the **"Looking at the UI" section of `CLAUDE.md`**, which is
tracked and loaded for every agent working in this repo, plus the pointer in
`CONTRIBUTING.md` and this document.

`.claude/skills/ui-harness/SKILL.md` is tracked too, so an agent that reads
skills finds it without being told. That required narrowing `.gitignore` from
`.claude/` to `.claude/*` with a `!.claude/skills/` exception — local state
(`settings.local.json`, the worktrees) stays out of the repo, instructions for
whoever works here next do not. A skill that lives on one machine is not
documentation.

## Files

| Path | Role |
| --- | --- |
| `harness.html`, `vite.harness.config.ts` | Separate entry so nothing leaks into a shipped build |
| `src/harness/main.tsx` | Installs the fake backend, renders the real `<App>`, settles, signals `__harnessReady` |
| `src/harness/resetStorage.ts` | Wipes/seeds storage before app modules load |
| `src/harness/fakeBackend.ts` | `mockIPC` router + IPC-quiescence signal |
| `src/harness/unhandled.ts` | The never-assume-data guard |
| `src/harness/commandBridge.ts` | Reads and runs the Cmd+K registry |
| `src/harness/freeze.css` | Capture determinism |
| `src/harness/scenarios/` | The fixture layers above |
| `src/harness/stubs/` | Inert `tauri-pty`, screenshots, updater |
| `scripts/harness-capture.mjs` | Headless capture, identity guard, `report.md`, `report.json` |
| `scripts/perf-agents.mjs`, `src/harness/scenarios/agentsStress.ts` | The Agents perf fixture, its event driver and the measurements (above) |
| `.claude/skills/ui-harness/SKILL.md` | So an agent discovers this without being told |
