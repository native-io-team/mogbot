#!/usr/bin/env node
/**
 * Capture Ship Studio's UI so an agent can review it without a human driving
 * the app.
 *
 * Two modes, both writing PNGs plus a `report.md` digest and `report.json`:
 *
 *   scenarios  Hand-written states that are hard or slow to reach for real —
 *              an empty account, a fresh machine, a failed deploy, an expired
 *              token. Each carries a `looksRightWhen` caption saying what a
 *              reviewer is meant to check.
 *
 *   commands   Every action registered in the Cmd+K palette, run one per page
 *              load. `CLAUDE.md` requires each user-facing feature to register
 *              there, which makes the registry the app's own inventory — so
 *              this mode tracks the app automatically instead of drifting from
 *              a hand-written screen list.
 *
 * Dependency-free on purpose: it speaks the Chrome DevTools Protocol over
 * Node's built-in WebSocket and fetch. Playwright would add a second browser
 * download and a build step for roughly this much code.
 *
 * Usage:
 *   pnpm harness                              # in another shell, first
 *   node scripts/harness-capture.mjs          # scenarios
 *   node scripts/harness-capture.mjs --commands
 *   node scripts/harness-capture.mjs --all
 *   node scripts/harness-capture.mjs hosting- # filter by id prefix
 *   node scripts/harness-capture.mjs --out /tmp/shots
 *   node scripts/harness-capture.mjs --all --theme light
 *
 * Exits non-zero when anything crashed, never settled, or left Tauri commands
 * unmocked — so it gates CI as well as feeding a review.
 */

import { mkdir, writeFile, rm } from 'node:fs/promises';
import { CHROME, launchChrome } from './headless-chrome.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const HARNESS_PORT = Number(process.env.SHIPSTUDIO_HARNESS_PORT ?? 1425);
const HARNESS_ORIGIN = `http://127.0.0.1:${HARNESS_PORT}`;
// Preferred, overridable; a taken port is skipped, never adopted (see
// headless-chrome.mjs), so harnesses in two worktrees can capture at once.
const BASE_CDP_PORT = Number(process.env.HARNESS_CDP_PORT ?? 9333);
/** The port the browser this run started actually got. */
let CDP_PORT = BASE_CDP_PORT;
// A run that outlives this is hung: Chrome is closed and the run fails.
const MAX_MS = Number(process.env.HARNESS_MAX_MS ?? 45 * 60 * 1000);
/** The longest one DevTools call may take before its capture is failed. */
const SEND_TIMEOUT_MS = 60_000;
// `HARNESS_WIDTH` / `HARNESS_HEIGHT` capture at another window size (e.g. a
// spacing review at 1280 and 1600).
const VIEWPORT = {
  width: Number(process.env.HARNESS_WIDTH ?? 1440),
  height: Number(process.env.HARNESS_HEIGHT ?? 900),
};

/**
 * Commands that are noise in a visual sweep: they navigate away from the thing
 * under review, or they have no UI at all. Skipped by id or prefix, and every
 * skip is listed in the report so this list can't quietly hide a broken
 * feature.
 */
const SKIP_COMMANDS = [
  'project.goto.', // opens another project; covered by the workspace scenarios
  'spotify.', // controls a third-party widget, nothing of ours to look at
  'settings.checkUpdates', // hits the updater, which is stubbed inert
  'nav.home', // just returns to the dashboard scenario
];

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const outIdx = args.indexOf('--out');
const outValueIdx = outIdx === -1 ? -1 : outIdx + 1;
const outDir = path.resolve(outIdx === -1 ? 'harness/shots' : args[outValueIdx]);
const themeValueIdx = args.includes('--theme') ? args.indexOf('--theme') + 1 : -1;
const filter =
  args.filter((a, i) => !a.startsWith('--') && i !== outValueIdx && i !== themeValueIdx)[0] ?? '';
const wantCommands = flag('--commands') || flag('--all');
// `--theme light|dark|system` forces the colour theme for every capture
// (src/harness/resetStorage.ts reads it). Unforced captures are dark.
const theme = themeValueIdx === -1 ? null : args[themeValueIdx];
if (theme !== null && !['light', 'dark', 'system'].includes(theme)) {
  console.error(`--theme must be light, dark or system (got ${theme ?? 'nothing'})`);
  process.exit(2);
}
const THEME_QS = theme ? `&theme=${theme}` : '';
const wantScenarios = !flag('--commands') || flag('--all');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (buf) => createHash('sha1').update(buf).digest('hex').slice(0, 12);

/**
 * Confirm the harness on the port is serving THIS checkout.
 *
 * "Something answers on 1425" is not "my harness is up". Several worktrees live
 * on this machine, `strictPort` means only one harness can hold the port, and a
 * capture that attaches to a neighbour's server produces a full set of
 * screenshots labelled with this checkout's scenario names — real images, wrong
 * tree, no warning. Refusing to guess is the whole point of the tool, so it
 * refuses here too.
 */
async function fetchIdentity() {
  const res = await fetch(`${HARNESS_ORIGIN}/__harness/identity`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Re-check between captures.
 *
 * Checking once at startup is not enough: `strictPort` frees the port the
 * instant a harness dies, so a server can be replaced *mid-run* and every
 * capture after that point silently belongs to another tree. That is not
 * hypothetical — it happened, and `ready` and `stable` both agreed with each
 * other about a page serving a different product, because those signals only
 * describe the page that answered, never which page ought to have.
 */
async function assertStillSameCheckout(expected, label) {
  let identity;
  try {
    identity = await fetchIdentity();
  } catch (e) {
    throw new Error(
      `The harness stopped answering /__harness/identity partway through ` +
        `(at "${label}": ${e.message}). Captures before this point are fine; ` +
        `anything after would be of whatever took the port. Aborting.`
    );
  }
  if (path.resolve(identity.root) !== path.resolve(expected.root)) {
    throw new Error(
      `The harness changed underneath this run (at "${label}").\n` +
        `  started against : ${expected.root}\n` +
        `  now serving     : ${identity.root}\n` +
        `A server was replaced mid-run. Aborting rather than captioning ` +
        `another tree's screenshots with this one's scenario names.`
    );
  }
  if (identity.head !== expected.head) {
    throw new Error(
      `The harness's HEAD moved during this run (at "${label}"): ` +
        `${expected.head.slice(0, 12)} -> ${identity.head.slice(0, 12)}. ` +
        `Half these captures would be of a different commit. Aborting.`
    );
  }
}

async function assertHarnessIsThisCheckout() {
  const expected = process.cwd();
  let identity;
  try {
    identity = await fetchIdentity();
  } catch (e) {
    throw new Error(
      `Something is listening on ${HARNESS_ORIGIN} but it does not answer ` +
        `/__harness/identity (${e.message}).\n` +
        `That is either a stale harness from before this check existed, or an ` +
        `unrelated server. Restart the harness in this checkout, or set ` +
        `SHIPSTUDIO_HARNESS_PORT to a free port in both shells.`
    );
  }

  if (path.resolve(identity.root) !== path.resolve(expected)) {
    throw new Error(
      `The harness on ${HARNESS_ORIGIN} is serving a different checkout.\n` +
        `  it is serving : ${identity.root}\n` +
        `  you are in    : ${expected}\n` +
        `Capturing anyway would screenshot that tree and label the images with ` +
        `this one's scenarios. Stop that harness, or run both with different ` +
        `SHIPSTUDIO_HARNESS_PORT values.`
    );
  }
  return identity;
}

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${url}`);
    await sleep(250);
  }
}

/** Minimal CDP session over one page target. */
class Page {
  #ws;
  #id = 0;
  #pending = new Map();
  console = [];

  static async attach(wsUrl) {
    const page = new Page();
    page.#ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      page.#ws.addEventListener('open', resolve, { once: true });
      page.#ws.addEventListener('error', reject, { once: true });
    });
    page.#ws.addEventListener('message', (ev) => page.#onMessage(String(ev.data)));
    await page.send('Runtime.enable');
    return page;
  }

  #onMessage(raw) {
    const msg = JSON.parse(raw);
    if (msg.id && this.#pending.has(msg.id)) {
      const { resolve, reject } = this.#pending.get(msg.id);
      this.#pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      return;
    }
    // A screen can look perfectly fine and still throw on every render, so
    // console errors are findings rather than noise.
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      this.console.push({ level: 'exception', text: d.exception?.description ?? d.text });
    }
    if (
      msg.method === 'Runtime.consoleAPICalled' &&
      ['error', 'warning'].includes(msg.params.type)
    ) {
      this.console.push({
        level: msg.params.type,
        text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '),
      });
    }
  }

  send(method, params = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      // Never wait forever: an evaluate whose page reloaded under it (Vite
      // reloading after an edit) can go unanswered, and both of a night's
      // full runs sat on one capture for twenty minutes. A late answer
      // fails that capture instead of freezing the run.
      const timer = setTimeout(() => {
        if (!this.#pending.delete(id)) return;
        reject(new Error(`${method} got no answer in ${SEND_TIMEOUT_MS / 1000}s`));
      }, SEND_TIMEOUT_MS);
      this.#pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return res.result.value;
  }

  close() {
    this.#ws.close();
  }
}

async function waitFor(page, expression, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await page.eval(`!!(${expression})`).catch(() => false)) return true;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(150);
  }
}

async function newPage(url, viewport = VIEWPORT) {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
  });
  const target = await res.json();
  const page = await Page.attach(target.webSocketDebuggerUrl);
  // So a Copy button can reach its "Copied" state instead of a denied write.
  await page
    .send('Browser.grantPermissions', {
      origin: HARNESS_ORIGIN,
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    })
    .catch(() => {});
  // A scenario's own window size (e.g. below the compact breakpoint). The app
  // reads its width on load, so the page is reloaded at the new size.
  if (viewport !== VIEWPORT) {
    await page.send('Emulation.setDeviceMetricsOverride', {
      ...viewport,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await page.send('Page.reload', {});
  }
  return { page, targetId: target.id };
}

const closeTarget = (id) => fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${id}`).catch(() => {});

/**
 * Load one harness URL, wait for it to settle, capture it, and report what the
 * page knows about itself.
 */
/**
 * Elements whose text is being cut off.
 *
 * Truncation is technically visible in a screenshot and practically invisible
 * to a reviewer: a sentence clipped at 184px ends in a "…" a few pixels wide,
 * and it is entirely possible to read a set of captures twice, conclude they
 * pass, and have missed that every status line lost its informative half.
 * Listing them turns "look carefully" into something the runner can point at.
 *
 * Reported, never failed — plenty of truncation is deliberate. Credit to the
 * session that hit this the hard way and proposed the check.
 */
const CLIPPED_TEXT_PROBE = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('*')) {
    if (out.length >= 25) break;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const ellipsis = cs.textOverflow === 'ellipsis';
    const clampedLines = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    if (!ellipsis && !clampedLines) continue;
    const overflowsX = el.scrollWidth > el.clientWidth + 1;
    const overflowsY = clampedLines && el.scrollHeight > el.clientHeight + 1;
    if (!overflowsX && !overflowsY) continue;
    const text = (el.textContent || '').trim().replace(/\\s+/g, ' ');
    if (!text) continue;
    out.push({
      text: text.slice(0, 120),
      chars: text.length,
      shownPx: Math.round(el.clientWidth),
      neededPx: Math.round(el.scrollWidth),
      where: el.className && typeof el.className === 'string'
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
        : el.tagName.toLowerCase(),
    });
  }
  return JSON.stringify(out);
})()`;

async function capture({
  url,
  file,
  clipSelector,
  openSelector,
  identity,
  label,
  requires,
  sameColumn,
  pointAt,
  viewport,
}) {
  // `HARNESS_FORCE_WIDTH` re-captures every scenario at that width (a narrow
  // pass), keeping a scenario's own height, so a fixed 1280 doesn't win.
  const forced = process.env.HARNESS_FORCE_WIDTH
    ? { ...(viewport ?? VIEWPORT), width: Number(process.env.HARNESS_FORCE_WIDTH) }
    : viewport;
  const { page, targetId } = await newPage(url, forced);
  try {
    const ready = await waitFor(page, 'window.__harnessReady', 25_000, `${file} to settle`)
      .then(() => true)
      .catch(() => false);

    const state = JSON.parse(
      await page.eval(`JSON.stringify({
        unmocked: (window.__harness?.unhandled() ?? []).map(u => u.cmd),
        commandMissing: !!window.__harness?.commandMissing,
        steps: window.__harness?.steps ?? [],
        crashed: document.body.innerText.includes('Something went wrong')
      })`)
    );

    // A scripted step whose control never appeared leaves the page one screen
    // short of the state the scenario is named after. `requires` catches the
    // first step; it does not catch a later one, because the surface it asserts
    // is already on screen by then — a token that never got typed still shows a
    // perfectly good picture of the modal.
    state.stepMissed = state.steps.some((s) => s.startsWith('never appeared'));

    let clip;
    let missingClip;
    // A menu opened from a trigger below the fold renders off-screen: the
    // harness clicks the trigger without scrolling to it, and a portalled,
    // position: fixed menu does not move when scrolled. The clip below then
    // photographs an empty rectangle. Re-open it with the trigger in view,
    // as a person would, before measuring.
    if (clipSelector && openSelector) {
      const reopened = await page.eval(`(async () => {
        const menu = document.querySelector(${JSON.stringify(clipSelector)});
        const opener = document.querySelector(${JSON.stringify(openSelector)});
        if (!menu || !opener) return false;
        const r = menu.getBoundingClientRect();
        if (r.top >= 0 && r.bottom <= innerHeight) return false;
        opener.click();
        await new Promise((res) => setTimeout(res, 150));
        opener.scrollIntoView({ block: 'center', inline: 'nearest' });
        await new Promise((res) => setTimeout(res, 150));
        opener.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1 }));
        await new Promise((res) => setTimeout(res, 300));
        return true;
      })()`);
      if (reopened === 'true' || reopened === true) await sleep(200);
    }
    if (clipSelector) {
      // Scroll it into view before measuring. `captureBeyondViewport` is off
      // below, so a clip rect outside the viewport is photographed as a black
      // rectangle — a clean image of nothing, captioned with the scenario's
      // name, which is exactly the silent wrong answer `requires` exists to
      // prevent. Anything worth clipping to is worth scrolling to first.
      const box = await page.eval(`(() => {
        const el = document.querySelector(${JSON.stringify(clipSelector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        const pad = 12;
        return JSON.stringify({
          x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad),
          width: r.width + pad * 2, height: r.height + pad * 2, scale: 1
        });
      })()`);
      if (box) clip = JSON.parse(box);
      else missingClip = clipSelector;
    }

    // The page is settled and about to be photographed: confirm the server
    // still belongs to this checkout before the image is written.
    if (identity) await assertStillSameCheckout(identity, label ?? file);

    const clipped = JSON.parse(await page.eval(CLIPPED_TEXT_PROBE).catch(() => '[]'));

    const column = sameColumn?.length
      ? JSON.parse(await page.eval(columnProbe(sameColumn)).catch(() => '[]'))
      : undefined;
    const misaligned = column ? columnMisaligned(column) : false;

    // HARNESS_MEASURE="sel;sel": print every drawn match's box and a few computed
    // styles in CSS px, to measure a screen against its mock instead of by eye.
    if (process.env.HARNESS_MEASURE) {
      const sels = process.env.HARNESS_MEASURE.split(';').filter(Boolean);
      const probe = `JSON.stringify(${JSON.stringify(sels)}.map((sel) => [...document.querySelectorAll(sel)].slice(0, 8).map((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); const n = (v) => Math.round(v * 100) / 100; return { sel, x: n(r.left), y: n(r.top), w: n(r.width), h: n(r.height), fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, color: cs.color, bg: cs.backgroundColor, radius: cs.borderRadius, pad: cs.padding, gap: cs.gap, text: (el.textContent || '').slice(0, 90) }; })))`;
      console.log(`measure ${label ?? file}: ${await page.eval(probe).catch((e) => String(e))}`);
    }

    // The scenario's subject must actually be on screen. Without this a
    // scenario whose surface has vanished still yields a clean screenshot of
    // whatever else was rendered, under this scenario's name.
    const missingRequired = requires
      ? !(await page
          // Drawn, not merely in the DOM: a surface hidden by a stylesheet
          // (New agent's form while it describes) is not on screen.
          .eval(
            `(() => { const drawn = (e) => e.getClientRects().length > 0 || (getComputedStyle(e).display === 'contents' && [...e.children].some(drawn)); return [...document.querySelectorAll(${JSON.stringify(requires)})].some(drawn); })()`
          )
          .catch(() => false))
      : false;

    // `pointAt`: a real pointer move onto this element (CDP mouseMoved), so its
    // :hover state renders. Synthetic events can't do that.
    if (pointAt) {
      const box = JSON.parse(
        (await page
          .eval(
            `(() => { const el = document.querySelector(${JSON.stringify(pointAt)}); if (!el) return 'null'; const r = el.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`
          )
          .catch(() => 'null')) ?? 'null'
      );
      if (box) {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    // Capture a *stable* frame rather than whichever frame happened to be on
    // screen. Polling hooks re-render on their own schedule, so a single shot
    // catches a transient state roughly one time in six and two runs of the
    // same scenario then disagree for no real reason. Shooting until two
    // consecutive frames match is what makes a screenshot diffable.
    const shoot = async () => {
      const s = await page.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
        ...(clip ? { clip } : {}),
      });
      return Buffer.from(s.data, 'base64');
    };

    let buf = await shoot();
    let stable = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      await sleep(250);
      const next = await shoot();
      if (hash(next) === hash(buf)) {
        stable = true;
        break;
      }
      buf = next;
    }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buf);

    return {
      file: path.relative(process.cwd(), file),
      ready,
      // False means the screen never stopped changing. The image is still
      // written, but it is a frame from a moving picture — say so rather than
      // letting a reviewer diff it against another run.
      stable,
      ...state,
      ...(missingClip ? { missingClip } : {}),
      imageHash: hash(buf),
      clipped,
      ...(requires ? { requires, missingRequired } : {}),
      ...(column ? { column, misaligned } : {}),
      console: page.console.slice(0, 8),
    };
  } finally {
    page.close();
    await closeTarget(targetId);
  }
}

/**
 * Where each `sameColumn` element's left and right edges fall, in CSS px.
 * `sel@content` is measured inside its padding and border.
 */
const columnProbe = (entries) => `(() => {
  const drawn = (e) => e.getClientRects().length > 0;
  return JSON.stringify(${JSON.stringify(entries)}.map((entry) => {
    const content = entry.endsWith('@content');
    const selector = content ? entry.slice(0, -'@content'.length) : entry;
    const el = [...document.querySelectorAll(selector)].find(drawn);
    if (!el) return { entry, missing: true };
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const inL = content ? parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) : 0;
    const inR = content ? parseFloat(cs.borderRightWidth) + parseFloat(cs.paddingRight) : 0;
    const round = (n) => Math.round(n * 100) / 100;
    return { entry, left: round(r.left + inL), right: round(r.right - inR) };
  }));
})()`;

/** Any edge more than 1px from its fellows, or an element not drawn at all. */
const columnMisaligned = (column) => {
  if (!column.length || column.some((c) => c.missing)) return true;
  const spread = (k) => Math.max(...column.map((c) => c[k])) - Math.min(...column.map((c) => c[k]));
  return spread('left') > 1 || spread('right') > 1;
};

const failed = (r) => r.crashed || !r.ready || r.missingRequired || r.stepMissed || r.misaligned;

const mark = (r) => (failed(r) ? '✗' : r.unmocked.length ? '!' : '✓');

function renderReport({ scenarios, commands, skipped, meta }) {
  const lines = [
    '# Ship Studio UI harness — capture report',
    '',
    `Captured ${new Date().toISOString()} at ${VIEWPORT.width}×${VIEWPORT.height}.`,
    ...(meta.filter
      ? [
          '',
          `> **Partial run** — filtered to ids starting \`${meta.filter}\`. Only the`,
          '> captures listed below were taken. Other images in this directory are',
          '> from an earlier run and may no longer reflect the code. Re-run without',
          '> a filter for a directory that is consistent end to end.',
        ]
      : []),
    '',
    `Checkout: \`${meta.checkout}\``,
    `HEAD: \`${meta.head}\``,
    '',
    'Regenerate: `pnpm harness` in one shell, then `node scripts/harness-capture.mjs --all`.',
    '',
    '`!` means the screen asked for a Tauri command with no fixture. Its',
    'screenshot is incomplete and must not be used as evidence — add the',
    'fixture in `src/harness/scenarios/` first.',
    '',
  ];

  if (scenarios.length) {
    lines.push('## Scenarios', '');
    lines.push('| | id | what to check | image |', '| - | - | - | - |');
    for (const r of scenarios) {
      lines.push(`| ${mark(r)} | \`${r.id}\` | ${r.looksRightWhen ?? ''} | \`${r.file}\` |`);
    }
    lines.push('');
  }

  if (commands.length) {
    lines.push('## Palette commands', '');
    lines.push(
      'One page load per command, run against a settled app. Sourced from the',
      'Cmd+K registry, so this list is whatever the app currently registers.',
      ''
    );
    lines.push('| | command | context | title | image |', '| - | - | - | - | - |');
    for (const r of commands) {
      lines.push(`| ${mark(r)} | \`${r.id}\` | ${r.context} | ${r.title} | \`${r.file}\` |`);
    }
    lines.push('');
    const noChange = commands.filter((r) => r.noVisibleChange);
    if (noChange.length) {
      lines.push(
        '### Produced no visible change',
        '',
        'These rendered identically to the untouched view. Either the command is',
        'non-visual, or it silently did nothing — worth a look either way.',
        '',
        ...noChange.map((r) => `- \`${r.id}\` — ${r.title}`),
        ''
      );
    }
  }

  const withClipped = [...scenarios, ...commands].filter((r) => r.clipped?.length);
  if (withClipped.length) {
    lines.push(
      '## Text being cut off',
      '',
      'Elements whose content is wider than the box drawn for it. Not a',
      'failure — plenty of truncation is deliberate — but a clipped sentence',
      'is a few pixels of "…" in a screenshot and is very easy to read past.',
      'Check that what got cut is not the informative half.',
      ''
    );
    for (const r of withClipped) {
      lines.push(`**\`${r.id}\`**`, '');
      for (const c of r.clipped.slice(0, 8)) {
        lines.push(`- \`${c.where}\` ${c.shownPx}px shown / ${c.neededPx}px needed — "${c.text}"`);
      }
      lines.push('');
    }
  }

  if (skipped.length) {
    lines.push(
      '## Skipped commands',
      '',
      'Excluded by `SKIP_COMMANDS` in `scripts/harness-capture.mjs`.',
      '',
      ...skipped.map((id) => `- \`${id}\``),
      ''
    );
  }

  const measured = scenarios.filter((r) => r.column);
  if (measured.length) {
    lines.push(
      '## One column',
      '',
      'Edges of the elements each scenario says share one column (`sameColumn`),',
      'in CSS px. More than 1px apart fails the capture.',
      ''
    );
    for (const r of measured) {
      lines.push(`**\`${r.id}\`** ${r.misaligned ? '✗' : '✓'}`, '');
      for (const c of r.column) {
        lines.push(
          c.missing
            ? `- \`${c.entry}\` not drawn`
            : `- \`${c.entry}\` left ${c.left}, right ${c.right}`
        );
      }
      lines.push('');
    }
  }

  const bad = [...scenarios, ...commands].filter(failed);
  if (bad.length) {
    lines.push('## Failures', '');
    for (const r of bad) {
      const why = r.crashed
        ? 'crashed'
        : !r.ready
          ? 'never settled'
          : r.missingRequired
            ? `subject missing — nothing matched \`${r.requires}\`, so this capture is not of what the scenario claims`
            : r.misaligned
              ? 'out of column — see "One column" above'
              : `a scripted step never found its control (${r.steps.filter((s) => s.startsWith('never appeared')).join('; ')}), so this capture is one screen short of the state it is named after`;
      lines.push(`### \`${r.id}\` — ${why}`, '');
      for (const c of r.console) lines.push(`- **${c.level}**: ${c.text.split('\n')[0]}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

async function main() {
  if (!CHROME) throw new Error('No Chrome/Chromium found. Install Google Chrome.');
  await waitForServer(`${HARNESS_ORIGIN}/harness.html`).catch(() => {
    throw new Error(
      `The harness is not running on ${HARNESS_ORIGIN}. Start it with:  pnpm harness`
    );
  });
  // Before anything is captured: prove the server belongs to this checkout.
  const identity = await assertHarnessIsThisCheckout();

  // Its own profile under TMPDIR, its own process group, killed on exit, on
  // error, on SIGINT/SIGTERM/SIGHUP and after MAX_MS; leftovers from an
  // earlier interrupted run are swept first (headless-chrome.mjs).
  const chrome = await launchChrome({
    tool: 'harness',
    basePort: BASE_CDP_PORT,
    scale: 2,
    disableGpu: false,
    maxMs: MAX_MS,
    // The fixed profile an older version of this script used.
    legacy: [/shipstudio-harness-chrome/],
    args: [
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      // Hermetic by construction. Components like the GitHub contributions
      // calendar fetch from the real internet; letting those resolve makes a
      // capture depend on the network's mood, and two runs disagree for
      // reasons that have nothing to do with the app. Everything but the
      // harness origin fails to resolve, fast and identically every time.
      // `localhost` is still this machine: a preview frame loads its dev
      // server as http://localhost:<port> (the Agents preview pane's shots).
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      'about:blank',
    ],
  });
  CDP_PORT = chrome.port;
  if (chrome.swept) console.log(`Closed ${chrome.swept} headless Chrome left by an earlier run.`);

  // A full run owns the directory and clears it, so nothing stale survives to
  // be mistaken for current. A *filtered* run must not: it would delete images
  // a reviewer is halfway through reading, and the report that replaced them
  // would describe a handful of files while the rest of the directory silently
  // became a mix of two runs. Filtered runs overwrite only what they capture
  // and say so at the top of the report.
  if (!filter) {
    await rm(outDir, { recursive: true, force: true });
  }
  await mkdir(outDir, { recursive: true });

  // Ask the running harness what exists, so this script never keeps a second,
  // drifting copy of either list.
  const probe = await newPage(`${HARNESS_ORIGIN}/harness.html?chrome=off${THEME_QS}`);
  await waitFor(probe.page, 'window.__harness', 20_000, 'the harness module to load');
  const allScenarios = JSON.parse(
    await probe.page.eval(
      'JSON.stringify(window.__harness.scenarios.map(s=>({id:s.id,title:s.title,looksRightWhen:s.looksRightWhen,clipSelector:s.clipSelector,openSelector:s.openSelector,requires:s.requires,sameColumn:s.sameColumn,pointAt:s.pointAt,command:s.command,query:s.query,viewport:s.viewport})))'
    )
  );
  probe.page.close();
  await closeTarget(probe.targetId);

  const scenarioResults = [];
  if (wantScenarios) {
    for (const s of allScenarios.filter((s) => s.id.startsWith(filter))) {
      const r = await capture({
        url:
          `${HARNESS_ORIGIN}/harness.html?chrome=off${THEME_QS}&scenario=${s.id}` +
          (s.command ? `&command=${encodeURIComponent(s.command)}` : '') +
          (s.query ?? ''),
        file: path.join(outDir, `${s.id}.png`),
        clipSelector: s.clipSelector,
        openSelector: s.openSelector,
        requires: s.requires,
        sameColumn: s.sameColumn,
        pointAt: s.pointAt,
        viewport: s.viewport,
        identity,
        label: s.id,
      });
      scenarioResults.push({ ...s, ...r });
      process.stdout.write(`${mark(r)} ${s.id}\n`);
    }
  }

  const commandResults = [];
  const skipped = [];
  if (wantCommands) {
    // Enumerate in both contexts: the palette gates commands on where you are,
    // so the home registry and the project registry are different lists.
    const contexts = [
      { name: 'home', scenario: 'dashboard' },
      { name: 'project', scenario: 'workspace' },
    ];

    for (const ctx of contexts) {
      const base = await capture({
        url: `${HARNESS_ORIGIN}/harness.html?chrome=off${THEME_QS}&scenario=${ctx.scenario}`,
        file: path.join(outDir, 'commands', `_baseline-${ctx.name}.png`),
        identity,
        label: `baseline-${ctx.name}`,
      });

      const listPage = await newPage(
        `${HARNESS_ORIGIN}/harness.html?chrome=off${THEME_QS}&scenario=${ctx.scenario}`
      );
      await waitFor(listPage.page, 'window.__harnessReady', 25_000, 'the app to settle');
      const cmds = JSON.parse(
        await listPage.page.eval('window.__harness.commandsWhenReady().then(c=>JSON.stringify(c))')
      );
      listPage.page.close();
      await closeTarget(listPage.targetId);

      for (const cmd of cmds) {
        if (!cmd.id.startsWith(filter)) continue;
        // A command gated to the other context can't run here.
        if (cmd.context !== 'any' && cmd.context !== ctx.name) continue;
        if (commandResults.some((r) => r.id === cmd.id)) continue;
        if (SKIP_COMMANDS.some((s) => cmd.id === s || cmd.id.startsWith(s))) {
          if (!skipped.includes(cmd.id)) skipped.push(cmd.id);
          continue;
        }

        const r = await capture({
          url: `${HARNESS_ORIGIN}/harness.html?chrome=off${THEME_QS}&scenario=${ctx.scenario}&command=${encodeURIComponent(cmd.id)}`,
          file: path.join(outDir, 'commands', `${cmd.id}.png`),
          identity,
          label: cmd.id,
        });
        commandResults.push({
          ...cmd,
          ...r,
          contextScenario: ctx.scenario,
          noVisibleChange: r.imageHash === base.imageHash,
        });
        process.stdout.write(`${mark(r)} ${cmd.id}\n`);
      }
    }
  }

  chrome.close();

  const report = {
    capturedAt: new Date().toISOString(),
    // Recorded so a screenshot can be traced to the tree it came from. An
    // image with no provenance is not evidence.
    checkout: identity.root,
    head: identity.head,
    // Non-null means this report describes only part of the directory.
    filter: filter || null,
    viewport: VIEWPORT,
    scenarios: scenarioResults,
    commands: commandResults,
    skipped,
  };
  await writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(
    path.join(outDir, 'report.md'),
    renderReport({
      scenarios: scenarioResults,
      commands: commandResults,
      skipped,
      meta: { checkout: identity.root, head: identity.head, filter: filter || null },
    })
  );

  const all = [...scenarioResults, ...commandResults];
  const broken = all.filter(failed);
  const incomplete = all.filter((r) => !r.crashed && r.unmocked.length);
  const missing = commandResults.filter((r) => r.commandMissing);

  console.log(`\n${all.length} captures → ${path.relative(process.cwd(), outDir)}`);
  console.log(`   report: ${path.relative(process.cwd(), path.join(outDir, 'report.md'))}`);
  if (incomplete.length) {
    console.log(`\n${incomplete.length} incomplete (unmocked commands):`);
    for (const r of incomplete) console.log(`  ${r.id}: ${r.unmocked.join(', ')}`);
  }
  if (missing.length) {
    console.log(`\n${missing.length} command ids not found in the registry:`);
    for (const r of missing) console.log(`  ${r.id}`);
  }
  if (broken.length) {
    console.log(`\n${broken.length} FAILED:`);
    for (const r of broken) {
      console.log(
        `  ${r.id}: ${
          r.crashed
            ? 'crashed'
            : !r.ready
              ? 'never became ready'
              : r.missingRequired
                ? `subject missing (${r.requires})`
                : r.misaligned
                  ? `out of column (${r.column
                      .map((c) =>
                        c.missing ? `${c.entry} not drawn` : `${c.entry} ${c.left}–${c.right}`
                      )
                      .join('; ')})`
                  : `step never found its control (${r.steps
                      .filter((s) => s.startsWith('never appeared'))
                      .join('; ')})`
        }`
      );
      for (const c of r.console) console.log(`      ${c.level}: ${c.text.split('\n')[0]}`);
    }
  }
  process.exitCode = broken.length || incomplete.length ? 1 : 0;
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
