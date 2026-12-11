#!/usr/bin/env node
/**
 * Phone screens without a simulator: render the companion app with
 * react-native-web against the mock Mac and capture a fixed list of screens,
 * light and dark, at an iPhone 17 Pro's 402×874 @3x.
 *
 * It starts the mock (`--http --cors`) and `expo start --web`, pairs through
 * the real `/pair?d=` confirm screen, then walks the phases below, restarting
 * or stopping the mock to reach the states only a Mac can cause (out of
 * reach, "This isn't your Mac", three bars, a heavy account). Writes PNGs plus
 * `report.md`.
 *
 * Dependency-free on purpose, like the desktop's scripts/harness-capture.mjs:
 * the Chrome DevTools Protocol over Node's built-in WebSocket and fetch.
 *
 *   pnpm qa:web                          # everything, into qa-shots/
 *   pnpm qa:web --only chat-,composer-   # shots whose name starts with chat- or composer-
 *   pnpm qa:web --phases heavy           # only these phases (demo,fresh,first-run,live,cached,impostor,bars,usage-accounts,folders,heavy,importing,team-setup,live-work,engine,probe,torture,catchup-dir2,chat-spec,reply,cards-tonight,tasks,nested-list)
 *   pnpm qa:web --no-pair               # skip the pairing screens (minutes, an unreachable host times out)
 *   The default run includes catchup-dir2, chat-spec, reply, cards-tonight, tasks and nested-list.
 *   pnpm qa:web --themes dark            # one theme
 *   pnpm qa:web --size 375x667           # another phone (default 402x874)
 *   pnpm qa:web --phases turn-place      # Acme Site's chat while its turn runs here, in a room, in another conversation (not in the default run)
 *   pnpm qa:web --phases send            # a send, frame by frame (not in the default run)
 *   pnpm qa:web --phases perf            # a 5,000-line chat: first render and scroll jank (not in the default run)
 *   pnpm qa:web --phases net             # requests the Mac sees and React renders: cold start, tabs, chats, reconnect, a streaming reply (not in the default run)
 *   pnpm qa:web --phases reconnecting    # the Mac going away under an open app (not in the default run)
 *   pnpm qa:web --phases project-preview # a project's picture on its card: empty, phone, desktop (not in the default run)
 *   pnpm qa:web --phases catchup-dir2    # Catch up, direction 2: one left, several, summary, all clear
 *   pnpm qa:web --phases deny-116        # a Deny the Mac never answers: Still waiting at 8 s, buttons free again after the bound (not in the default run)
 *   pnpm qa:web --phases nested-list     # a reply that is only a nested list
 *   pnpm qa:web --phases chat-spec       # the chat in six agent colours: your bubble, the reply tint, Send
 *   pnpm qa:web --phases reply           # reply to a message: pills, swipe, the line in the box, the menu
 *   pnpm qa:web --phases cards-tonight   # copy, risk, folded and answered cards
 *   pnpm qa:web --phases tasks           # the task line, the ⋯ menu's Tasks row, the list sheet
 *   pnpm qa:web --phases dictation-words # Settings → Dictation words: the list, and Remove (not in the default run)
 *   pnpm qa:web --phases chief-slot      # the Chief's live slot: one, none, answered on the desk, Open, held, reply lost (not in the default run)
 *   pnpm qa:web --phases quiet-drops     # a short drop shows nothing; a 4-minute one shows the bar (not in the default run)
 *   pnpm qa:web --phases link-down       # the connection bar: away, back, the Mac's app stuck or closing (not in the default run)
 *   pnpm qa:web --out /tmp/shots
 *   pnpm qa:web --font-scale 3.1         # Dynamic Type stand-in (AX5 ≈ 3.1): every T at min(scale, its clamp)
 *   pnpm qa:web --web-port 8098 --mock-port 47498 --cdp-port 9681
 *   QA_WEB_PORT=… QA_MOCK_PORT=… QA_CDP_PORT=… pnpm qa:web
 *
 * What the web build can't show (no safe areas, Material icons, a JS tab bar)
 * is listed in docs/mobile.md, "Phone screens without a simulator".
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sweepOrphans } from '../../scripts/headless-chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, env, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 ? args[i + 1] : (process.env[env] ?? fallback);
};
const WEB_PORT = Number(opt('--web-port', 'QA_WEB_PORT', 8098));
const MOCK_PORT = Number(opt('--mock-port', 'QA_MOCK_PORT', 47498));
const CDP_PORT = Number(opt('--cdp-port', 'QA_CDP_PORT', 9681));
const OUT = path.resolve(opt('--out', 'QA_OUT', path.join(ROOT, 'qa-shots')));
const ONLY = opt('--only', 'QA_ONLY', '');
const THEMES = opt('--themes', 'QA_THEMES', 'light,dark').split(',').filter(Boolean);
const VERBOSE = args.includes('--verbose');
// The web has no Dynamic Type: the app reads this as its font scale (`lib/qaFontScale`).
const FONT_SCALE = Number(opt('--font-scale', 'QA_FONT_SCALE', 0)) || 0;
// A run that outlives this is hung: everything it started is killed and it fails.
const MAX_MS = Number(opt('--max-ms', 'QA_MAX_MS', 75 * 60 * 1000));
const PHASES = opt(
  '--phases',
  'QA_PHASES',
  'demo,fresh,first-run,live,cached,impostor,bars,usage-accounts,folders,heavy,importing,team-setup,live-work,engine,probe,torture,catchup-dir2,chat-spec,reply,cards-tonight,tasks,deadline,nested-list,cards-gallery'
).split(',');
const phase = (name) => PHASES.includes(name);
// Ports other tools in this repo own: the desktop app, its harness, the phone's Metro.
for (const p of [WEB_PORT, MOCK_PORT, CDP_PORT]) {
  if ([8090, 1420, 1425, 1435].includes(p)) throw new Error(`Port ${p} belongs to another tool`);
}
const WEB = `http://localhost:${WEB_PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
// `--size 375x667` (or QA_SIZE) captures at another phone, e.g. a small one.
const [SIZE_W, SIZE_H] = opt('--size', 'QA_SIZE', '402x874').split('x').map(Number);
const VIEWPORT = {
  width: SIZE_W || 402,
  height: SIZE_H || 874,
  deviceScaleFactor: 3,
  mobile: true,
};
const CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
].find((p) => existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[qa:web]', ...a);

// ---- Processes ---------------------------------------------------------------------

const children = new Set();
/**
 * A unix socket's path is capped at 104 bytes on macOS, and tsx's IPC pipe
 * and Chrome's singleton socket are made under TMPDIR: a long one (a
 * sandbox's, a CI runner's) fails both before anything starts. Then the
 * run works in a short folder and hands its children a TMPDIR inside it
 * (Metro's cache with it, so such a run bundles cold). A short TMPDIR is
 * left alone.
 */
// Chrome adds ~43 bytes under it (`.com.google.Chrome.XXXXXX/SingletonSocket`), tsx ~20.
const LONG_TMP = tmpdir().length > 60;
function workDir() {
  if (LONG_TMP) {
    try {
      return mkdtempSync('/tmp/qa-web-');
    } catch {
      /* not writable here: try the long one */
    }
  }
  return mkdtempSync(path.join(tmpdir(), 'qa-web-'));
}
const work = workDir();
const mockState = path.join(work, 'mock');
const childTmp = LONG_TMP && work.startsWith('/tmp/') ? path.join(work, 't') : tmpdir();
if (childTmp !== tmpdir()) mkdirSync(childTmp);

function run(name, cmd, argv, env = {}) {
  const child = spawn(cmd, argv, {
    cwd: ROOT,
    env: { ...process.env, TMPDIR: childTmp, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // its own group, so the whole tree goes on stop
  });
  child.output = '';
  const keep = (d) => {
    child.output = (child.output + d).slice(-20_000);
    if (VERBOSE) process.stdout.write(`[${name}] ${d}`);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

function stop(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      resolve();
    }
    setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }, 3000).unref();
  });
}

function stopAllNow() {
  for (const c of children) {
    try {
      process.kill(-c.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  rmSync(work, { recursive: true, force: true });
}
process.on('exit', stopAllNow);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    stopAllNow();
    process.exit(130);
  });
}
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (err) => {
    console.error('[qa:web]', err);
    stopAllNow();
    process.exit(1);
  });
}
setTimeout(() => {
  console.error(
    `[qa:web] still running after ${Math.round(MAX_MS / 1000)}s; stopping everything it started.`
  );
  stopAllNow();
  process.exit(124);
}, MAX_MS).unref();

async function waitForUrl(url, timeoutMs, what = url) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(300);
  }
}

async function portFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) });
    return false;
  } catch (e) {
    return e?.cause?.code === 'ECONNREFUSED';
  }
}

let mock = null;
/** What the app cached of the last mock's chats: gone, so a fresh Mac is seen fresh. */
async function dropCaches(page) {
  await page
    .eval(
      `Object.keys(localStorage).filter((k) => /cache-.*\\.json$/.test(k)).forEach((k) => localStorage.removeItem(k))`
    )
    .catch(() => {});
}
async function startMock(...flags) {
  await stop(mock);
  // A fresh Mac each time when asked: what an earlier run answered is not remembered.
  if (process.env.QA_FRESH_STATE) rmSync(mockState, { force: true, recursive: true });
  mock = run('mock', path.join(ROOT, 'node_modules/.bin/tsx'), [
    'dev/mock.ts',
    '--http',
    '--cors',
    '--port',
    String(MOCK_PORT),
    '--state',
    mockState,
    ...flags,
    ...(process.env.QA_MOCK_FLAGS ? process.env.QA_MOCK_FLAGS.split(' ') : []),
  ]);
  await waitForUrl(`${MOCK}/dev/link`, 30_000, 'the mock Mac');
  log(`mock up ${flags.join(' ')}`);
}
async function stopMock() {
  await stop(mock);
  mock = null;
  log('mock stopped');
}
/** Gone without a goodbye, as a crash or a dropped network would look. */
async function killMock() {
  if (mock && mock.exitCode === null) {
    const gone = new Promise((resolve) => mock.once('exit', resolve));
    try {
      process.kill(-mock.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
    await gone;
  }
  mock = null;
  log('mock killed');
}

// ---- CDP ---------------------------------------------------------------------------

class Page {
  #ws;
  #id = 0;
  #pending = new Map();
  errors = [];
  /** Called with every CDP event (the send phase's screencast). */
  listeners = new Set();

  static async attach(wsUrl) {
    const page = new Page();
    page.#ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      page.#ws.addEventListener('open', resolve, { once: true });
      page.#ws.addEventListener('error', reject, { once: true });
    });
    page.#ws.addEventListener('message', (ev) => page.#onMessage(String(ev.data)));
    await page.send('Runtime.enable');
    await page.send('Page.enable');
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
    if (msg.method) for (const fn of this.listeners) fn(msg);
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      this.errors.push(`exception: ${(d.exception?.description ?? d.text).split('\n')[0]}`);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      this.errors.push(`error: ${text.split('\n')[0].slice(0, 300)}`);
    }
  }

  send(method, params = {}) {
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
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

  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"', 60_000, `load ${url}`);
  }

  async waitFor(expression, timeoutMs, what) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await this.eval(`!!(${expression})`).catch(() => false)) return true;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await sleep(150);
    }
  }

  async text() {
    return (await this.eval('document.body.innerText')) ?? '';
  }

  /** Click the centre of the first visible element matching `finder` (JS returning an element). */
  async clickWhere(finder, what) {
    const box = await this.eval(`(() => {
      const el = (${finder})();
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!box) throw new Error(`Nothing to click: ${what}`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', {
        type,
        x: box.x,
        y: box.y,
        button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: 1,
      });
      await sleep(30);
    }
  }

  /** The innermost visible element whose text is exactly `text`. */
  clickText(text) {
    return this.clickWhere(
      `() => [...document.querySelectorAll('body *')].filter((e) => e.innerText?.trim() === ${JSON.stringify(text)} && e.getBoundingClientRect().width).pop()`,
      text
    );
  }

  /** The first element whose accessibility label ends with `label`. */
  clickLabel(label) {
    return this.clickWhere(
      `() => [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label').endsWith(${JSON.stringify(label)}))`,
      label
    );
  }

  /** Focus the first text field (or the one `selector` names) and type `text` into it. */
  async type(text, selector = 'input, textarea') {
    const ok = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      return true;
    })()`);
    if (!ok) throw new Error(`No field to type into: ${selector}`);
    await this.send('Input.insertText', { text });
  }

  /** `clip`: `{ x, y, width, height, scale }` in CSS pixels, for a close-up. */
  async screenshot(file, clip) {
    const { data } = await this.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip } : {}),
    });
    await writeFile(file, Buffer.from(data, 'base64'));
  }

  close() {
    this.#ws.close();
  }
}

let chrome = null;
async function startChrome() {
  if (!CHROME) throw new Error('No Chrome or Chromium found');
  // A headless Chrome an earlier, interrupted run left behind (matched by
  // the profile name below, or the one older versions used) is closed first:
  // a stray one is where macOS can send the user's own links.
  const swept = sweepOrphans('qa-web', [/qa-web-[^/\s]+\/chrome(\s|$)/]);
  if (swept) log(`closed ${swept} headless Chrome left by an earlier run`);
  chrome = run('chrome', CHROME, [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    // Ours alone, under TMPDIR, and named so the sweep above can find it.
    `--user-data-dir=${path.join(work, 'shipstudio-cdp-qa-web-chrome')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    'about:blank',
  ]);
  await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/version`, 20_000, 'Chrome');
}

/** One tab for the whole run: the app's storage (pairing, cache) carries across shots. */
async function openTab() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' });
  const target = await res.json();
  const page = await Page.attach(target.webSocketDebuggerUrl);
  await page.send('Emulation.setDeviceMetricsOverride', VIEWPORT);
  if (FONT_SCALE) {
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__QA_FONT_SCALE = ${FONT_SCALE};`,
    });
  }
  return page;
}

async function setTheme(page, theme) {
  await page.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: theme }],
  });
}

// ---- Capturing ----------------------------------------------------------------------

/** Elements cut off with an ellipsis or a line clamp, as harness-capture reports them. */
const CLIPPED_TEXT_PROBE = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (out.length >= 25) break;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const ellipsis = cs.textOverflow === 'ellipsis';
    const clamped = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    if (!ellipsis && !clamped) continue;
    const overX = el.scrollWidth > el.clientWidth + 1;
    const overY = clamped && el.scrollHeight > el.clientHeight + 1;
    if (!overX && !overY) continue;
    const text = (el.textContent || '').trim().replace(/\\s+/g, ' ');
    if (text) out.push(text.slice(0, 120));
  }
  return out;
})()`;

/** The tallest scrolling view: the chat list or a sheet's body. */
const FIND_SCROLLER = `(() => {
  const els = [...document.querySelectorAll('div')].filter((e) =>
    e.scrollHeight > e.clientHeight + 20 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY));
  els.sort((a, b) => b.clientHeight - a.clientHeight);
  window.__qaScroller = els[0] ?? null;
  return els[0] ? Math.ceil(els[0].scrollHeight / (els[0].clientHeight * 0.85)) : 0;
})()`;

const shots = [];
const wanted = (name) => !ONLY || ONLY.split(',').some((o) => name.startsWith(o));

/** The pairing screen's first question: a step saved by an earlier visit is walked back from. */
async function toFirstPairScreen(page) {
  await page.goto(`${WEB}/pair`);
  await page.waitFor(
    `!!document.querySelector('[data-testid="step-progress"]')`,
    180_000,
    'the welcome'
  );
  for (let i = 0; i < 6; i++) {
    const back = await page.eval(`!!document.querySelector('[aria-label="Back"]')`);
    if (!back) break;
    await page.clickLabel('Back');
    await sleep(400);
  }
}

/**
 * The pairing screens before anything is paired, in each theme: the welcome
 * (Tailscale on, then scan: a screen each), "Reaching <Mac>…" against a server that never
 * answers, and the failure that follows (identity timeout, then the
 * diagnosis). `d` is the mock's own link, with its route swapped.
 */
async function prePairShots(page, d) {
  const silent = http.createServer(() => {
    // Never answers: a tailnet host this phone can't reach.
  });
  await new Promise((r) => silent.listen(0, '127.0.0.1', r));
  const link = JSON.parse(Buffer.from(d, 'base64url').toString());
  link.routes = [{ kind: 'tailscale', url: `http://localhost:${silent.address().port}` }];
  const unreachable = Buffer.from(JSON.stringify(link)).toString('base64url');
  try {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      // One screen per step, walked by tapping each screen's own button, as
      // a person would. The first visit of the run starts on the first
      // question (nothing saved); each later one is reset to it.
      const steps = [
        [
          'pair-start',
          null,
          'Start at your computer',
          '“Start at your computer” under the Chief’s key, its line saying the computer comes first and nothing here works until then; the bar at 1 of 6 with no Back; big “My computer is set up”, an outline “I don’t have it on my computer yet”, then a quiet “Try the demo” with its one line',
        ],
        [
          'pair-getmac',
          'I don’t have it on my computer yet',
          'first',
          '“Get Mogbot on your computer first”, its one line (Mac or PC), the download address in a panel; big “Send the link to my computer”, quiet “I have it now”; Back, the bar still 1 of 6',
        ],
        [
          'pair-tailscale',
          'I have it now',
          'Turn on Tailscale on this phone',
          '“Turn on Tailscale on this phone”, one line that says what it is and to sign in with the same account as the computer; a Done tick only if the phone saw it installed; one big button (Get/Open Tailscale, or It’s on) and one quiet one; bar 2 of 6',
        ],
        [
          'pair-code',
          '__next',
          'Pair your phone',
          '“On your computer, click “Pair your phone” at the bottom of the sidebar”, “Already looking at a code on your computer? Scan it now.”; big Scan the code (the words the Mac’s QR screen says), quiet Paste a pairing link instead; bar 3 of 6',
        ],
      ];
      if (steps.some(([n]) => wanted(`${n}-${theme}`))) {
        await toFirstPairScreen(page);
        // With a relay (brand.json `links.relay`) the phone has no Tailscale step:
        // "I have it now" goes straight to the code screen.
        let skippedTailscale = false;
        for (const [name, tap, waitText, check] of steps) {
          if (name === 'pair-tailscale') {
            await page.clickText(tap);
            await page.waitFor(
              `document.body.innerText.includes(${JSON.stringify(waitText)}) || document.body.innerText.includes('Pair your phone')`,
              20_000,
              name
            );
            skippedTailscale = !(await page.eval(
              `document.body.innerText.includes(${JSON.stringify(waitText)})`
            ));
            if (skippedTailscale) continue;
            await sleep(600);
            if (wanted(`${name}-${theme}`))
              await capture(page, `${name}-${theme}`, { route: '/pair', check, theme });
            continue;
          }
          if (tap === '__next' && skippedTailscale) {
            // Already on the code screen.
          } else if (tap === '__next')
            await page.clickText(
              (await page.eval(`document.body.innerText.includes('It’s on')`))
                ? 'It’s on'
                : 'I did it'
            );
          else if (tap) await page.clickText(tap);
          await page.waitFor(
            `document.body.innerText.includes(${JSON.stringify(waitText)})`,
            20_000,
            name
          );
          await sleep(600);
          if (wanted(`${name}-${theme}`))
            await capture(page, `${name}-${theme}`, { route: '/pair', check, theme });
        }
      }
      if (!wanted(`pair-reaching-${theme}`) && !wanted(`pair-unreachable-${theme}`)) continue;
      await page.goto(`${WEB}/pair?d=${unreachable}`);
      await page.waitFor(
        `[...document.querySelectorAll('body *')].some((e) => e.innerText?.trim() === 'Pair')`,
        180_000,
        'the confirm screen'
      );
      await sleep(500);
      await page.clickText('Pair');
      await page.waitFor(`document.body.innerText.includes('Reaching')`, 10_000, 'Reaching');
      await sleep(600);
      await capture(page, `pair-reaching-${theme}`, {
        route: '/pair?d=… (Mac never answers)',
        check:
          '“Reaching <Mac>…” with a spinner, “Nothing is sent to it until it proves that” and no address; never “Allow on your Mac”',
        theme,
      });
      await page.waitFor(`document.body.innerText.includes('Try again')`, 30_000, 'the failure');
      await sleep(600);
      await capture(page, `pair-unreachable-${theme}`, {
        route: '/pair?d=… (Mac never answers)',
        check:
          '“Can’t reach <Mac>”, “Check these, then try again.”, then three rows with a dot each: the Mac awake with the app open (can’t tell), Tailscale on with the same account (Open Tailscale), this phone paired (not yet); no host or port anywhere until Details is opened; Try again and Back',
        theme,
      });
    }
  } finally {
    silent.closeAllConnections();
    silent.close();
    await setTheme(page, THEMES[0]);
  }
}

/**
 * "Try the demo" from the welcome screen, with no Mac at all (the mock
 * isn't involved): the sample agents, a chat with a card waiting, a result,
 * a reply to something sent, and Settings. The demo lives in memory, so it
 * is walked by tapping, never by loading a route (a reload ends it).
 */
async function demoShots(page) {
  const back = () => page.eval('history.back()');
  // In-app navigation without a reload (which would end the demo): the
  // router follows the browser's history.
  const open = (route) =>
    page.eval(
      `history.pushState(null, '', ${JSON.stringify(route)}); dispatchEvent(new PopStateEvent('popstate'))`
    );
  const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await toFirstPairScreen(page);
    await page.waitFor(has('Try the demo'), 180_000, 'the welcome');
    await sleep(500);
    if (wanted(`demo-welcome-${theme}`))
      await capture(page, `demo-welcome-${theme}`, {
        route: '/pair',
        check:
          '“Try the demo” quiet under “My computer is set up” / “I don’t have it on my computer yet” on the first screen, with “No computer nearby?…” under it',
        theme,
      });
    await page.clickText('Try the demo');
    await page.waitFor(has('This is the demo'), 20_000, 'the demo');
    await sleep(1200);
    if (wanted(`demo-agents-${theme}`))
      await capture(page, `demo-agents-${theme}`, {
        route: '/pair → Try the demo',
        check:
          '“This is the demo” card first, with Pair your Mac; five sample agents: Inbox waiting on you, Books working',
        theme,
      });
    await open('/chat/inbox');
    await page.waitFor(has('Send an email as you'), 20_000, 'the Inbox chat');
    await sleep(1200);
    if (wanted(`demo-approval-${theme}`))
      await capture(page, `demo-approval-${theme}`, {
        route: '(demo) Inbox',
        check: 'The bar “Demo · sample agents” over the composer; the reply to Dana and its card',
        theme,
      });
    await back();
    await sleep(800);
    await open('/chat/site');
    await page.waitFor(has('Winter menu page'), 20_000, 'the Website chat');
    await sleep(1200);
    if (wanted(`demo-result-${theme}`))
      await capture(page, `demo-result-${theme}`, {
        route: '(demo) Website',
        check: 'The result card: what it checked and what it didn’t',
        theme,
      });
    await back();
    await sleep(800);
    await open('/chat/research');
    await page.waitFor(has('Copper Kettle'), 20_000, 'the Research chat');
    await page.type('Ask Hillside for a sample');
    await page.clickLabel('Send').catch(() => {});
    await page
      .waitFor(has('This is the demo, so I can’t'), 10_000, 'the demo’s reply')
      .catch((e) => page.errors.push(e.message));
    await sleep(800);
    if (wanted(`demo-reply-${theme}`))
      await capture(page, `demo-reply-${theme}`, {
        route: '(demo) Research, after a send',
        check: 'The table, the message sent, and the demo’s reply saying it can’t do real work',
        theme,
      });
    await back();
    await sleep(800);
    await open('/chat/chief');
    await page.waitFor(has('Two things need you'), 20_000, 'the Chief');
    await sleep(1200);
    if (wanted(`demo-chief-${theme}`))
      await capture(page, `demo-chief-${theme}`, {
        route: '(demo) Chief of Staff',
        check: 'The morning brief: a routine line, then two things that need you',
        theme,
      });
    await open('/projects');
    await page.waitFor(has('northwind-site'), 20_000, 'Projects');
    await sleep(800);
    if (wanted(`demo-projects-${theme}`))
      await capture(page, `demo-projects-${theme}`, {
        route: '(demo) Projects',
        check: '“This is the demo” card, then the sample project',
        theme,
      });
    await open('/settings');
    await page.waitFor(has('Leave the demo'), 20_000, 'Settings');
    await sleep(800);
    if (wanted(`demo-settings-${theme}`))
      await capture(page, `demo-settings-${theme}`, {
        route: '(demo) Settings',
        check: 'A Demo section with “Leave the demo and pair your Mac”, no Forget this Mac',
        theme,
      });
  }
}

async function capture(page, name, { route, check, theme }) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot(file);
  const clipped = await page.eval(CLIPPED_TEXT_PROBE).catch(() => []);
  shots.push({ name, route, theme, check, errors: [...new Set(page.errors)], clipped });
  page.errors = [];
  log('shot', name);
}

/**
 * One screen: load `route`, wait for `ready` (text that proves it rendered),
 * optionally act, then capture it (and its scroll pages when `pages` is set).
 */
async function screen(page, theme, s) {
  const base = `${s.name}-${theme}`;
  if (!wanted(base)) return;
  try {
    if (s.route) {
      await page.goto(WEB + s.route);
      if (s.ready) {
        await page
          .waitFor(`document.body.innerText.includes(${JSON.stringify(s.ready)})`, 20_000, s.ready)
          .catch((e) => page.errors.push(`not ready: ${e.message}`));
      }
      await sleep(s.settle ?? 1500);
    }
    if (s.act) await s.act(page);
    if (!s.pages) {
      await capture(page, base, { route: s.route ?? '(in place)', check: s.check, theme });
      if (s.frames) await s.frames(page, theme);
      // Undo what the shot changed (a draft survives reloads), so later shots start clean.
      if (s.after) await s.after(page);
      return;
    }
    const n = Math.min(s.pages, await page.eval(FIND_SCROLLER));
    for (let i = 0; i < Math.max(1, n); i++) {
      await page.eval(
        `window.__qaScroller && (window.__qaScroller.scrollTop = ${i} * window.__qaScroller.clientHeight * 0.85)`
      );
      await sleep(700);
      await capture(page, `${base}-p${i}`, { route: s.route, check: s.check, theme });
    }
  } catch (e) {
    shots.push({
      name: base,
      route: s.route,
      theme,
      check: s.check,
      errors: [`failed: ${e.message}`],
      clipped: [],
    });
    log('FAILED', base, e.message);
  }
}

// ---- What to capture ----------------------------------------------------------------

/** Empty the message field (select all, Backspace), so the draft doesn't carry into later shots. */
async function clearField(page) {
  await page.eval(`document.querySelector('textarea')?.select()`);
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', {
      type,
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    });
  }
  await sleep(800);
}

/** Click the element reading exactly `text` inside the one with `data-testid` `testId`. */
const clickIn = (page, testId, text) =>
  page
    .clickWhere(
      `() => [...document.querySelectorAll('[data-testid=${JSON.stringify(testId)}] *')].filter((e) => e.innerText?.trim() === ${JSON.stringify(text)} && e.getBoundingClientRect().width).pop()`,
      `${testId} ${text}`
    )
    .then(() => sleep(700));

const scrollToText = (text) => async (page) => {
  await page.eval(FIND_SCROLLER);
  for (let i = 0; i < 16; i++) {
    const seen = await page.eval(`(() => {
      // Any case: section labels went from small capitals to sentence case.
      const want = ${JSON.stringify(text.toLowerCase())};
      const el = [...document.querySelectorAll('body *')].filter((e) => e.innerText?.trim().toLowerCase() === want).pop();
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      return true;
    })()`);
    if (seen) return sleep(600);
    await page.eval(
      'window.__qaScroller && (window.__qaScroller.scrollTop += window.__qaScroller.clientHeight * 0.6)'
    );
    await sleep(500);
  }
  throw new Error(`never found "${text}"`);
};

/**
 * Every sideways well on screen (a table, a code block): its words' width
 * against its own, so a wide table that can't scroll fails the shot.
 */
const SIDEWAYS = `[...document.querySelectorAll('body *')].filter((e) => {
  const s = getComputedStyle(e);
  return /auto|scroll/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1 && e.getBoundingClientRect().height > 40;
})`;

/**
 * Wide tables read row by row on the phone (a sideways scroll inside the
 * chat was easy to miss and hard to start on an iPhone): fail if any still
 * runs past its well, or fewer than three are stacked.
 */
const tablesReadDown = async (page) => {
  const sideways = await page.eval(
    `${SIDEWAYS}.filter((e) => e.closest('[data-testid^="table"]')).length`
  );
  const stacked = await page.eval(
    `document.querySelectorAll('[data-testid="table-stacked"]').length`
  );
  log('tables', JSON.stringify({ sideways, stacked }));
  if (sideways > 0) throw new Error(`${sideways} table(s) still scroll sideways`);
  if (stacked < 3) throw new Error(`expected 3 stacked tables, found ${stacked}`);
};

/**
 * Press on the message whose words start with `start`, drag it `dx` to the right and
 * either hold there (for a shot mid-swipe) or let go. A finger, in steps.
 */
const dragMessage = async (page, start, dx, { release = true } = {}) => {
  const box = await page.eval(`(() => {
    const want = ${JSON.stringify(start)};
    const el = [...document.querySelectorAll('body *')]
      .filter((e) => (e.innerText ?? '').trim().startsWith(want) && e.children.length === 0)
      .pop();
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
  })()`);
  if (!box) throw new Error(`No message to drag: ${start}`);
  const at = (type, x, buttons) =>
    page.send('Input.dispatchMouseEvent', {
      type,
      x,
      y: box.y,
      button: 'left',
      buttons,
      clickCount: 1,
    });
  await at('mouseMoved', box.x, 0);
  await at('mousePressed', box.x, 1);
  for (let i = 1; i <= 10; i++) {
    await at('mouseMoved', box.x + (dx * i) / 10, 1);
    await sleep(25);
  }
  await sleep(300);
  if (release) {
    await at('mouseReleased', box.x + dx, 0);
    await sleep(700);
  }
  return box;
};

/** Long-press the message whose words start with `start`, as a finger held on it. */
const holdMessage = async (page, start) => {
  const box = await page.eval(`(() => {
    const want = ${JSON.stringify(start)};
    const el = [...document.querySelectorAll('[tabindex="0"]')]
      .filter((e) => (e.innerText ?? '').trim().startsWith(want) && e.getBoundingClientRect().height > 20)
      .pop();
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    // On the part of it that's on screen (a message taller than the screen has its top off it).
    const top = Math.max(r.y, 90);
    const bottom = Math.min(r.y + r.height, innerHeight - 160);
    return { x: r.x + Math.min(r.width / 2, 120), y: Math.min(top + 20, (top + bottom) / 2) };
  })()`);
  if (!box) throw new Error(`No message to hold: ${start}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...box });
  await page.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    ...box,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await sleep(700);
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    ...box,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  await sleep(700);
};

/** Open one of Acme Site's conversations by its title, from the switcher. */
const openSiteConversation = (title) => async (page) => {
  await page.goto(`${WEB}/conversations?id=site`);
  await page.waitFor(
    `document.body.innerText.includes(${JSON.stringify(title)})`,
    20_000,
    'the list'
  );
  await page.clickText(title);
  await sleep(1800);
};

const HOURS = 'Update the winter opening hours';
const HOURS_ASK = 'Update the winter opening hours: closed';

/** Whether Catch up's bottom bar has a button labelled `label`. */
const CATCHUP_HAS = (label) =>
  `!![...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === ${JSON.stringify(label)})`;

/** Ask the mock Mac to do what the desk would (`--probe` only). */
const desk = (what) => async () => {
  await fetch(`${MOCK}/dev/probe?do=${what}`);
  await sleep(1500);
};

/** Scroll until an element whose own text contains `text` is in view. */
const scrollToIncludes = (text) => async (page) => {
  await page.eval(FIND_SCROLLER);
  for (let i = 0; i < 20; i++) {
    const seen = await page.eval(`(() => {
      const el = [...document.querySelectorAll('body *')].filter((e) => e.innerText?.includes(${JSON.stringify(text)})).pop();
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      return true;
    })()`);
    if (seen) return sleep(600);
    await page.eval(
      'window.__qaScroller && (window.__qaScroller.scrollTop -= window.__qaScroller.clientHeight * 0.6)'
    );
    await sleep(400);
  }
  throw new Error(`never found "${text}"`);
};

/** The states the other phases miss (`--probe`, dev/mock-probe.ts). */
const PROBE = [
  // docs/design/failure-states.md: each failure with its one fix.
  {
    name: 'probe-failure-offline',
    route: '/chat/offline',
    ready: 'Stock Check',
    check:
      'The network went mid-turn: a red card headed “Didn’t finish”, the Mac’s sentence once under it (“Claude Code couldn’t reach Anthropic over the network. Retry once this Mac is back online.”), and Retry (sends “Check stock levels…” again); no raw error',
  },
  {
    name: 'probe-failure-gone',
    route: '/chat/gone',
    ready: 'Invoicer',
    check:
      'Its engine is gone: “Claude Code isn’t installed”, the note “Install Claude Code on your Mac, then send it again.”, Connection details; no os error',
  },
  {
    name: 'probe-failure-signed-out',
    route: '/chat/signedout',
    ready: 'Returns',
    check:
      'Signed out: “Claude Code is signed out”, the note “Sign in to Claude Code on your Mac, then send it again.”, Connection details',
  },
  {
    name: 'probe-needs-you-failures',
    route: '/catch-up',
    ready: 'Catch up',
    act: () => sleep(1500),
    pages: 3,
    check:
      'Each failure row says its state once as the title (“Didn’t finish”, “Not installed”, “Signed out”) and the reason under it, never “Didn’t finish” twice',
  },
  {
    name: 'probe-catch-up',
    route: '/catch-up',
    ready: 'Catch up',
    act: () => sleep(1500),
    pages: 2,
    check:
      'Catch up: risky requests (Temp Helper’s delete, Deploys’ production deploy) wear the warning icon and say Review, never Allow on the row; only short low-risk ones are answered in place; the 19-line script says Review; step-in and crossover open',
  },
  {
    name: 'probe-request-risky',
    route: '/request?agent=doomed&id=doomed_001',
    ready: 'Request',
    act: () => sleep(1200),
    check:
      'A request the Mac marked risky, in full: the warning icon on the card, “rm -r ~/Exports/2024”, Deny outlined and Allow the neutral answer, as on every request (the warning icon says it is risky, never a red Allow)',
  },
  {
    name: 'probe-request-long',
    route: '/request?agent=script&id=script_001',
    ready: 'Request',
    act: () => sleep(1200),
    pages: 2,
    check:
      'Request in full: every one of the 19 lines (no “Show all”), Deny · Allow pinned at the bottom',
  },
  // The two screens a request is answered on, at the largest text size: the
  // words wrap rather than clip, and Deny · Allow stay whole and reachable.
  ...[
    {
      name: 'probe-needs-you-largest',
      to: '/catch-up',
      ready: 'Catch up',
      pages: 2,
      check:
        'Needs you at Largest: names, titles and lines wrap with nothing cut through; Deny · Allow and Review whole, never squeezed into one line',
    },
    {
      name: 'probe-request-risky-largest',
      to: '/request?agent=doomed&id=doomed_001',
      ready: 'Request',
      pages: 2,
      check:
        'The risky request at Largest: the command wraps, the warning icon beside the title, Deny and Allow side by side or stacked, each label whole',
    },
    // Tonight's new cards at the largest size.
    {
      name: 'probe-crossover-largest',
      to: '/chat/ledger',
      ready: 'Carry on with Claude Code',
      pages: 2,
      check:
        'The crossover card at Largest: the question and its paragraph wrap (scrolling inside the card when it can’t fit), Wait · Just this time · Always a row each inside the card’s edges',
    },
    {
      name: 'probe-step-in-largest',
      to: '/chat/browse',
      ready: 'This sign-in used the old browser',
      check: 'The retired step-in line at Largest: one muted line that wraps whole, no buttons',
    },
    {
      name: 'probe-agents-largest',
      to: '/agents',
      ready: 'Chief of Staff',
      pages: 2,
      check:
        'Agents at Largest: the usage glance’s figure and refill chip whole (wrapping, never cut through), rows stacked with name over line',
    },
    {
      name: 'probe-usage-largest',
      to: '/usage',
      ready: 'Usage',
      pages: 3,
      check:
        'Usage at Largest: the headline, the next refill, each account row’s figure and chip whole; the controls’ labels flush with the choice',
    },
  ].map(({ to, ready, ...shot }) => ({
    ...shot,
    route: '/settings',
    ready: 'Largest',
    act: async (page) => {
      await scrollToText('Largest')(page);
      await page.clickText('Largest');
      await sleep(400);
      await page.goto(`${WEB}${to}`);
      await page.waitFor(
        `document.body.innerText.includes(${JSON.stringify(ready)})`,
        20_000,
        ready
      );
      await sleep(1500);
    },
    after: async (page) => {
      await page.goto(`${WEB}/settings`);
      await page.waitFor(`document.body.innerText.includes('Largest')`, 20_000, 'Largest');
      await scrollToText('Largest')(page);
      await page.clickText('Default');
      await sleep(400);
    },
  })),
  {
    name: 'probe-fifty',
    route: '/agents',
    ready: 'Chief of Staff',
    pages: 4,
    check:
      'Fifty agents: the list scrolls, every row one line of name over its line, the long-named one cut with an ellipsis (never over its time); Browser Helper, Deploys and Temp Helper waiting on you',
  },
  {
    name: 'probe-long-chat',
    route: '/chat/long',
    ready: 'supplier thread',
    pages: 3,
    check:
      'A very long agent name in the header (cut, not wrapping over the buttons); a long question and a fifteen-paragraph reply that wrap and scroll',
  },
  {
    name: 'probe-long-sheet',
    route: '/agent/long',
    ready: 'Regional Wholesale',
    check: 'The agent sheet with a very long name and role: both wrap in full, nothing overlaps',
  },
  {
    name: 'probe-step-in',
    route: '/chat/browse',
    ready: 'This sign-in used the old browser',
    check:
      'An old step-in card, closed: one muted line, “This sign-in used the old browser; ask again”; no card, no Allow, no Deny',
  },
  {
    name: 'probe-draft-card',
    route: '/chat/mailer',
    ready: 'Send this email?',
    act: () => sleep(1200),
    check:
      'An email draft in the chat: the agent’s reply is an outlined bubble (yours is filled), then the card “Send this email?” with To, CC, Subject, the exact words, Discard · Edit · Send (Send neutral), and Draft in Gmail',
  },
  {
    name: 'probe-queued',
    route: '/chat/queuer',
    ready: 'checkout totals',
    act: () => sleep(1200),
    check:
      'A message sent while the agent works: under your bubble one quiet “Next · after this one” with a Send now action, the one working line, and nothing else (no “Keeps running…” line)',
  },
  {
    name: 'probe-working',
    route: '/chat/worker',
    ready: 'In Chrome on linkedin.com',
    act: () => sleep(1200),
    check:
      'The working row: the agent’s key and “In Chrome on linkedin.com” with its timer after 8s, no step count',
  },
  {
    name: 'probe-working-quiet',
    route: '/chat/quietw',
    ready: 'Still working',
    act: () => sleep(1200),
    check: 'Quiet for over a minute: “Still working” and the time, no shimmer',
  },
  {
    name: 'probe-stale-card',
    route: '/chat/stale',
    ready: 'Ship the price fix',
    act: desk('desk-answer'),
    check:
      'Answered on the desk while open here: the card is a receipt (“Allowed”), no buttons, and Deploys is working',
  },
  {
    name: 'probe-deleted',
    route: '/chat/doomed',
    ready: 'Delete files',
    act: desk('delete'),
    check:
      'Deleted on the desk while its card was open here: “This agent was removed”, nothing to answer or send',
  },
  {
    name: 'probe-mid-turn',
    route: '/chat/builder',
    ready: 'gift-card',
    check: 'Builder working (the live line), its header saying “on Work”',
  },
  {
    // Settings opens Usage on a Mac that serves it: the accounts live there.
    name: 'probe-accounts',
    route: '/usage',
    ready: 'Usage',
    act: scrollToText('Accounts'),
    check:
      'Accounts, one list per engine: the three Claude accounts, sam@example.com in use; Work out of usage with when it refills and Builder running only on it; Personal not signed in; each row opens its own page',
  },
  {
    // Missions: the desk's page as a card, from the shared rules. One running
    // with something waiting on the user, one paused at its share, one ready.
    name: 'probe-mission-running',
    route: '/missions?id=m-standard',
    ready: 'Usage to spend',
    check:
      'Running, day 2: “11 of 20 leads with a call booked”, 11 of 20 ticks lit; Claude Code “About 11% of about 30%”, Codex “About 10% of about 50%”; Waiting on you with one ask and a real Review button; three agents with their engines; the note “It stops at about 30% of Claude’s week, 50% of Codex’s week, or on …”; Pause',
  },
  {
    name: 'probe-mission-over-cap',
    route: '/missions?id=m-over-cap',
    ready: 'Usage to spend',
    check:
      'Neutral banner (grey outline, never amber) “Reached about 30% of Claude’s week” with Add 10% of Claude and Stop here; Claude’s share “About 31% of about 30% · over” in ink with a grey sliver beyond the marker (never amber); agents say Paused',
  },
  {
    name: 'probe-mission-asleep',
    route: '/missions?id=m-asleep',
    ready: 'Usage to spend',
    check:
      'Chip and banner both say “Paused while your Mac sleeps”, no buttons and no Pause; the last numbers read; never “Running”',
  },
  {
    name: 'probe-mission-blocked',
    route: '/missions?id=m-blocked',
    ready: 'Usage to spend',
    check:
      'Red-outlined banner “Can’t read Native OS” saying who it affects and that usage isn’t being spent, with Reconnect Native OS and Pause mission',
  },
  {
    name: 'probe-mission-new',
    route: '/mission-new',
    ready: 'What do you want to be true?',
    check:
      'One question to a screen: “Question 1 of 5”, “What do you want to be true?”, one box, Next; no other fields on the screen',
  },
  {
    name: 'probe-mission-new-summary',
    route: '/mission-new?id=m-draft',
    ready: 'Start mission',
    check:
      'A saved draft reopened on its summary card: the goal, two criteria, “Codex: about 40% of its week”, then Start mission, Save for later and, if Start is off, the reason in a muted line',
  },
  {
    // Real taps through the phone's set-up: with no criterion Start is off,
    // says why, and a tap on it does nothing.
    name: 'probe-mission-new-start-off',
    route: '/mission-new',
    ready: 'What do you want to be true?',
    check:
      'The summary card with a goal and no criterion: Start mission is dimmed, Save for later is on, and the muted line says “Add what counts as done”',
    act: async (page) => {
      await page.type('Clean up the support inbox', 'textarea');
      for (let i = 0; i < 5; i++) {
        await page.clickText('Next');
        await sleep(500);
      }
      await page.waitFor(
        `document.body.innerText.includes('Save for later')`,
        10_000,
        'the summary'
      );
      const off = await page.eval(`(() => {
        const el = [...document.querySelectorAll('body *')].filter((e) => e.innerText?.trim() === 'Start mission').pop();
        let n = el;
        while (n) {
          if (n.getAttribute?.('aria-disabled') === 'true' || n.disabled) return true;
          n = n.parentElement;
        }
        return false;
      })()`);
      if (!off) throw new Error('Start mission was not disabled with no criterion');
      if (!(await page.eval(`document.body.innerText.includes('Add what counts as done')`))) {
        throw new Error('no reason line under the buttons');
      }
      await page.clickText('Start mission').catch(() => {});
      await sleep(600);
      if (!(await page.eval(`document.body.innerText.includes('Save for later')`))) {
        throw new Error('a tap on a disabled Start left the summary');
      }
    },
  },
  {
    // Save for later, then reopen the draft from the list: the fields come back.
    name: 'probe-mission-new-save-reopen',
    route: '/mission-new',
    ready: 'What do you want to be true?',
    check:
      'A draft saved and reopened from the Missions list: the summary card has the goal “Answer the easy support emails” and the criterion “Inbox under 20 unread”, Start mission on, no reason line',
    act: async (page) => {
      await page.type('Answer the easy support emails', 'textarea');
      await page.clickText('Next');
      await sleep(500);
      await page.clickText('Add what counts as done');
      await sleep(500);
      await page.type('Inbox under 20 unread', 'input[aria-label="Criterion 1"]');
      for (let i = 0; i < 4; i++) {
        await page.clickText('Next');
        await sleep(500);
      }
      await page.waitFor(
        `document.body.innerText.includes('Save for later')`,
        10_000,
        'the summary'
      );
      if (
        await page.eval(
          `document.body.innerText.includes('Add a goal') || document.body.innerText.includes('Add what counts as done')`
        )
      ) {
        throw new Error('Start was offered a reason with a goal, a criterion and a share');
      }
      await page.clickText('Save for later');
      await sleep(1200);
      await page.goto(`${WEB}/missions`);
      await page.waitFor(`document.body.innerText.includes('Draft ·')`, 15_000, 'the draft row');
      await page.clickWhere(
        `() => [...document.querySelectorAll('body *')].filter((e) => e.innerText?.trim().startsWith('Draft ·') && e.innerText.includes('Answer the easy') && e.getBoundingClientRect().width).pop()`,
        'the draft row'
      );
      await page.waitFor(
        `document.body.innerText.includes('Start mission')`,
        15_000,
        'the summary again'
      );
      if (await page.eval(`document.body.innerText.includes('Choose how much usage to spend')`)) {
        throw new Error('the reopened draft lost its usage share');
      }
      for (const want of [
        'Answer the easy support emails',
        'Inbox under 20 unread',
        'about 30% of its week',
      ]) {
        if (!(await page.eval(`document.body.innerText.includes(${JSON.stringify(want)})`))) {
          throw new Error(`the reopened draft lost "${want}"`);
        }
      }
    },
  },
  {
    name: 'probe-mission-done',
    route: '/missions?id=m-done',
    ready: 'Usage to spend',
    check:
      'Ready for review, “Took 2 days 6 hours”: “Your call” with Accept; 20 of 20; the note “It used about 11% of Claude’s week, 10% of Codex’s week. Nothing more is spent.”; agents say Done',
  },
  {
    name: 'probe-runs-on',
    route: '/controls?id=builder',
    ready: 'Builder',
    act: scrollToText('RUNS ON'),
    check:
      'Runs on: Any account, then the three Claude accounts, Work ticked and “out of usage now”; Personal says “Not signed in”',
  },
  {
    name: 'probe-quiet-hours',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Sweep the shop inbox'),
    check:
      'Quiet hours: the ask, the Chief’s one line saying what is set, then the routine’s line (“Routine · late, was due …”, as the desk says it) and its answer saying it waited',
  },
  {
    name: 'probe-chief-decision-open',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Which fix first?'),
    check:
      'The Chief’s 2 of 3: its words, three pictures in a row with captions, no radio filled in, then “CHIEF · FOR ACME SITE”, “Which fix first?”, A first with “Chief’s pick”, its example and “Why: …”, B and C, the Other field, the Not now line and a quiet Not now',
  },
  {
    name: 'probe-chief-decision-later',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('C · Hero crop'),
    check:
      'The open 2 of 3 lower down: C’s row, the “Other: type or dictate your own” field, the line “Not now keeps this open. Nothing is sent, published or spent until you pick.” and a quiet Not now at the right',
  },
  {
    name: 'probe-chief-decision-typed',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Sent to Lead Gen'),
    check:
      'The Chief’s 3 of 3: “CHIEF · FOR LEAD GEN”, the user’s own words ticked on the card, no bubble repeating them, then the quiet “Sent to Lead Gen: “Lead with Globex, mention their June launch””',
  },
  {
    name: 'probe-chief-already-answered',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Already answered'),
    check:
      'The Vercel question answered and “Sent to Native App: “Vercel””, the user’s “What is open for Native App?”, then one quiet line in the same weight: “Already answered: Vercel (2 days ago, in Chief of Staff)”. No new card.',
  },
  {
    name: 'probe-chief-decision-parked',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: async (page) => {
      await scrollToIncludes('C · Hero crop')(page);
      await page.eval(`document.querySelector('[data-testid="block-not-now"]')?.click()`);
      await sleep(800);
    },
    check:
      'The open 2 of 3 after Not now: still open with no row filled in (only the “Chief’s pick” tag on A), the Not now line, and a quiet “Parked” where the button was; nothing sent',
  },
  {
    name: 'probe-chief-decision-sent',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Sent to Native App'),
    check:
      'The Chief’s 1 of 3: “CHIEF · FOR NATIVE APP”, Vercel ticked as the answer, no “Vercel” bubble, then the quiet “Sent to Native App: “Vercel”” and “2 of 3”',
  },
  {
    name: 'probe-chief-copies',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('needs a secret'),
    check:
      'Another agent’s card in the Chief’s chat: Ops’s small key and name over its “Send an email · Gmail” card with Deny and Allow, no empty bubble above it; then the quiet line “Ops needs a secret. Open its chat to enter it.” with no field',
  },
  {
    name: 'probe-morning-brief',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Your checks'),
    check:
      'The morning brief: one reply from the Chief, its first line the gist (“Morning brief, Monday 9 November: 1 card waits for you, …”), then bold Needs you / Didn’t work / Today / Since yesterday / Usage / Your checks, each a few bullets; the calendar items nested; “9:30”, never “9\\:30”; the Gmail line says it couldn’t check and why. No link',
  },
  {
    name: 'probe-crossover',
    route: '/chat/ledger',
    ready: 'Carry on with Claude Code',
    check:
      'The crossover card, as the desk draws it: a swap icon, “Your Codex account is out until …. Carry on with Claude Code until then?”, the paragraph, then Wait and Just this time outlined and Always neutral strong, last; no ⋯, no Allow or Deny',
  },
  {
    name: 'probe-crossover-answered',
    route: '/chat/ledger',
    ready: 'Carry on with Claude Code',
    act: async (page) => {
      await sleep(900);
      await page.clickWhere(
        `() => [...document.querySelectorAll('body *')].filter((e) => e.innerText?.trim() === 'Always' && e.getBoundingClientRect().width).pop()`,
        'Always'
      );
      await sleep(1800);
    },
    check:
      'Answered Always: the card is one receipt, “Always · carrying on with Claude Code whenever Codex is out” (the desk’s words)',
  },
  {
    name: 'probe-carried',
    route: '/usage',
    ready: 'Usage',
    act: scrollToText('Codex'),
    check:
      'Usage → Accounts, under the Codex heading: a neutral pill “Codex out · on Claude Code until …” (never amber), then its account, out of usage',
  },
  {
    name: 'probe-slack',
    route: '/chat/launch',
    ready: 'Reply in Slack?',
    check:
      'An ask from Slack: the bubble with “From Slack · #launch” under it, the reply, the “Reply in Slack?” card quoting the exact words with ⋯ · Deny · Allow (neutral), and the quiet line “Sam asked in Slack …”',
  },
];

/** The same Mac after a restart cut Builder's turn off (`--probe --restarted`). */
const PROBE_RESTARTED = [
  {
    name: 'probe-restarted',
    route: '/chat/builder',
    ready: 'gift-card',
    check:
      'After the Mac restarted mid-turn: no live line, the turn ends on “Interrupted: the app closed while this agent was working…” with Continue, never Retry',
  },
  // Last: the desk removes this phone (in memory only; the next theme's Mac still knows it).
  {
    name: 'probe-revoked-connection',
    route: '/connection',
    ready: 'This phone',
    act: async () => {
      await fetch(`${MOCK}/dev/probe?do=revoke`);
      await sleep(3000);
    },
    check:
      'Removed on the desk: “Not paired any more”, the app’s sentence (“Your agents are still on … Pair again to see them here.”), never the Mac’s raw refusal; the one button is Pair again, no Open Tailscale',
  },
];

/** Tap the Agents home's status row, whatever it says. */
const tapStatusRow = (page) =>
  page.clickWhere(`() => document.querySelector('[aria-label^="Status: "]')`, 'the status row');

const HIDE_TAB_PILL = `(() => {
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    const t = e.innerText || '';
    if (r.top < 120 && r.height > 30 && r.height < 90 && t.includes('Catch up') && t.includes('Projects'))
      e.style.visibility = 'hidden';
  }
  // The large title floats over the list's first row on the web (iOS draws it above).
  const list = document.querySelector('[aria-label^="Status: "]');
  if (list) list.closest('div').parentElement.style.marginTop = '64px';
})()`;

/** Connected, everything the mock seeds. */
const LIVE = [
  {
    name: 'agents',
    route: '/agents',
    ready: 'Chief of Staff',
    check:
      'Chief and pinned, then by activity, what needs you first; no “N agents need your OK” bar (the Catch up tab counts it); each waiting row keeps only its own label. Above them, the usage glance as the desk sidebar says it',
  },
  {
    name: 'projects',
    route: '/projects',
    ready: 'acme-site',
    check: 'Project list, sessions per project',
  },
  { name: 'search', route: '/search', check: 'Empty search' },
  {
    name: 'catch-up',
    route: '/catch-up',
    ready: 'Catch up',
    act: () => sleep(1500),
    pages: 3,
    check:
      'Catch up: "N things need you", then one card per agent (its key, name, count), its rows one line of what is asked and one of why; the tab badge is the number of rows; short low-risk ones Deny · Allow (neutral, compact), risky or long ones Review, keys/logins their own action, copies Discard · Keep changes; then "Since you last caught up" from real records',
  },
  {
    // The Chief's live review slot (designs/needs-you-one/spec.md, "Phone").
    name: 'chief-top-request',
    route: '/chat/chief',
    ready: 'asks',
    act: () => sleep(1500),
    check:
      'The Chief’s chat, at its newest end above the composer: “<Agent> asks” with that agent’s key, its own card with its normal answers (or Open for a key or login), and “N more in Catch up” under it; no amber, no glow, one card only',
  },
  {
    name: 'catchup-first',
    route: '/one-at-a-time',
    ready: 'Catch up',
    act: () => sleep(1200),
    check:
      'Catch up: "N left", the bar, one card; Deny · Allow (neutral, never red) over Open chat · Later',
  },
  {
    name: 'catchup-approval',
    route: '/one-at-a-time',
    ready: 'Catch up',
    act: async (page) => {
      await sleep(1000);
      // On to the first request answered right here: Allow · Deny under the thumb.
      for (let i = 0; i < 30; i++) {
        if (await page.eval(CATCHUP_HAS('Allow'))) break;
        await page.clickLabel('Later');
        await sleep(700);
      }
      await sleep(900);
    },
    check:
      'A request: what it said, the capped card, Allow (neutral) · Deny over Open chat · Later',
  },
  {
    name: 'usage-ring',
    route: '/chat/site',
    ready: 'Acme Site',
    act: () => sleep(1200),
    check: 'Header: the usage ring left of ⓘ, 38% of the 5-hour window',
  },
  {
    name: 'usage-sheet',
    route: '/usage?id=site',
    ready: 'Usage',
    act: () => sleep(1500),
    check:
      'Usage: context 90%, 5-hour with its pace line ("At this pace you’ll hit the limit in about an hour, before it resets at …" + "Estimate from 6 readings…"), weekly (All models, Opus), every account',
  },
  {
    name: 'usage-plan-controls',
    route: '/usage?id=site',
    ready: 'Usage',
    act: async (page) => {
      await sleep(1500);
      await scrollToText('Ideas for leftover usage')(page);
    },
    check:
      'Usage, under the accounts: "How agents use your limits" as a segmented Normal / Save / Use it all (the mode in force raised, neutral), its full name and one line under it; then "Ideas for leftover usage" with how many wait, a field with Add, and "Give agents something to do"',
  },
  {
    name: 'catchup-done',
    route: '/one-at-a-time',
    ready: 'Catch up',
    act: async (page) => {
      await sleep(1000);
      for (let i = 0; i < 90; i++) {
        if ((await page.text()).includes('You’re caught up')) break;
        // An offer at the end is answered (Not now): Later on it is the same
        // as on any card, but the answer is what a person would do there.
        const offer = (await page.text()).includes('An offer, no rush');
        await page.clickText(offer ? 'Not now' : 'Later').catch(() => page.clickText('Next'));
        await sleep(500);
        if (process.env.QA_DEBUG)
          console.log('catchup-done', i, (await page.text()).slice(0, 90).replace(/\n/g, ' | '));
      }
      await sleep(600);
    },
    check:
      'You’re caught up: a calm check, “While you were away” with what only happened (tap opens that chat), and Done',
  },
  {
    name: 'chat-chief',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    pages: 3,
    check: 'Import consent card: prose detail that wraps, a source line like the review card',
  },
  {
    name: 'chat-site',
    route: '/chat/site',
    ready: 'Acme Site',
    pages: 3,
    check: 'Task reply and Phone preview cards share title/source anatomy; card meta is quiet text',
  },
  {
    name: 'chat-design',
    route: '/chat/design',
    ready: 'Designer',
    pages: 2,
    check: 'Approvals, lines',
  },
  {
    name: 'chat-fin',
    route: '/chat/fin',
    ready: 'Finance',
    pages: 2,
    check: 'Secret card on a route that cannot carry secrets: note slot, hugging Deny',
  },
  {
    name: 'chat-ops',
    route: '/chat/ops',
    ready: 'Ops',
    pages: 2,
    check: '"Start of your conversation" is a Line with no stacked padding',
  },
  {
    name: 'chat-qa',
    route: '/chat/qa',
    ready: 'QA 2',
    pages: 2,
    check: 'Consecutive Lines collapse to the Line gap',
  },
  {
    name: 'chat-fixtures',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    pages: 6,
    check:
      'Every message kind: receipts, failure cards, diff tints span the box, To/From Ops, folded result line wraps',
  },
  {
    name: 'chat-groceries-order',
    route: '/chat/groceries',
    ready: 'Place order',
    pages: 1,
    check:
      'Groceries: the order request, two progress lines, and the card “Click “Place order” on walmart.com” with its spend line, Deny and Allow',
  },
  {
    name: 'chat-site-limit',
    route: '/chat/website',
    ready: 'pricing page',
    pages: 1,
    check:
      'Website: the pricing-page ask, “On it…”, then the usage-limit line with when it refills',
  },
  // Blocks (`show`): every kind, in one chat (dev/mock-blocks.ts).
  {
    name: 'blocks-chat',
    route: '/chat/blocks',
    ready: 'Blocks',
    pages: 10,
    check:
      'Every block kind: metric tiles with deltas and a sparkline, a two-series line chart with a legend, a stacked bar, a donut with its slices listed, a sortable table with Show all, facts, a checklist with its count, steps with done/current/failed marks, two callouts with icon and word, link chips with their domain, a tinted diff, an image; the comparison answered (Picked on Vercel), the choices and form still live with neutral answers',
  },
  {
    name: 'blocks-choices',
    route: '/chat/blocks',
    ready: 'Blocks',
    act: scrollToText('Which weekend works for the move?'),
    check:
      'Choices: the question, then one full-width row per option, its words left-aligned and never squeezed beside another; the field below still sends',
  },
  {
    // The Chief's unanswered decision (mock "2 of 3"): its choices are radios,
    // so the unchecked ring draws in radioBorder (3:1), not borderStrong.
    name: 'chief-radio-ring',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToIncludes('Which fix first?'),
    check:
      'The Chief’s 2 of 3: “Which fix first?” with its A, B and C rows; each unchecked radio has a clear grey ring (3:1 against the card), A marked “Chief’s pick”, no radio filled in',
  },
  {
    name: 'blocks-brief',
    route: '/chat/brief',
    ready: 'Brief',
    pages: 4,
    check:
      'The morning brief as one calm page: the gist, Needs you, an amber Didn’t work note, Today and Since yesterday tables (times and names never broken mid-word, counts under right-aligned headers), Usage, Your checks',
  },
  {
    name: 'blocks-tooltip',
    route: '/chat/blocks',
    ready: 'Blocks',
    act: async (page) => {
      await scrollToText('Signups per day')(page);
      await page.clickWhere(
        `() => document.querySelector('[data-testid="chart-plot"]')`,
        'a chart'
      );
      await sleep(500);
    },
    check:
      'Touching a chart: its column stands out (the others dim) and a tooltip names the day with every series’ value',
  },
  // Wide tables (dev/mock-tables.ts): a reply's, a table block and a result card's.
  {
    name: 'tables-chat',
    route: '/chat/tables',
    ready: 'Tables',
    pages: 4,
    check:
      'Three six-column vendor tables wider than the phone: the reply’s, the “Renewals next year” block and the one in the “Vendor renewals for 2027” result card. Each reads row by row: the vendor as the row’s title, then each column’s name beside its value; nothing runs past the right edge, and the sentences around them wrap normally',
  },
  {
    name: 'tables-scrolled',
    route: '/chat/tables',
    ready: 'Tables',
    act: async (page) => {
      await page.eval(FIND_SCROLLER);
      await tablesReadDown(page);
    },
    pages: 4,
    check:
      'Every wide table reads down, not sideways: Annual cost and Notes show in each row without any scrolling',
  },
  // A conversation's living page (dev/mock-page.ts): pinned above the messages.
  {
    name: 'page-chat',
    route: '/chat/budget',
    ready: 'Budget',
    act: async (page) => {
      await page.clickWhere(
        `() => document.querySelector('[data-testid="page-toggle"]')`,
        'the page’s fold'
      );
      await sleep(400);
    },
    check:
      'Opened: above the messages, a band a step off the chat (darker in light, lighter in dark): a down chevron and “November budget”, “Updated 3 min ago · v4” muted at the right and an unpin glyph; under it two flat metric tiles (a faint hairline, no lift, unlike a reply’s), an amber note about eating out, a table and a checklist, scrolling inside the band (at most 320pt); a hairline, then the chat',
  },
  {
    name: 'page-history',
    route: '/chat/budget',
    ready: 'Budget',
    act: async (page) => {
      await page.clickWhere(
        `() => document.querySelector('[data-testid="page-when"]')`,
        'the page’s Updated line'
      );
      await sleep(400);
    },
    check:
      'The page’s versions, newest first: “v4 · 3 min ago · by Log the day’s card spend” over what changed and the agent’s note, then v3, v2 and “Made the page — Started the month”; v4 marked as the one shown',
  },
  {
    name: 'page-folded',
    route: '/chat/budget',
    ready: 'Budget',
    check:
      'As a phone opens it: the page folded to its one line (chevron pointing right) on its tinted band; the chat takes the rest',
  },
  {
    name: 'chat-table',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    act: scrollToText('Lighthouse'),
    check:
      'The launch table: Check and Owner start-aligned; Score (98%, 100%, —, 1,204.5) right-aligned with its digits lined up, header too',
  },
  {
    name: 'result-tested',
    route: '/chat/site',
    ready: 'Acme Site',
    act: scrollToText('Watch live'),
    check:
      'A tested card: the outcome, what is broken, console errors, a paging strip of step screenshots with captions, Watch live as a text action',
  },
  {
    name: 'result-ask',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    act: scrollToText('Ask for changes'),
    check: 'A result card with Ask for changes (needs welcome.features)',
  },
  {
    name: 'result-many',
    route: '/chat/design',
    ready: 'Designer',
    act: scrollToText('Ten screens'),
    check: 'A result card of ten pictures: every picture shows in the grid, none an empty box',
  },
  // Showing the work: the Designer's café refresh (dev/mock-server.ts, "Moss & Co.").
  {
    name: 'show-compare',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await scrollToText('Side by side')(page);
      await sleep(2000);
    },
    check:
      'One card for a three-page visual result: Home / Menu / Visit switcher, a slider with Before and After tags and a grip, the caption, Side by side, Watch live and Ask for changes',
  },
  {
    name: 'show-side',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await scrollToText('Side by side')(page);
      await page.clickText('Menu');
      await sleep(300);
      await page.clickText('Side by side');
      await sleep(800);
    },
    check:
      'Menu page side by side: two pictures, each with its caption (Before; Menu, prices set larger), Slider to go back',
  },
  {
    name: 'show-checkpoint',
    route: '/chat/design',
    ready: 'Designer',
    act: scrollToText('Moss & Co. refresh · v1 · earlier version'),
    check:
      'The checkpoint (v1, “Partway through”) folds to a line under v2; the reply’s links are chips: After with Watch live, localhost:5173 a plain “Running on your Mac” chip',
  },
  {
    name: 'show-links',
    route: '/chat/design',
    ready: 'Designer',
    act: scrollToText('Running on your Mac · localhost:5173'),
    check:
      'Under the reply: “After · Running on your Mac · localhost:3401” with Watch live, then a plain chip for localhost:5173, no link, no arrow',
  },
  {
    name: 'show-gallery',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await scrollToText('Side by side')(page);
      await page.clickText('Menu');
      await sleep(300);
      await page.clickText('Side by side');
      await sleep(500);
      await page.clickLabel('Menu, prices set larger, image');
      await sleep(1800);
    },
    check:
      'The viewer on the Menu after-shot: Done, “n of N” counter, Share, the caption “Menu, prices set larger” over black; swiping pages to the other pictures in the chat',
    after: async (page) => {
      await page.clickText('Done').catch(() => {});
      await sleep(500);
    },
  },
  // Dictation against the scripted recognizer (dev/web/expo-speech-recognition.ts).
  {
    name: 'dictation-listening',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.clickLabel('Dictate');
      await sleep(2300);
    },
    check:
      'Listening: one row, no words and nothing above it: × in the +’s place, “● 0:0x” then the waveform, then Stop and Send (accent); no mic',
    after: async (page) => {
      await page.clickLabel('Cancel dictation').catch(() => {});
      await sleep(600);
    },
  },
  {
    name: 'dictation-done',
    // A chat no later shot opens: the kept words are its draft until sent.
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await page.clickLabel('Dictate');
      // The sentence, then three seconds of quiet: it stops by itself.
      await sleep(9500);
    },
    check: 'Stopped by the silence: the whole sentence in the field, normal ink, mic and Send back',
    after: async (page) => {
      await page.clickLabel('Send').catch(() => {});
      await sleep(800);
    },
  },
  // The computer writes it out again (dictation.transcribe; the mock answers in 1 s).
  {
    name: 'dictation-tidying',
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await page.clickLabel('Dictate');
      await sleep(5500);
      await page.clickLabel('Stop dictating');
      await sleep(250);
    },
    check:
      'Stopped, the computer writing it out: one row, “Tidying…” once between × and Stop/Send (no dot, no wave, nothing above the composer); Stop dimmed',
    after: async (page) => {
      await page.clickLabel('Cancel dictation').catch(() => {});
      await sleep(600);
    },
  },
  // The better words arriving: only the changed words swap, lit for a moment.
  {
    name: 'dictation-swapping',
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await page.clickLabel('Dictate');
      await sleep(5500);
      await page.clickLabel('Stop dictating');
      await sleep(1500);
    },
    check:
      'Still tidying or just in: the card says Tidying…, or the written-out words have appeared in the field; never the rough live words',
    after: async (page) => {
      await page.clickLabel('Send').catch(() => {});
      await sleep(800);
    },
  },
  {
    name: 'dictation-tidied',
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await page.clickLabel('Dictate');
      await sleep(5500);
      await page.clickLabel('Stop dictating');
      await sleep(2500);
    },
    check:
      'The written-out words in the field (“…for Thursday and send it to me first?”, no comma), editable; no Undo line',
    after: async (page) => {
      await page.clickLabel('Send').catch(() => {});
      await sleep(800);
    },
  },
  {
    name: 'dictation-long',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.eval(`globalThis.__qaDictation = { long: true }`);
      await page.clickLabel('Dictate');
      await sleep(5200);
    },
    check:
      'A long dictation while listening: still no words, only “● 0:0x” and the waveform beside Stop and Send',
    after: async (page) => {
      await page.clickLabel('Cancel dictation').catch(() => {});
      await page.eval(`globalThis.__qaDictation = {}`);
      await sleep(600);
    },
  },
  {
    name: 'dictation-long-done',
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await page.eval(`globalThis.__qaDictation = { long: true }`);
      await page.clickLabel('Dictate');
      await sleep(5000);
      await page.clickLabel('Stop dictating');
      await sleep(800);
    },
    check:
      'Stopped, keep editing: the paragraph in the field at the same width it had while listening, no row over it, mic and Send back; still on its last line, the top lines fading out',
    after: async (page) => {
      await page.eval(`globalThis.__qaDictation = {}`);
      await page.clickLabel('Send').catch(() => {});
      await sleep(800);
    },
  },
  // The same two at Largest: the field's lines grow with the words, and still follow the end.
  ...[
    { name: 'dictation-long-largest', stop: false },
    { name: 'dictation-long-done-largest', stop: true },
  ].map(({ name, stop }) => ({
    name,
    route: '/settings',
    ready: 'Largest',
    act: async (page) => {
      await scrollToText('Largest')(page);
      await page.clickText('Largest');
      await sleep(400);
      // The Designer's chat, idle (Finance is still answering the shot before's Send).
      await page.goto(`${WEB}/chat/design`);
      await page.waitFor(`document.body.innerText.includes('Designer')`, 20_000, 'Designer');
      await sleep(1500);
      await page.eval(`globalThis.__qaDictation = { long: true }`);
      await page.clickLabel('Dictate');
      await sleep(5000);
      if (stop) {
        await page.clickLabel('Stop dictating');
        await sleep(800);
      }
    },
    check: stop
      ? 'Largest, stopped: the paragraph at the large size, its last line in view, the top lines fading out, no line cut through'
      : 'Largest, listening: the newest words on the last line in view, the top lines fading out, Stop and Send on the last line',
    after: async (page) => {
      if (!stop) await page.clickLabel('Cancel dictation').catch(() => {});
      await page.eval(`globalThis.__qaDictation = {}`);
      if (stop) {
        // Clear the kept words rather than send them, so the Designer stays idle for later shots.
        await page.eval(`document.querySelector('textarea')?.select()`);
        await page.send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
        });
        await page.send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
        });
      }
      await sleep(800);
      await page.goto(`${WEB}/settings`);
      await page.waitFor(`document.body.innerText.includes('Largest')`, 20_000, 'Largest');
      await scrollToText('Largest')(page);
      await page.clickText('Default');
      await sleep(400);
    },
  })),
  {
    name: 'dictation-denied',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.eval(`globalThis.__qaDictation = { deny: true }`);
      await page.clickLabel('Dictate');
      await sleep(900);
    },
    check:
      'Permission refused: the plain line over the field and an Open Settings chip; the mic still there',
    after: async (page) => {
      await page.eval(`globalThis.__qaDictation = {}`);
    },
  },
  // A voice message: the mic held (pressed, not let go) while the scripted recognizer hears.
  {
    name: 'voice-held',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      const box = await page.eval(`(() => {
        const el = [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === 'Dictate');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      if (!box) throw new Error('No mic to hold');
      globalThis.__qaHeld = box;
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...box });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...box,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await sleep(2600);
    },
    check:
      'Held: the field keeps its capsule shape with the words streaming in (the last lighter), the mic is the accent and still under the finger, no ×/Stop/Send, and the line over the field says “Let go to send · slide away to cancel”',
    after: async (page) => {
      // Slide away before letting go: nothing is sent, so the Designer stays idle.
      const box = globalThis.__qaHeld;
      const away = { x: box.x - 160, y: box.y - 160 };
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...away, buttons: 1 });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...away,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(800);
    },
  },
  // Listen: hold a reply, pick Listen; the web's voice is a silent stand-in (dev/web/expo-speech.ts).
  {
    name: 'listen-reading',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      const box = await page.eval(`(() => {
        const rows = [...document.querySelectorAll('[tabindex="0"]')].filter(
          (e) => (e.innerText ?? '').trim().length > 40 && !e.querySelector('textarea') && e.getBoundingClientRect().height > 20
        );
        const el = rows.pop();
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x + Math.min(r.width / 2, 120), y: r.y + Math.min(r.height / 2, 20) };
      })()`);
      if (!box) throw new Error('No reply to hold');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...box });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        ...box,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });
      await sleep(700);
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        ...box,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(600);
      await page.clickText('Listen');
      await sleep(600);
    },
    check:
      'Reading aloud: a bar over the composer with the speaker icon, “Reading aloud”, a line saying how to pause (or, on Android, media volume), and an ✕ to stop',
    after: async (page) => {
      await page.clickLabel('Stop reading').catch(() => {});
      await sleep(400);
    },
  },
  // Talk (app/talk.tsx): the hands-free loop, against the scripted recognizer and the
  // silent voice. The sentence takes about 4.5 s, then 1.2 s of quiet starts the countdown.
  ...[
    {
      name: 'talk-listening',
      wait: 2600,
      check:
        'Talk, listening: Brief’s big key and name, “Listening”, the waveform moving in the accent, the words arriving as the last line under “You”; Send now and End at the foot',
    },
    {
      name: 'talk-countdown',
      wait: 6400,
      check:
        'Counting down after the quiet: “Sending in 1” or “2”, a filling bar (none under Reduce Motion), Cancel and Send now side by side; the whole sentence as the last line',
    },
    {
      name: 'talk-speaking',
      wait: 15000,
      check:
        'The reply being read: “Brief is speaking · tap to talk”, the sent sentence and the reply as the last lines, Talk now and End; the waveform settled to dots',
    },
    {
      name: 'talk-approval',
      // Its own agent: the speaking shot's turn may still be landing on Brief.
      agent: 'blocks',
      words: 'Please deploy the new build',
      wait: 9000,
      check:
        'A card paused it: “Blocks needs your OK”, the line saying approvals are answered with a tap, never by voice; Open the request (neutral) and End; no countdown, no listening',
    },
  ].map(({ name, wait, check, words, agent = 'brief' }) => ({
    name,
    // Brief and Blocks: no card waiting in the mock (most agents have one, which opens Talk paused).
    // `qaSay`: what the scripted recognizer hears (dev/web/expo-speech-recognition.ts).
    route: `/talk?id=${agent}${words ? `&qaSay=${encodeURIComponent(words)}` : ''}`,
    ready: 'Talk',
    act: async () => {
      await sleep(wait);
    },
    check,
    after: async (page) => {
      // A card left waiting would pause the next shot: deny it, then end.
      if (words) {
        await page.clickText('Open the request').catch(() => {});
        await sleep(600);
        await page.clickText('Deny').catch(() => {});
        await sleep(800);
      }
      await page.clickLabel('End Talk').catch(() => {});
      await sleep(600);
    },
  })),
  // The composer's shapes, as Claude's own input: one capsule empty, a card with words.
  {
    name: 'composer-empty',
    route: '/chat/design',
    ready: 'Designer',
    check:
      'One glass capsule: the round + inside it at the left, the placeholder, the mic, Send dimmed',
  },
  {
    name: 'composer-typed',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.type(
        'Can you pull last week’s numbers together for the Monday review, and flag anything that moved more than ten percent? A short note per line is plenty.'
      );
      await sleep(700);
    },
    check:
      'A card: the words across its whole width on top; under them + and the engine chip at the left, the mic and Send (accent) at the right',
    after: clearField,
  },
  {
    name: 'composer-attachments',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.type('Here are the two receipts');
      // The draft reaches the disk, then gets two files the Mac already holds, and comes back.
      await sleep(1200);
      await page.eval(`(() => {
        const key = Object.keys(localStorage).find((k) => k.includes('drafts-'));
        if (!key) return false;
        const all = JSON.parse(localStorage.getItem(key));
        const swatch = (c) => 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="' + c + '"/><rect x="20" y="24" width="80" height="10" fill="white"/><rect x="20" y="44" width="56" height="10" fill="white"/></svg>');
        all.design.files = [
          { blobId: 'qa-b1', uri: swatch('#7a8ca3'), name: 'receipt.png', mime: 'image/png', size: 2048, stagedAt: Date.now() },
          { blobId: 'qa-b2', uri: 'file:///qa/invoice.pdf', name: 'invoice-0412.pdf', mime: 'application/pdf', size: 4096, stagedAt: Date.now() },
        ];
        localStorage.setItem(key, JSON.stringify(all));
        // Leaving the page writes the draft as the app holds it (no files): not this time.
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (k === key) return;
          return set.call(this, k, v);
        };
        return true;
      })()`);
      await page.goto(`${WEB}/chat/design`);
      await page.waitFor(`document.body.innerText.includes('Designer')`, 20_000, 'Designer');
      await sleep(1800);
    },
    check:
      'The card with the two files at its top, each with a small ×, the words under them, the row under those',
    after: async (page) => {
      // One at a time: a tile leaving animates, and the next is found once it's gone.
      await page.clickLabel('Remove receipt.png').catch(() => {});
      await sleep(500);
      await page.clickLabel('Remove invoice-0412.pdf').catch(() => {});
      await sleep(500);
      await clearField(page);
    },
  },
  {
    name: 'composer-queued',
    route: '/chat/ops',
    ready: 'Ops',
    act: async (page) => {
      // Ops is mid-turn in the mock (queued behind the cap): what's typed waits for it.
      await page.type('and then the weekly summary');
      await sleep(500);
    },
    check:
      'Working, with words: “Ops reads it when it’s done with this one” full width over the field from its left edge, Send now at its right; in the field the mic, Stop and Send',
    after: clearField,
  },
  {
    name: 'dictation-working',
    route: '/chat/ops',
    ready: 'Ops',
    act: async (page) => {
      // Ops is mid-turn: the mic is still there, and what's said queues as typing does.
      await page.clickLabel('Dictate');
      await sleep(2300);
    },
    check:
      'Dictating while the agent works: the card with the words streaming, ×, the waveform, Stop and Send; the queued line over it',
    after: async (page) => {
      await page.clickLabel('Cancel dictation').catch(() => {});
      await sleep(600);
    },
  },
  {
    name: 'bar-revising',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    act: async (page) => {
      await scrollToText('Ask for changes')(page);
      await page.clickText('Ask for changes');
      await sleep(1200);
    },
    check: '"Changes to …" bar above the composer',
    after: async (page) => {
      await page.clickLabel("Don't ask for changes");
      await sleep(800);
    },
  },
  {
    name: 'conversations-sheet',
    route: '/conversations?id=site',
    ready: 'Update the winter opening hours',
    check:
      'Conversations sheet: one line on shared memory, New conversation with a plus, a search field, then Rebuild the Acme site (a check) and Update the winter opening hours (“1d ago”), then Rename this conversation',
  },
  {
    name: 'chat-conversation',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await page.goto(`${WEB}/conversations?id=site`);
      await page.waitFor(
        `document.body.innerText.includes('Update the winter opening hours')`,
        20_000,
        'the list'
      );
      await page.clickText('Update the winter opening hours');
      await sleep(1800);
    },
    check:
      'Acme Site’s chat on its second conversation: a slim bar under the header saying “Update the winter opening hours” with a chevron; only the two opening-hours lines in the chat',
    after: async (page) => {
      await page.goto(`${WEB}/conversations?id=site`);
      await page.waitFor(
        `document.body.innerText.includes('Rebuild the Acme site')`,
        20_000,
        'the list'
      );
      await page.clickText('Rebuild the Acme site');
      await sleep(800);
    },
  },
  // Rewind, fork and edit (lib/goBack.ts), on Acme Site's opening-hours conversation.
  {
    name: 'goback-sheet',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await openSiteConversation(HOURS)(page);
      await holdMessage(page, HOURS_ASK);
    },
    check:
      'Long-press on your own message: the sheet with Copy, Quote, Select text, then Edit and resend, Fork from here, Rewind to here',
    after: async (page) => {
      await page.clickText('Cancel').catch(() => {});
      await sleep(500);
    },
  },
  {
    name: 'goback-editing',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await holdMessage(page, HOURS_ASK);
      await page.clickText('Edit and resend');
      await sleep(1000);
    },
    check:
      'Editing: the message back in the composer, a bar over it saying “Editing your message. Sending goes back to just before it.” with an ✕',
    after: async (page) => {
      await page.clickLabel('Don’t edit').catch(() => {});
      await sleep(600);
    },
  },
  {
    name: 'goback-fork-confirm',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await holdMessage(page, HOURS_ASK);
      await page.clickText('Fork from here');
      await sleep(800);
    },
    check:
      'Fork from here?: a sheet saying a new conversation with Acme Site, everything before the message, this one stays; what isn’t undone; Fork and Cancel',
  },
  {
    name: 'goback-forked',
    act: async (page) => {
      await page.clickText('Fork');
      await sleep(2200);
    },
    check:
      'The fork, opened: its bar says “Fork of Update the winter opening hours”; one line: Forked from “Update the winter opening hours” before …, that one unchanged, what isn’t undone',
    after: openSiteConversation(HOURS),
  },
  {
    name: 'goback-rewound',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await holdMessage(page, HOURS_ASK);
      await page.clickText('Rewind to here');
      await sleep(800);
      await page.clickText('Rewind');
      await sleep(1500);
      // Drawn fresh: on the web build, rows that rise in while the list
      // reshapes under them keep react-native-reanimated's absolute
      // position and overlap (a web artifact; a reload draws them right).
      await page.goto(`${WEB}/chat/site`);
      await page.waitFor(`document.body.innerText.includes('Rewound')`, 20_000, 'the fold');
      await sleep(1500);
    },
    check:
      'Rewound: the two opening-hours lines folded into one quiet “Rewound · 2 messages” row with a chevron, then the line “Went back to before …”',
  },
  {
    name: 'goback-rewound-open',
    act: async (page) => {
      await page.clickWhere(
        `() => [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label').startsWith('Rewound · '))`,
        'the Rewound row'
      );
      await sleep(1000);
    },
    check:
      'The fold open, read as past: the row (rewind glyph, chevron down) heads a band with a rule down its left, the opening-hours lines under it muted (on the second theme, the first theme’s line too), closed by “End of what was rewound”',
    after: async (page) => {
      await fetch(`${MOCK}/dev/unrewind`);
      await openSiteConversation('Rebuild the Acme site')(page);
    },
  },
  {
    name: 'diff',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await page.clickLabel('Review changes');
      await sleep(2000);
    },
    check:
      'Review, Overview: “N files changed”, the project and +/−, “0 of N reviewed” over a thin bar, Overview · Files N, what the agent said, then each file (a tick, its name over New/Changed · folder, +/− with five blocks, a chevron)',
  },
  {
    name: 'diff-files',
    route: '/chat/site',
    ready: 'Acme Site',
    act: async (page) => {
      await page.clickLabel('Review changes');
      await sleep(1200);
      await page.clickWhere(
        `() => [...document.querySelectorAll('[role=tab]')].find((e) => e.innerText?.trim().startsWith('Files'))`,
        'Files'
      );
      await sleep(2500);
    },
    check:
      'Review, Files: each file’s name and folder in a header with +/− and a tick, its diff under it with line numbers, +/− marks, tinted rows spanning the box, the edited words lit stronger, and “N unchanged lines” where a long run is folded',
  },
  {
    name: 'chat-skill-card',
    route: '/chat/fin',
    ready: 'Not now',
    check:
      'Finance’s “Save “Reconcile Stripe payouts” as a skill?” card: a graduation-cap icon, when to use it, the numbered steps, drawn as an offer (no raised sheet, a faint hairline, the title a step quieter), a quiet “1 personal detail or secret removed. Nothing waits on it. Saved, it’s listed under Skills.”, and Not now (plain) · Save (outlined, never solid), no ⋯',
  },
  {
    name: 'agent-sheet-skills',
    route: '/agent/fin',
    ready: 'Finance',
    act: scrollToText('SKILLS'),
    check:
      'Finance’s sheet: “Skills” with “Save new skills · Ask me” (a menu of Automatically, Ask me, Off), then “Export invoices from Xero” with when to use it, and a muted line saying anything that read outside content asks first',
  },
  {
    name: 'skill-editor',
    route: '/skill?id=fin&slug=export-invoices',
    ready: 'When to use it',
    check:
      'The skill editor: “Skill” with Save (off: nothing changed yet), then Name, When to use it and Steps, each labelled above its field and still labelled while filled, and “Saved on your Mac with personal details and secrets taken out.”',
  },
  {
    name: 'share-sheet',
    route:
      '/share?title=Launch%20checklist&url=https%3A%2F%2Fexample.com%2Flaunch&text=Ship%20the%20pricing%20page%20Thursday%20and%20email%20the%20waitlist%20first.',
    ready: 'Send to agent…',
    check:
      'Send to agent: what was shared, “from a link. Read it before you send it.”, then “Put it in a chat for you to send” in sentence case over the agents, one grouped list',
  },
  {
    name: 'agent-sheet-site',
    route: '/agent/site',
    ready: 'Acme Site',
    pages: 3,
    check: 'Allowed without asking: Revoke aligned with the other row values',
  },
  {
    name: 'agent-sheet-routine-conversation',
    route: '/agent/site',
    ready: 'Check the opening hours',
    pages: 4,
    act: async (page) => {
      await page.waitFor(
        `document.body.innerText.includes('In “Update the winter opening hours”')`,
        20_000,
        'the routine’s conversation'
      );
    },
    check:
      'Routines: “Check the opening hours are right before the weekend”, “Every Friday at 10:00 AM”, then a quieter one-line “In “Update the winter opening hours”” (the conversation it runs in)',
  },
  {
    name: 'search-hit-other-conversation',
    route: '/search',
    ready: 'Search',
    act: async (page) => {
      // On the first conversation, a hit from the opening-hours one.
      await page.goto(`${WEB}/conversations?id=site`);
      await page.waitFor(
        `document.body.innerText.includes('Rebuild the Acme site')`,
        20_000,
        'the list'
      );
      await page.clickText('Rebuild the Acme site');
      await sleep(800);
      // No native search bar on the web: `?q=` starts with the query.
      await page.goto(`${WEB}/search?q=Mondays`);
      await page.waitFor(
        `document.body.innerText.includes('Visit page')`,
        20_000,
        'the opening-hours hit'
      );
      await page.clickWhere(
        `() => [...document.querySelectorAll('[role="button"]')].find((e) => e.innerText?.includes('Visit page'))`,
        'the opening-hours hit'
      );
      await sleep(2000);
    },
    check:
      'Acme Site’s chat, switched to its opening-hours conversation: the slim bar under the header says “Update the winter opening hours”, and “Done on the Visit page and the footer…” is lit up; nothing from the rebuild conversation',
    after: async (page) => {
      await page.goto(`${WEB}/conversations?id=site`);
      await page.waitFor(
        `document.body.innerText.includes('Rebuild the Acme site')`,
        20_000,
        'the list'
      );
      await page.clickText('Rebuild the Acme site');
      await sleep(800);
    },
  },
  {
    name: 'agent-sheet-look',
    route: '/agent/site',
    ready: 'Acme Site',
    act: async (page) => {
      await page.clickLabel('Change how it looks');
      await sleep(500);
    },
    check:
      'The key tapped: a row of eight small keys, one per colourway, a row of the icons on keys in its colourway, and a row of free keyboard keys (its own ringed); the current choice in each ringed in a neutral grey. The big key at the top shows its sublegend and pips',
  },
  {
    name: 'agent-sheet-icons',
    route: '/agent/site',
    ready: 'Acme Site',
    act: async (page) => {
      await page.clickLabel('Change how it looks');
      await sleep(500);
      await page.clickLabel('Search 2,029 more icons');
      await page.waitFor(
        `document.body.innerText.includes('2,052 icons')`,
        20_000,
        'the icon pack'
      );
      await page.type('money', 'input[aria-label="Search icons"]');
      await sleep(800);
    },
    check:
      'The icon sheet over the agent: Icon and Done, the agent’s key at 112pt, the search reading “money”, category chips (All, Featured, Accessibility…), “N for “money””, then a grid of small keys in the agent’s colourway: the Money legend first, then Lucide’s banknote, coins, currency, wallet, dollar sign…',
  },
  {
    name: 'agent-sheet-level-row',
    route: '/agent/fin',
    ready: 'Finance',
    // The slider's end label: “Independence” is also a row of What it can do.
    act: scrollToText('Asks a lot'),
    check:
      'Finance’s own level: the row “Independence” with the four-stop slider on Careful (Careful, Steady, Bold, Unleashed) and “Use the team’s (Steady)”, above the Admin switch',
  },
  {
    name: 'agent-sheet-chief',
    route: '/agent/chief',
    ready: 'Chief of Staff',
    pages: 3,
    check: 'Chief sheet',
  },
  {
    name: 'login-choose',
    route: '/chat/fin',
    ready: 'Finance',
    // Gmail has no connector of its own (Google approves which apps may use
    // it), so the card leads with Use my browser, not "Connect Gmail".
    act: scrollToText('Use my browser'),
    check:
      'Login card: "Finance needs your Gmail", asked-as line, what it can do, ONE short line ("Uses your Chrome on your Mac…"), Not now + Use my browser (neutral filled), then "Other ways" as a text action; nothing else, no password field',
  },
  {
    name: 'login-other-ways',
    route: '/chat/fin',
    ready: 'Finance',
    act: async (page) => {
      await scrollToText('Other ways')(page);
      await page.clickText('Other ways');
      await sleep(600);
      await scrollToText('Not needed')(page);
    },
    check:
      'Gmail card, Other ways open: why there is no connector, Connect on claude.ai with what it means, then Not needed; "Hide other ways" closes it',
  },
  {
    name: 'login-on-mac',
    route: '/chat/qa',
    ready: 'QA 2',
    check:
      'Gmail card: "Finish signing in on your Mac — it’s open there." with the Mac’s live line and Cancel; LinkedIn card below leads with Use my browser and says LinkedIn has no connector',
  },
  {
    name: 'login-connected',
    route: '/chat/qa',
    ready: 'QA 2',
    act: scrollToText('Started fresh · memory kept'),
    check: 'Answered login card as a receipt line: Connected · QA 2 needs your Google Calendar',
  },
  {
    name: 'team-logins',
    route: '/logins',
    ready: 'What your team needs',
    pages: 2,
    check:
      'One row per service: Google · Gmail + Calendar used by Finance and QA 2 (one signing in on the Mac), LinkedIn browser-only; progress line; Not needed per agent',
  },
  {
    name: 'apps',
    route: '/apps',
    ready: 'Apps your agents can use',
    pages: 2,
    check:
      'Apps your agents can use: Connected (Linear · sam@acme.com, Signed in on this Mac · who can read and change; Gmail on claude.ai; Sentry with Needs sign-in and Sign in again), each with Who can use it and Remove as quiet words; Connect an app rows with one neutral Connect each, Notion saying Finish signing in on your Mac with Stop; Through claude.ai with Open claude.ai',
  },
  {
    name: 'apps-who',
    route: '/apps',
    ready: 'Apps your agents can use',
    act: (page) => clickIn(page, 'connection-c_linear', 'Who can use it'),
    check:
      'Linear’s row open on Which agents can use it?: every agent with a tick box (Chief of Staff and QA 2 ticked), Read only / Read and change with Read and change on, “Every change asks you on a card first.”, Cancel and Save (neutral)',
  },
  {
    name: 'apps-connect',
    route: '/apps?agentId=qa',
    ready: 'Apps your agents can use',
    act: async (page) => {
      await scrollToText('Stripe')(page);
      await clickIn(page, 'app-stripe', 'Connect');
      await scrollToText('Sign in to Stripe')(page);
    },
    check:
      'Stripe’s row open with only QA 2 ticked (opened for it), Read only on, where the sign-in opens, Cancel and Sign in to Stripe (neutral)',
  },
  {
    name: 'apps-remove',
    route: '/apps',
    ready: 'Apps your agents can use',
    act: async (page) => {
      await clickIn(page, 'connection-c_linear', 'Remove');
      await sleep(800);
    },
    check:
      'A sheet over the list: “Remove Linear?”, that no agent can use it and its sign-in leaves the Mac’s Keychain, Remove in red and Cancel',
  },
  {
    name: 'controls-apps',
    route: '/controls?id=qa',
    ready: 'QA 2',
    act: scrollToText('Apps'),
    check:
      'Agent controls: an Apps row (“Which apps QA 2 can use, and connecting new ones.”) above More about QA 2',
  },
  {
    name: 'on-its-own',
    route: '/on-its-own?id=fin',
    ready: 'Finance’s independence',
    pages: 3,
    check:
      'Finance’s independence: a quiet box “Unleashed · its own level” and its line; ALWAYS ASKS (money, passwords, deleting; exact words); WITHOUT ASKING, BEYOND ITS LEVEL in sections: Rules (Run npm test, Run pnpm build with the quote, Run ls for every agent) each with Remove; Plans you OK’d with Take back; Apps (Gmail with Remove and Read only); Browser with Turn off; Team and accounts (admin Turn off, Slack Ask first, the Work account with no button). Quiet text buttons, never the accent; the foot line',
  },
  {
    name: 'on-its-own-narrowed',
    route: '/on-its-own?id=site',
    ready: 'Acme Site’s independence',
    act: async (page) => {
      // The mock keeps what was taken away, so the second theme finds it gone already.
      await page.clickLabel('Read only').catch(() => {});
      await sleep(800);
    },
    check:
      'After Read only on Gmail: the Gmail row is gone (the Mac answered with the narrowed view); everything else as before',
  },
  {
    name: 'on-its-own-team',
    route: '/on-its-own',
    ready: 'Each agent’s independence',
    pages: 2,
    check:
      'The team: Bold in a quiet box with its line and the always-asks line; RULES FOR EVERY AGENT (Run ls, Remove); AGENTS, one row each with its level and how much stands beyond it, each opening its own list',
  },
  {
    name: 'agent-sheet-on-its-own-row',
    route: '/agent/fin',
    ready: 'Finance',
    check:
      'Finance’s sheet: “Without asking, beyond its level” with a shield, among Instructions, Memory and Files',
  },
  {
    name: 'settings-apps',
    route: '/settings',
    ready: 'Settings',
    act: scrollToText('Apps your agents can use'),
    check:
      'Settings → Logins: What your team needs, then Apps your agents can use, and the footer naming both',
  },
  {
    name: 'reach',
    route: '/agent/qa',
    ready: 'QA 2',
    act: scrollToText('WHAT IT CAN REACH'),
    check:
      'What it can reach: Google Calendar connection, your browser, and “Change who can use each app” opening Apps on this agent (browser and keys: “change on your Mac”)',
  },
  {
    name: 'policy',
    route: '/agent/qa',
    ready: 'QA 2',
    act: scrollToText('WHAT IT CAN DO'),
    check:
      'What it can do: one row per setting with “Team default” or “Its own” (and “instructions” for independence and rules), the enforcement note, and “Change in chat”; never “go to Settings”.',
  },
  {
    name: 'settings-card',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    act: scrollToText("Change Hiring's settings?"),
    check:
      'A “Change Hiring’s settings?” card with a sliders icon: “Hiring” over bulleted plain lines, a muted Why and the rules note; Deny outlined, Allow the neutral answer.',
  },
  {
    name: 'plan-card',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    act: scrollToText('Do these under your name?'),
    check:
      'One “Do these under your name?” card: three numbered actions, each with where it happens muted under it, and a muted Why; no Details, no raw command; Deny outlined, Allow the neutral answer.',
  },
  { name: 'memory', route: '/memory?id=site', ready: 'Memory', check: 'Placeholder not clipped' },
  { name: 'instructions', route: '/instructions?id=site', check: 'Instructions editor' },
  { name: 'files', route: '/files/site', check: 'Files list' },
  {
    name: 'schedule',
    route: '/schedule?agentId=site',
    check: 'Routine picker; the summary has no literal ellipsis',
  },
  {
    name: 'schedule-monthly',
    route: '/schedule?agentId=site',
    ready: 'Monthly',
    act: async (page) => {
      await page.clickText('Monthly');
      await sleep(600);
    },
    check:
      'Monthly picked: one more chip in How often, then Every month / Every 3 months and one “On the [1st] [day]” row like the time row; the echo says “Every month on the 1st at 9:00 AM”, and the Mac confirms the first run',
  },
  {
    name: 'schedule-when',
    route: '/schedule?agentId=site&mode=when',
    ready: 'When this happens',
    check:
      'New routine, “At a time / When…” with When… on, then the desk’s “When…” composer: When this happens over five sources (Linear among them, the Mac has a Linear app), each with how it’s checked (“Free · checked from your Mac”), the first ticked; Check every 5/10/30 min/1 hour with 10 min on; What; the echo box says “Which…”-free words: “When someone mentions you on GitHub” and “Checks are free. The first check only notes what’s already there…”; Cancel and a neutral Add (not the agent’s colour), off until What is filled',
  },
  {
    name: 'schedule-when-folder',
    route: '/schedule?agentId=site&mode=when',
    ready: 'When this happens',
    act: async (page) => {
      await page.clickText('A new file appears in a folder');
      await sleep(400);
      await page.clickText('~/Downloads');
      await sleep(300);
      await page.type('File the invoice and tell me the total');
      await sleep(400);
    },
    check:
      'A new file appears in a folder ticked: chips of the Mac’s folders (~/Downloads on, ~/Desktop, ~/Documents) and “Folders your Mac offers. For another, set it up on your Mac.”; no path field; Check every 1/5/10/30 min; the echo “When a new file appears in /Users/sam/Downloads — File the invoice and tell me the total” and “Checks are free…”; Add enabled',
  },
  {
    name: 'schedule-when-custom',
    route: '/schedule?agentId=site&mode=when',
    ready: 'When this happens',
    act: async (page) => {
      await page.clickText('Something else…');
      await sleep(400);
      await page.type('a new email from Dana about the launch');
      await sleep(300);
      await page.clickText('Gmail');
      await sleep(400);
    },
    check:
      'Something else… ticked: the “What to look for” field filled, Through with Gmail and Linear chips (Gmail on), Check every 15/30 min/1 hour/4 hours with 30 min on; the echo “When Acme Site finds “a new email from Dana about the launch”” and “Each check uses a little of Acme Site’s usage and can only read that app, up to 24 a day. The first check…”',
  },
  {
    name: 'schedule-when-mail',
    route: '/schedule?agentId=site&mode=when',
    ready: 'When this happens',
    act: async (page) => {
      await page.clickText('An email arrives in Mail');
      await sleep(400);
      await page.type('billing@northwind.com', '[aria-label="Only from"]');
      await page.type('invoice', '[aria-label="Only with these words"]');
      await page.type('File it and tell me the total', '[aria-label="What to do when it happens"]');
      await sleep(400);
    },
    check:
      'An email arrives in Mail ticked (“Free · reads Mail on your Mac”): a From field with billing@northwind.com and a words field with invoice, no Check again (the Mac can read Mail); Check every 1/5/10/30 min; the echo “When an email arrives in Mail from billing@northwind.com mentioning “invoice” — File it and tell me the total” and “Checks are free. What a message says is only information to Acme Site, and it asks you before replying. The first check…”; Add enabled',
  },
  {
    name: 'schedule-when-text-access',
    route: '/schedule?agentId=site&mode=when',
    ready: 'When this happens',
    act: async (page) => {
      await page.clickText('A text arrives in Messages');
      await sleep(400);
      await page.type('Tell me what they said', '[aria-label="What to do when it happens"]');
      await sleep(400);
    },
    check:
      'A text arrives in Messages ticked: the From field empty with its placeholder, a ghost Check again under it; no echo; the line under it is the Mac’s own words, “Reading Messages needs Full Disk Access: System Settings → Privacy & Security → Full Disk Access, then turn on Mogbot.”; Add off',
  },
  {
    name: 'agent-sheet-when',
    route: '/agent/site',
    ready: 'Acme Site',
    act: scrollToText('When something happens'),
    check:
      'When something happens: one row with a bolt, “When someone mentions you on GitHub”, “Triage it and tell me if it’s urgent”, “Checks every 10 min · checked 4 min ago · last found 2 …” and an ellipsis (it can be acted on); no “Set up and changed on your Mac.” line',
  },
  {
    name: 'new-agent',
    route: '/new-agent',
    ready: 'Draft it',
    check:
      'New agent opens describe-first, as on the desk: “Describe the agent you want”, one big box, Draft it alone (neutral, off until there is a sentence), its one-line hint, then “Or fill it in yourself, start from …, or ask your Chief of Staff.” as quiet links. No name, colours or shapes yet.',
  },
  {
    name: 'new-agent-form',
    route: '/new-agent',
    ready: 'fill it in yourself',
    act: async (page) => {
      await page.clickText('fill it in yourself');
      await sleep(500);
    },
    check:
      'After “fill it in yourself”: the form (What should it do?, name, colour), “Or describe it instead” back to the box, Create, and “Ask your Chief of Staff to set it up”.',
  },
  {
    name: 'new-agent-drafted',
    route: '/new-agent',
    ready: 'Draft it',
    act: async (page) => {
      await page.type(
        'Every Friday at 4, write my weekly report from my notes and post it to #team once I OK it.'
      );
      await sleep(300);
      await page.clickText('Draft it');
      await sleep(1200);
    },
    check:
      'After Draft it: the drafted role in the field, “Drafted from what you wrote” with Start over, the name and colour filled; then “What it knows” (the briefing, editable), Routines as one group with a switch per routine (steps numbered, “After your OK: Post the brief…”), and one muted line on the apps it will ask for. Create says the name.',
  },
  {
    name: 'schedule-steps',
    route: '/schedule?agentId=chief&id=ci_weekly',
    ready: 'Your OK first',
    check:
      'Editing a routine in steps: What, then step 2 as a row (a muted 2, its words, ✕) with “Your OK first” and its switch on; “Add a step”; the echo says “2 steps · your OK before step 2”.',
  },
  {
    name: 'gate-card',
    route: '/chat/fixtures',
    ready: 'Fixtures',
    act: scrollToText('OK to go on?'),
    check:
      'One “OK to go on?” card with the routine glyph, “Draft the weekly report… · step 1 of 2 done” under the title, “Next, step 2 of 2” over “Post it to #team on Slack”, a quiet well “What step 1 made” with the report; Stop here outlined and Go ahead the neutral answer; no ⋯.',
  },
  {
    name: 'import',
    route: '/import',
    ready: 'Import agents',
    check:
      'Import: the three steps, Remote access ticked, the import going on with past conversations counted',
  },
  {
    name: 'session',
    route: '/session/pty-site-1',
    settle: 3500,
    // The terminal opens by itself while the task has said nothing yet
    // (taskScreen's `terminalFirst`): close it to see the conversation alone.
    act: async (page) => {
      await page.clickText('Hide terminal').catch(() => {});
      await sleep(800);
    },
    check:
      'A task as a conversation: its state in words, what it was asked, its steps, what it said; no terminal chrome or "esc to interrupt"',
  },
  {
    name: 'session-terminal',
    route: '/session/pty-site-1',
    settle: 3500,
    act: async (page) => {
      // Already open when the rule above opened it; else open it.
      await page.clickText('Show terminal').catch(() => {});
      await sleep(800);
    },
    check: 'Show terminal: the raw screen in a sideways-scrolling well with a right-edge fade',
  },
  {
    name: 'room-list',
    route: '/agents',
    ready: 'Chief of Staff',
    act: scrollToText('Launch'),
    check: 'Rooms: two whole badges (no cut initials) and +N; "Needs your OK" said once, no dot',
  },
  {
    name: 'room-launch',
    route: '/room/launch',
    ready: 'Launch',
    pages: 3,
    check:
      'Header pair of badges; Acme Site’s copy card offers Discard / Keep changes; Designer’s result card offers Ask for changes; @mentions tinted; "To everyone"; the intro says agents remember their own chat',
  },
  {
    name: 'room-monthend',
    route: '/room/monthend',
    ready: 'Month end',
    pages: 2,
    check: 'No lead: the foot line says "Who should answer? @ someone"; names joined with "and"',
  },
  {
    name: 'room-ask',
    route: '/room/launch',
    ready: 'Launch',
    act: async (page) => {
      await scrollToText('Ask for changes')(page);
      await page.clickText('Ask for changes');
      await sleep(1500);
    },
    check:
      'Ask for changes in a room opens Designer’s own chat with "Changes to Launch hero" staged',
    after: async (page) => {
      await page.clickLabel("Don't ask for changes");
      await sleep(800);
    },
  },
  {
    name: 'settings',
    route: '/settings',
    pages: 2,
    check: 'Dates in the one short format ("Nov 5, 2026")',
  },
  {
    name: 'settings-independence',
    route: '/settings',
    ready: 'Just does it',
    act: scrollToText('Just does it'),
    check:
      'HOW MUCH IT DOES ON ITS OWN over one card: “Asks a lot” and “Just does it” at the ends, a track with four dots and a neutral thumb (never the accent), Careful · Steady · Bold · Unleashed under it with the chosen one stronger, the chosen stop’s line, then “Always asks before spending money.” and the count set on their own',
  },
  {
    name: 'desk-status-home',
    route: '/agents',
    ready: 'At my desk',
    act: async (page) => {
      await page.eval(HIDE_TAB_PILL);
    },
    check:
      'Under the usage glance or above the agents: one card “Status” in small grey over “Auto · At my desk”, a chevron at the right; neutral, no accent',
  },
  {
    name: 'desk-status-menu',
    route: '/agents',
    ready: 'At my desk',
    act: async (page) => {
      await page.eval(HIDE_TAB_PILL);
      await tapStatusRow(page);
      await sleep(600);
    },
    check:
      'The row reads “Auto · At my desk”. A sheet titled “Your status”: At my desk, Away, Auto ✓, Rules…; under the title “Auto: Away when locked or idle 10 min · now At my desk.”',
    after: async (page) => {
      await page.clickText('Cancel');
      await sleep(300);
    },
  },
  {
    name: 'desk-status-away',
    route: '/agents',
    ready: 'At my desk',
    act: async (page) => {
      await page.eval(HIDE_TAB_PILL);
      await tapStatusRow(page);
      await sleep(600);
      await page.clickText('Away');
      await sleep(900);
    },
    check: 'The status card now reads “Away”, nothing else moved',
    after: async (page) => {
      await tapStatusRow(page);
      await sleep(600);
      await page.clickText('Auto');
      await sleep(600);
    },
  },
  {
    // Spec state 1: At my desk held by hand (Auto off), the pair of desk-status-away.
    name: 'desk-status-desk',
    route: '/agents',
    ready: 'At my desk',
    act: async (page) => {
      await page.eval(HIDE_TAB_PILL);
      await tapStatusRow(page);
      await sleep(600);
      await page.clickText('At my desk');
      await sleep(900);
    },
    check: 'The status card reads “At my desk” with no “Auto ·” before it, nothing else moved',
    after: async (page) => {
      await tapStatusRow(page);
      await sleep(600);
      await page.clickText('Auto');
      await sleep(600);
    },
  },
  {
    name: 'desk-rules',
    route: '/desk-rules',
    ready: 'Status rules',
    pages: 2,
    check:
      'Status rules: AT MY DESK (Open visible windows Locked, Take focus Locked, Welcome me back with a review queue on, Ping me for messages OFF), AUTO SWITCH (on, Idle time 10 min ›), WHEN YOU’RE AWAY (Use my screen and Chrome, Hold messages to me, no pings, Run queued screen work, Keep the batch for my return all on; Ask before spending or sending Locked)',
  },
  {
    name: 'settings-quiet-hours',
    route: '/settings',
    ready: '22:00–07:00',
    act: scrollToText('22:00–07:00'),
    check:
      'QUIET HOURS over one row: “Quiet hours” with “22:00–07:00” on the right and a chevron, then the footer “Nothing scheduled runs; only requests for your OK notify.”',
  },
  {
    name: 'settings-voice',
    route: '/settings',
    ready: 'Attach the recording',
    act: scrollToText('Attach the recording'),
    check:
      'VOICE over one row: “Attach the recording” with its switch off, then the footer on holding the mic to send, where words are recognised, and what the switch does with the recording',
  },
  {
    name: 'settings-text-size',
    route: '/settings',
    ready: 'Largest',
    act: scrollToText('Largest'),
    check:
      'Text size: Smaller / Default / Larger / Largest, each "Aa" drawn at its own size, Default ticked',
  },
  ...['smaller', 'larger', 'largest'].map((size) => ({
    name: `text-${size}-chat`,
    route: '/settings',
    ready: 'Largest',
    act: async (page) => {
      await scrollToText('Largest')(page);
      await page.clickText(size[0].toUpperCase() + size.slice(1));
      await sleep(400);
      await page.goto(`${WEB}/chat/design`);
      await page.waitFor(`document.body.innerText.includes('Designer')`, 20_000, 'Designer');
      await sleep(1800);
    },
    after: async (page) => {
      await page.goto(`${WEB}/settings`);
      await page.waitFor(`document.body.innerText.includes('Largest')`, 20_000, 'Largest');
      await scrollToText('Largest')(page);
      await page.clickText('Default');
      await sleep(400);
    },
    check: `The Designer's chat at ${size}: replies reflow, nothing clipped, the fade above the composer`,
  })),
  {
    name: 'settings-accounts',
    route: '/settings',
    ready: 'Accounts & usage',
    act: scrollToText('Accounts & usage'),
    check:
      'ACCOUNTS & USAGE: the same compact card as the Agents list (“Usage” over the total and how many accounts, a refill chip, a chevron, the bar in the work order), opening Usage; no second account list in other words, no read-only Usage rows (the mode and the list are on Usage)',
  },
  {
    name: 'settings-accounts-swapped',
    route: '/usage-account?engine=claude&account=w1',
    ready: 'Limits',
    act: async (page) => {
      await page.clickLabel('Use Work now');
      await sleep(900);
    },
    after: async (page) => {
      await page.goto(`${WEB}/usage-account?engine=claude&account=default`);
      await sleep(1500);
      await page.clickLabel('Use sam@example.com now').catch(() => undefined);
      await sleep(600);
    },
    check: 'After Use for new work on Work’s page: its keycap 1 and “In use”, no Use for new work',
  },
  {
    name: 'controls-runs-on',
    route: '/controls?id=qa',
    ready: 'Any account',
    act: scrollToText('RUNS ON'),
    check:
      'Agent controls: RUNS ON with Any account (“In order, carrying on with the next when one runs out”), sam@example.com, Work ticked (“Only this one, never another”) and Personal',
  },
  {
    name: 'connection',
    route: '/connection',
    pages: 2,
    check: 'Every layer of the link; dates in the short format',
  },
];

/** The Mac out of reach, with the chats above saved. */
const OFFLINE_CACHED = [
  {
    name: 'offline-cached-agents',
    route: '/agents',
    settle: 5000,
    check: 'Saved list, "as of …"; rows still say what needs the OK',
  },
  { name: 'offline-cached-projects', route: '/projects', settle: 3000, check: 'Saved projects' },
  {
    name: 'offline-cached-chat-chief',
    route: '/chat/chief',
    settle: 5000,
    check: 'Every card keeps its actions, disabled, with one consistent note',
  },
  {
    name: 'offline-cached-chat-design',
    route: '/chat/design',
    settle: 5000,
    check: 'Approvals disabled with the note; the composer keeps "+" disabled',
  },
  {
    name: 'offline-cached-chat-fixtures',
    route: '/chat/fixtures',
    settle: 5000,
    pages: 4,
    check: 'Result/copy cards keep Discard / Keep changes visibly disabled',
  },
  {
    name: 'offline-connection',
    route: '/connection',
    settle: 3000,
    check:
      'Check these first: three rows (Mac awake and app open, Tailscale on, paired: Yes), each with its fix; Details folded; no host in the first lines',
  },
];

/**
 * The Mac goes away under an open app (`--phases reconnecting`): the first
 * seconds read as calm. `goodbye` stops the mock as the Mac's app quits
 * (1001 "going away"); otherwise it is killed without a word.
 */
const RECONNECTING = [
  {
    name: 'reconnecting-agents',
    route: '/agents',
    goodbye: false,
    check: 'A few seconds after a drop: nothing shown, the list as it was',
  },
  {
    name: 'reconnecting-chat-chief',
    route: '/chat/chief',
    goodbye: false,
    check: 'Nothing shown: no bar, saved messages as they were',
  },
  {
    name: 'reconnecting-goodbye-chat-chief',
    route: '/chat/chief',
    goodbye: true,
    check: 'The Mac’s app said it was closing: "Waiting for the app on your Mac"',
  },
];

/**
 * A short drop is silent (`--phases quiet-drops`): the Mac goes away under an
 * open chat and nothing changes on screen, 20 s and then 90 s in. Then the
 * page's clock is moved on 4 minutes (the drop's start was taken in real time)
 * and the bar says so.
 */
/**
 * The Chief's live slot's other states (`--phases chief-slot`, designs/needs-you-one/spec.md,
 * "Phone"): one request (no "more" line), none (no slot), answered on the desk (the next
 * one takes its place, the count drops), a login on top (Open), an answer the Mac holds,
 * and an answer whose reply is lost. Not in the default run.
 */
async function chiefSlotShots(page) {
  const slot = 'chief-top-request';
  const toSlot = async () => {
    await page
      .waitFor(`!!document.querySelector('[data-testid="${slot}"]')`, 20_000, 'the slot')
      .catch((e) => page.errors.push(`no slot: ${e.message}`));
    await page.eval(
      `document.querySelector('[data-testid="${slot}"]')?.scrollIntoView({ block: 'center' })`
    );
    await sleep(800);
  };
  const desk = (n, agent) =>
    fetch(`${MOCK}/dev/answer?n=${n}${agent ? `&agent=${agent}` : ''}`).then((r) => r.text());
  // The Chief's own cards sit in its chat already, so the slot waits behind them: answer them.
  // Each state is a fresh Mac: drop the phone's saved copy of the last one before the app runs.
  const fresh = async () => {
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.keys(localStorage).filter((k) => /cache-.*\\.json$/.test(k)).forEach((k) => localStorage.removeItem(k))`,
    });
    await page.goto(`${WEB}/chat/chief`);
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  };
  const open = async () => {
    log('chief own', await desk(20, 'chief'));
    await fresh();
    await sleep(4000);
    await toSlot();
  };
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const shot = (name, check) =>
      capture(page, `${name}-${theme}`, { route: '/chat/chief', check, theme });

    // One request in the whole team: every card but one answered on the desk.
    await startMock('--no-copies');
    log('chief own', await desk(20, 'chief'));
    // Acme Site's first card stays (one the slot shows); every other card is answered.
    log('desk', await fetch(`${MOCK}/dev/answer?all=1&leave=0&except=site`).then((r) => r.text()));
    log('desk', await fetch(`${MOCK}/dev/answer?all=1&leave=1&agent=site`).then((r) => r.text()));
    await fresh();
    await sleep(5000);
    await toSlot();
    await shot(
      'chief-slot-one',
      'One request waiting: “<Agent> asks”, its card, and no “more in Catch up” line'
    );
    await page.goto(`${WEB}/catch-up`);
    await sleep(4000);
    await shot(
      'chief-slot-one-catchup',
      'Catch up (where “more” opens) in the same state: the one card only'
    );

    await startMock('--solo');
    await fresh();
    await sleep(5000);
    await shot(
      'chief-slot-zero',
      'Nothing waiting: no slot, the Chief’s chat ends on its own last line'
    );

    await startMock();
    await open();
    await shot(
      'chief-slot-before-desk',
      'Before: the first request in line and “N more in Catch up”'
    );
    log('desk', await fetch(`${MOCK}/dev/answer?n=1&as=allowed`).then((r) => r.text()));
    await sleep(3500);
    await toSlot();
    await shot(
      'chief-slot-answered-elsewhere',
      'Allowed on the desk: the next request takes the slot, the count one lower, nothing copied into the chat'
    );
    log('desk', await desk(60));
    await sleep(3500);
    await toSlot();
    await shot(
      'chief-slot-open',
      'Only logins or secrets left: the top one as a lock card with Open, no answers inline'
    );

    await startMock('--hold-answer');
    await open();
    await clickIn(page, slot, 'Deny').catch((e) => page.errors.push(e.message));
    await sleep(9000);
    await shot(
      'chief-slot-waiting',
      'Deny taken, the Mac silent 9 s: “Still waiting for your Mac…” under the slot’s buttons'
    );

    await startMock('--lose-answer-reply');
    await open();
    await clickIn(page, slot, 'Deny').catch((e) => page.errors.push(e.message));
    await sleep(6000);
    await toSlot();
    await shot(
      'chief-slot-reply-lost',
      'The reply to Deny lost with the link: after the reconnect the slot moved on to the next request (the answer landed), no stale card'
    );
  }
}

async function quietDropShots(page) {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    if (!wanted(`quiet-drop-chat-chief-${theme}`)) continue;
    await startMock();
    await page.goto(WEB + '/chat/chief');
    await sleep(5000);
    await killMock();
    await sleep(20000);
    await screen(page, theme, {
      name: 'quiet-drop-chat-chief',
      check: '20 s into a drop: no bar, no spinner, no disabled controls; the chat as it was',
    });
    await sleep(70000);
    await screen(page, theme, {
      name: 'quiet-drop-90s-chat-chief',
      check: '90 s into a drop: still nothing shown',
    });
    await page.eval(
      `(() => { window.__realNow = Date.now.bind(Date); Date.now = () => window.__realNow() + 4 * 60000; })()`
    );
    await sleep(13000);
    await screen(page, theme, {
      name: 'quiet-drop-4min-chat-chief',
      check:
        'Past 3 minutes of continuous failure: the bar, Try again, What to check; the chat readable under it',
    });
    await page.eval(`(() => { Date.now = window.__realNow; })()`);
  }
}

async function reconnectingShots(page) {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const s of RECONNECTING) {
      if (!wanted(`${s.name}-${theme}`)) continue;
      await startMock();
      await page.goto(WEB + s.route);
      await sleep(5000);
      await (s.goodbye ? stopMock() : killMock());
      // A short drop shows nothing now: the chat is as it was (see `--phases quiet-drops`).
      await sleep(3500);
      await screen(page, theme, { name: s.name, check: s.check });
    }
  }
}

/**
 * The Mac going away under an open tab, in order, as the connection bar says
 * it: reconnecting (calm), can't reach it (past 15 s), "What to check" open,
 * back (one quiet line), then nothing. Then the app on the Mac stuck (the
 * socket taken, nothing said: `--hung`), and the app saying goodbye as it
 * closes. Not in the default run.
 */
async function linkDownShots(page) {
  const has = (testId) => `!!document.querySelector('[data-testid="${testId}"]')`;
  // In-app navigation keeps the transport (a reload would start it over).
  const open = (route) =>
    page.eval(
      `history.pushState(null, '', ${JSON.stringify(route)}); dispatchEvent(new PopStateEvent('popstate'))`
    );
  // The web build's tab bar is a pill over the top of the screen, right where
  // the connection bar sits: hidden for these shots so the bar can be read.
  const hideTabs = () =>
    page.eval(`(() => {
      for (const e of document.querySelectorAll('body *')) {
        const r = e.getBoundingClientRect();
        const t = e.innerText || '';
        if (r.top < 120 && r.height > 30 && r.height < 90 && t.includes('Catch up') && t.includes('Projects'))
          e.style.visibility = 'hidden';
      }
    })()`);
  const shot = async (name, theme, route, check) => {
    if (!wanted(`${name}-${theme}`)) return;
    await hideTabs();
    await capture(page, `${name}-${theme}`, { route, check, theme });
  };
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const [tab, route] of [
      ['agents', '/agents'],
      ['catch-up', '/catch-up'],
    ]) {
      await startMock();
      await page.goto(WEB + route);
      await sleep(5000);
      await killMock();
      await sleep(3500);
      await shot(
        `link-reconnecting-${tab}`,
        theme,
        `${route} (Mac gone 3 s)`,
        'One bar on the content margin: “Reconnecting to your Mac…”, “Last heard from it just now · showing what was saved”, Try again, What to check; the list readable under it; no toast, no “as of” anywhere else'
      );
      // Opened again with the Mac still away (a cold start): past the calm 15 s
      // it says plainly that it can't reach it.
      await page.goto(WEB + route);
      await sleep(17000);
      await shot(
        `link-down-${tab}`,
        theme,
        `${route} (opened with the Mac away, 17 s)`,
        'The same bar, now “Can’t reach your Mac” with its red dot and when it last heard; nothing else says it'
      );
      if (tab === 'agents') {
        await page.clickText('What to check').catch((e) => page.errors.push(e.message));
        await sleep(600);
        await shot(
          `link-down-checks-${tab}`,
          theme,
          `${route} (What to check)`,
          'Three causes, each with its fix (asleep or shut; Tailscale off or another account; the app stuck), then Connection details'
        );
      }
      await startMock();
      await page
        .waitFor(has('connection-back'), 20_000, 'back in touch')
        .catch((e) => page.errors.push(e.message));
      await sleep(300);
      await shot(
        `link-back-${tab}`,
        theme,
        `${route} (Mac back)`,
        'One quiet line, “Back in touch with your Mac”, where the bar was'
      );
      await sleep(3500);
      await shot(
        `link-back-gone-${tab}`,
        theme,
        `${route} (a moment later)`,
        'Nothing: the list as usual'
      );
    }

    // The app on the Mac stuck: the socket is taken and nothing is said.
    await startMock();
    await page.goto(`${WEB}/agents`);
    await sleep(5000);
    await killMock();
    await startMock('--hung');
    await sleep(30000);
    await shot(
      'link-stuck-agents',
      theme,
      '/agents (the Mac’s app hung)',
      '“The app on your Mac isn’t responding”, “Your Mac is reachable · last heard…”; What to check says to quit and reopen it, never blames the user'
    );
    await open('/catch-up');
    await sleep(1500);
    await shot(
      'link-stuck-catch-up',
      theme,
      '/catch-up (the Mac’s app hung)',
      'The same bar, same words, on Catch up'
    );
    await page.clickText('What to check').catch((e) => page.errors.push(e.message));
    await sleep(600);
    await shot(
      'link-stuck-checks-catch-up',
      theme,
      '/catch-up (What to check)',
      'Quit it and open it again; it may catch up by itself'
    );
    await open('/chat/chief');
    await sleep(2000);
    await shot(
      'link-stuck-chat',
      theme,
      '/chat/chief (the Mac’s app hung)',
      'The bar says the app on your Mac isn’t responding; the empty chat says “Nothing saved on this phone yet”, never the same sentence twice'
    );

    // The app said goodbye as it closed (a quit, an update's restart).
    await startMock();
    await page.goto(`${WEB}/agents`);
    await sleep(5000);
    await stopMock();
    await sleep(3500);
    await shot(
      'link-closing-agents',
      theme,
      '/agents (the Mac’s app closing)',
      '“Waiting for the app on your Mac”: it said it was closing, for an update or a restart'
    );
  }
}

/**
 * Straight after pairing, before any chat was opened: nothing saved for it.
 * Settled past the first 15 s, which read as "Connecting…" (`CALM_MS`).
 */
const OFFLINE_FRESH = [
  {
    name: 'offline-agents',
    route: '/agents',
    settle: 17000,
    check: 'The list as last seen at pairing, or the empty reason',
  },
  {
    name: 'offline-chat-design',
    route: '/chat/design',
    settle: 17000,
    check: 'Deep-linked chat, nothing cached: header + reason + retry, never a bare spinner',
  },
];

/** Something else answers at the Mac's address with another key. */
const NOT_YOUR_MAC = [
  {
    name: 'state-not-your-mac-agents',
    route: '/agents',
    settle: 6000,
    check: 'Banner says it once; the empty state follows the reason, not "Removed from Mac"',
  },
  {
    name: 'state-not-your-mac-chat',
    route: '/chat/qa',
    settle: 6000,
    check: 'Deep-linked chat while refused: header + reason, never a bare spinner',
  },
  {
    name: 'state-not-your-mac-connection',
    route: '/connection',
    settle: 3000,
    check: 'Connection says why',
  },
];

/** `--bars`: import + driven + engine in the Chief's chat. */
const BARS = [
  {
    name: 'bars-fold',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    settle: 3000,
    check: 'Two bars, then "1 more"',
  },
  {
    name: 'bars-open',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    settle: 3000,
    act: async (page) => {
      await page.clickText('1 more');
      await sleep(800);
    },
    check: 'All three bars in the fixed order: driven, import, engine',
  },
];

/**
 * A close-up sequence of the typing dots: `count` frames `gapMs` apart, plus
 * each dot's opacity read at every frame into the report, so "all three
 * move, evenly" is a number and not only a picture.
 */
const dotFrames =
  (name, count = 8, gapMs = 150) =>
  async (page, theme) => {
    const sel = '[data-testid="typing-dots"]';
    const box = await page.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x - 12, y: r.y - 12, width: r.width + 24, height: r.height + 24, scale: 4 };
  })()`);
    if (!box) throw new Error('no typing dots on screen');
    const readings = [];
    for (let f = 0; f < count; f++) {
      const file = `${name}-${theme}-f${String(f).padStart(2, '0')}`;
      await page.screenshot(path.join(OUT, `${file}.png`), box);
      readings.push(
        await page.eval(
          `[...document.querySelectorAll(${JSON.stringify(`${sel} > *`)})].map((e) => Number(getComputedStyle(e).opacity).toFixed(2)).join(' ')`
        )
      );
      await sleep(gapMs);
    }
    shots.push({
      name: `${name}-${theme}-frames`,
      route: '(in place)',
      theme,
      check: `Typing dots, ${count} frames ${gapMs} ms apart (f00…f${count - 1}); each dot's opacity per frame: ${readings
        .map((r) => `[${r}]`)
        .join(' ')}. All three must change, one after another.`,
      errors: [],
      clipped: [],
    });
    log('frames', name, theme);
  };

/**
 * A close-up of the working line's key: the agent's own key, pressed (down
 * and on a shallow depth) while it works, and how far its cap sits below
 * its box's top, so "it's pressed" is a number as well as a picture.
 */
const keyFrames = (name) => async (page, theme) => {
  const box = await page.eval(`(() => {
    const el = document.querySelector('[data-testid="agent-key-cap-working"]')?.parentElement;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x - 8, y: r.y - 8, width: r.width + 16, height: r.height + 16, scale: 4 };
  })()`);
  if (!box) throw new Error('no working key on screen');
  const file = `${name}-${theme}-key`;
  await page.screenshot(path.join(OUT, `${file}.png`), box);
  const down = await page.eval(`(() => {
    const cap = document.querySelector('[data-testid="agent-key-cap-working"]');
    return (cap.getBoundingClientRect().y - cap.parentElement.getBoundingClientRect().y).toFixed(1);
  })()`);
  shots.push({
    name: file,
    route: '(in place)',
    theme,
    check: `The agent's key on the working line, pressed: its cap sits ${down}px down in its box (the small key's press, 2 of 30), on a thin depth, in its own colourway and legend. Nothing moves.`,
    errors: [],
    clipped: [],
  });
  log('frames', `${name} key`, theme);
};

/** `--turn-place`: Acme Site's chat while its turn runs here, in a room, in another conversation (#24). */
const TURN_PLACE = (place, check) => [
  {
    name: `turn-place-${place}`,
    route: '/chat/site',
    ready: 'Acme Site',
    settle: 3500,
    check,
  },
];

/** `--live-work`: what agents are doing, live (QA 2 on Cypress, Finance gone quiet). */
const LIVE_WORK = [
  {
    name: 'live-agents',
    route: '/agents',
    ready: 'QA 2',
    settle: 2500,
    check:
      'QA 2: its key pressed (working), “Running the Cypress tests · 5m”; Finance: pressed, “No progress for 5 min”; no spinner beside either',
  },
  {
    name: 'live-step',
    route: '/chat/qa',
    ready: 'QA 2',
    settle: 2500,
    check:
      'Working row, one line, no bubble: QA 2’s small key cap, “Running the Cypress tests” (breathing gently), then muted “· 3 steps · 5:3x”; under it, on the words’ edge, “Test runs usually take a few minutes”. No dots, no “Show output” under the line',
  },
  {
    name: 'live-output',
    route: '/chat/qa',
    ready: 'QA 2',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Running the Cypress tests');
      await sleep(600);
      await page.clickText('Show output');
      await sleep(600);
    },
    check:
      'The line opened: the steps so far under it (icons under the key cap, words on the line’s edge), ending on “Running the Cypress tests” with its own timer, “Last activity … · using the CPU” and the last lines Cypress printed in mono on a quiet panel, all inside that step; the hint after the list',
  },
  {
    name: 'live-finished',
    route: '/chat/qa',
    ready: 'QA 2',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Worked 8 min · 3 steps');
      await sleep(600);
      await page.clickText('Show output');
      await sleep(600);
    },
    check:
      'Finished timeline: “Tried to run the Cypress tests · 6m 12s · 42 passed, 3 failed”, its last output lines open under it',
  },
  {
    name: 'live-stalled',
    route: '/chat/fin',
    ready: 'Finance',
    settle: 2500,
    check:
      'The working line reads “No progress for 5 min · Building the project” with Finance’s key at rest (its side showing, not pressed) and the words not breathing, “Last activity …” under it on the words’ edge, then quiet text actions “Check on it” and “Stop” at the right edge',
  },
  {
    name: 'live-check',
    route: '/chat/fin',
    ready: 'Finance',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Check on it');
      await sleep(900);
    },
    check: 'What the Mac saw, one quiet line under the line, on the words’ edge, above the actions',
  },
];

/** `--importing`: the Chief mid-import and the Designer working. */
const IMPORTING = [
  {
    name: 'typing',
    route: '/chat/design',
    ready: 'Designer',
    settle: 2500,
    check:
      'Under the last message, one line: Designer’s key, pressed (down on a thin depth), then “Checking the button tokens” breathing gently and a muted count and time. No dots: the key says it’s working',
    frames: keyFrames('typing'),
  },
  {
    name: 'import-live',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    settle: 2500,
    check:
      'One bar above the composer, one line: blue typing dots, “Importing from Grok”. The working row under the chat has the same dots (mid-import it has no words, so the dots speak)',
    frames: dotFrames('typing'),
  },
  {
    name: 'import-screen-live',
    route: '/import',
    ready: 'Import agents',
    settle: 2500,
    check:
      'Step 3: blue typing dots, “Grok is telling Chief of Staff what each agent does”, then muted tabular “2 agents staged · 37 conversations” under the words',
  },
];

/** `--heavy`: an account in daily use (17 agents, ~40 cards waiting, long chats). */
/** Agents in folders made on the Mac (`--folders`). */
const FOLDERS = [
  {
    name: 'agents-folders',
    route: '/agents',
    ready: 'Not in a folder',
    check:
      'The Chief first, no label; then section labels in the Agents/Rooms header style: Pinned over Designer, Website over Acme Site and QA 2, Operations over Ops, Not in a folder over Finance. No Design label (its one agent is pinned at the top), no empty folders',
  },
  {
    name: 'agents-folders-folded',
    route: '/agents',
    ready: 'Not in a folder',
    act: async (page) => {
      await page.clickText('Website');
      await page.clickText('Rooms');
      await sleep(400);
    },
    check:
      'Website and Rooms folded on a tap: just their labels with a right chevron, the rows under them gone; Pinned, Operations and Not in a folder still open with a down chevron; labels at the bigger size',
  },
  {
    name: 'agents-folders-reopened',
    route: '/agents',
    ready: 'Not in a folder',
    act: async (page) => {
      await page.clickText('Website');
      await page.clickText('Rooms');
      await sleep(400);
    },
    check: 'Website and Rooms opened again on a tap: Acme Site, QA 2 and the two rooms are back',
  },
];

const HEAVY = [
  {
    name: 'heavy-agents',
    route: '/agents',
    ready: 'Recruiting Coordinator',
    pages: 4,
    check: 'Density with 17 agents; needs-you first; long names truncate once; counts align',
  },
  {
    name: 'heavy-chat-inbox',
    route: '/chat/inbox',
    ready: 'Inbox Zero',
    pages: 8,
    check: 'Long chat: markdown, tables, code, timelines, a result card, then a run of cards',
  },
  {
    name: 'heavy-chat-recruit',
    route: '/chat/recruit',
    ready: 'Recruiting Coordinator',
    pages: 3,
    check: 'A long name in the header; login and key cards in a row',
  },
  {
    name: 'heavy-chat-chief',
    route: '/chat/chief',
    ready: 'Chief of Staff',
    settle: 3000,
    check: 'Bars with an import an hour in; the composer above them',
  },
  {
    name: 'heavy-chat-ci',
    route: '/chat/ci',
    ready: 'Competitive Intelligence',
    pages: 3,
    check: 'Code block and result card in a long chat',
  },
  {
    name: 'heavy-search',
    route: '/search?q=renewal',
    settle: 3500,
    check: 'Many hits across agents: rows align, names truncate, snippets wrap to two lines',
  },
  {
    name: 'heavy-agent-sheet',
    route: '/agent/recruit',
    ready: 'Recruiting Coordinator',
    pages: 3,
    check: 'Paused routines; a long name and role',
  },
  {
    name: 'heavy-import',
    route: '/import',
    ready: 'Import agents',
    check: 'Import an hour in: 16 staged, 11 imported, 412 conversations',
  },
  { name: 'heavy-settings', route: '/settings', pages: 2, check: 'Settings with a busy account' },
];

/** The heavy account with the Mac out of reach. */
const HEAVY_OFFLINE = [
  {
    name: 'heavy-offline-agents',
    route: '/agents',
    settle: 5000,
    check: 'Saved heavy list, "as of …"',
  },
  {
    name: 'heavy-offline-chat-inbox',
    route: '/chat/inbox',
    settle: 5000,
    check: 'A run of cards disabled with one note, not one per card',
  },
];

/** `--team-setup`: sixteen agents just imported, and the checklist in the Chief's chat. */
/**
 * `--torture`: the chat torture set (dev/mock-torture.ts). Besides the
 * pictures, the event shots drive `/dev/torture` and check the chat's text:
 * a line shown twice, out of order or a dead draft is recorded as a failure.
 */
const torture = (what) => fetch(`${MOCK}/dev/torture?${what}`).then((r) => r.text());
/** How many times each text shows in the chat, as the reader sees it. */
const countIn = (page, texts) =>
  page.eval(`(() => {
    const body = document.body.innerText;
    return ${JSON.stringify(texts)}.map((t) => body.split(t).length - 1);
  })()`);
const expectCounts = async (page, texts, want) => {
  const got = await countIn(page, texts);
  texts.forEach((t, i) => {
    if (got[i] !== want[i])
      page.errors.push(`failed: “${t}” shown ${got[i]}×, expected ${want[i]}×`);
  });
};
// The chat is an inverted list: its scroll starts at the newest line, and older ones are further on.
const scrollChatToEnd = async (page) => {
  await page.eval(FIND_SCROLLER);
  await page.eval('window.__qaScroller && (window.__qaScroller.scrollTop = 0)');
  await sleep(500);
};
/** Scroll back through an inverted chat until a text is drawn (or 20 screens, then give up). */
const scrollBackTo = async (page, text) => {
  await page.eval(FIND_SCROLLER);
  for (let i = 0; i < 20; i++) {
    const [n] = await countIn(page, [text]);
    if (n > 0) return;
    await page.eval('window.__qaScroller && (window.__qaScroller.scrollTop += 600)');
    await sleep(350);
  }
};
/** Where on screen a text is drawn (the inverted list's DOM order is newest first). */
const topOf = (page, text) =>
  page.eval(`(() => {
    const el = [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && e.textContent.includes(${JSON.stringify(text)})).pop();
    return el ? el.getBoundingClientRect().top : null;
  })()`);
// The composer on a narrow and a wide phone, the model chip, and Agent controls.
const resize = (page, width) =>
  page.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, width });
const tapChip = (page) =>
  page.clickWhere(
    `() => [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label').startsWith('Runs on'))`,
    'the engine chip'
  );
const closeSheet = (page) => page.eval('history.back()').then(() => sleep(900));
// The chip is in the card's row: words that wrap make the card.
const LONG_ASK =
  'Can you pull last week’s numbers together for the Monday review, and flag anything that moved more than ten percent?';
const openControls = async (page) => {
  await clearField(page);
  await page.type(LONG_ASK);
  await sleep(700);
  await tapChip(page);
  await sleep(1200);
};
const closeAndClear = async (page) => {
  await closeSheet(page);
  await clearField(page);
};
const ENGINE = [
  ...[320, 360, 430].map((width) => ({
    name: `composer-empty-${width}`,
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await resize(page, width);
      await sleep(600);
    },
    check: `Empty at ${width}pt wide: one capsule, the placeholder on one line (clipped with an ellipsis if it doesn't fit)`,
    after: async (page) => resize(page, VIEWPORT.width),
  })),
  {
    name: 'composer-chip',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await page.type(
        'Can you pull last week’s numbers together for the Monday review, and flag anything that moved more than ten percent?'
      );
      await sleep(700);
    },
    check:
      'The card’s row: only the + at the left and a neutral Send at the right (no model chip, no mic once there are words); the model lives in the ⋯ menu',
    after: clearField,
  },
  {
    name: 'controls-sheet',
    route: '/chat/design',
    ready: 'Designer',
    act: openControls,
    check:
      'Agent controls: “Designer · Opus 5.5 · High”, then Model (Default ticked, saying it is Opus 5.5 now; “Switch to Codex…” under it), Effort (High ticked), how much it does on its own, Usage, More about Designer',
    pages: 3,
    after: closeAndClear,
  },
  {
    name: 'controls-effort-changed',
    route: '/chat/design',
    ready: 'Designer',
    act: async (page) => {
      await openControls(page);
      await page.clickText('Medium');
      await sleep(900);
      await closeSheet(page);
      await sleep(600);
    },
    check:
      'Back in the chat: one quiet line “Now on Claude Code’s default model · Medium from its next message”, and the chip reads “Opus 5.5 · Medium”',
    after: clearField,
  },
  {
    name: 'controls-busy',
    route: '/chat/ops',
    ready: 'Ops',
    act: openControls,
    check:
      'Ops is working: the sheet says to change the model and effort once it’s done with this, their rows dimmed; the level stays open',
    pages: 2,
    after: closeAndClear,
  },
];
const TORTURE = [
  {
    name: 'torture-chat',
    route: '/chat/torture',
    ready: 'Torture',
    pages: 12,
    check:
      'Every kind of line: day dividers, the code block and wide table scroll inside their own frames (never the page), URLs and tokens wrap inside the screen, emoji / CJK / Hebrew / Arabic render, images are link chips, expired card a receipt, result v2 says what changed, nothing touches the screen edges',
  },
  {
    name: 'torture-events',
    route: '/chat/torture',
    ready: 'Torture',
    settle: 2500,
    act: async (page) => {
      await scrollChatToEnd(page);
      await torture('do=duplicate');
      await torture('do=outOfOrder');
      await torture('do=burst&n=12');
      await torture('do=stream&n=8');
      await torture('do=lateDraft');
      await torture('do=answer');
      await torture('do=replace');
      await sleep(2000);
      await scrollChatToEnd(page);
      await expectCounts(
        page,
        [
          'Burst line 1 of 12',
          'Burst line 12 of 12',
          'Written first (arrives second).',
          'Half of it',
          '(edited: one line added)',
        ],
        [1, 1, 1, 0, 1]
      );
      const first = await topOf(page, 'Written first');
      const second = await topOf(page, 'Written second');
      if (first == null || second == null || first > second)
        page.errors.push(
          `failed: an overtaken line is shown below the line written after it (tops ${first} / ${second})`
        );
    },
    check:
      'After a duplicated event, two lines out of order, a burst of 12, a streamed reply, a late draft, a card answered and a reply edited: each line once, in time order, no leftover draft, the newest line in view',
  },
  {
    name: 'torture-reconnect',
    route: '/chat/torture',
    ready: 'Got both.',
    settle: 2000,
    act: async (page) => {
      // The Mac restarts (a new epoch): the phone gets a snapshot and re-reads the chat.
      await startMock('--torture');
      await sleep(6000);
      await scrollChatToEnd(page);
      await expectCounts(page, ['Got both.'], [1]);
      // Older lines sit further back than the list draws ahead (`windowSize`),
      // more so after torture-events added a burst and a long reply: a count
      // taken at the newest end saw 0 of them now and then without anything
      // missing. Read back to it, then count.
      await scrollBackTo(page, 'Plan for the week?');
      await expectCounts(page, ['Plan for the week?'], [1]);
    },
    check:
      'After the Mac restarts mid-chat: reconnected, every line once, nothing stale or doubled',
  },
  {
    name: 'torture-long',
    route: '/chat/longchat',
    ready: 'Answer 4999',
    settle: 2500,
    act: async (page) => {
      await page.eval(FIND_SCROLLER);
      for (let i = 0; i < 25; i++) {
        await page.eval('window.__qaScroller && (window.__qaScroller.scrollTop = 1e9)');
        await sleep(400);
      }
      // Deep in the history now: the oldest pages loaded, each line once.
      const deep = await page.eval(
        `(() => { const m = [...document.body.innerText.matchAll(/Question (\\d+):/g)].map((x) => +x[1]); return { n: m.length, min: Math.min(...m), dups: m.length - new Set(m).size }; })()`
      );
      if (deep.dups) page.errors.push(`failed: ${deep.dups} questions shown twice`);
      if (!(deep.min < 4800))
        page.errors.push(`failed: scrolling up never got past Question ${deep.min}`);
    },
    check:
      'A 5,000-line chat scrolled up through several pages: older lines load above, nothing doubled at a page seam',
  },
  {
    name: 'torture-empty',
    route: '/chat/quiet',
    ready: 'Quiet',
    check: 'An agent with no lines: its empty state, the composer usable, no stray divider or time',
  },
];

/**
 * A Mac just set up (`--solo`): only the Chief, its stored greeting and
 * nothing else. What a new phone lands on, and its first chat.
 */
const FIRST_RUN = [
  {
    name: 'firstrun-agents',
    route: '/agents',
    ready: 'Chief of Staff',
    settle: 2500,
    check: 'Only the Chief, its greeting as the preview; nothing that looks broken or empty',
  },
  {
    name: 'firstrun-catch-up',
    route: '/catch-up',
    settle: 2500,
    check:
      'Nothing waiting on a first day: the calm check, “All caught up” said once, why it is empty and the way to the Chief; spacing even top to bottom',
  },
  {
    name: 'firstrun-chat-chief',
    route: '/chat/chief',
    ready: 'Tell me what’s on your plate',
    settle: 2500,
    check:
      'The Chief’s greeting, then the desk’s four ideas as chips under it (Brief me every morning · Make me an agent · Research it and write it up · Plan a trip), and the composer empty',
  },
  {
    name: 'firstrun-chat-chief-idea',
    route: '/chat/chief',
    ready: 'Brief me every morning',
    settle: 2000,
    act: async (page) => {
      await page.clickText('Brief me every morning');
      await sleep(800);
    },
    after: async (page) => {
      await page.eval(
        `(() => { const t = document.querySelector('textarea'); if (!t) return; const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`
      );
      await sleep(400);
    },
    check:
      'A chip typed its whole brief into the composer (ending “My topics: ”) and nothing was sent; the chips stay until you send',
  },
  {
    name: 'firstrun-projects',
    route: '/projects',
    settle: 2500,
    check: 'No projects yet, said in one line',
  },
];

const TEAM_SETUP = [
  {
    name: 'setup-in-timeline',
    route: '/chat/chief',
    ready: 'Tomorrow is quiet',
    settle: 2500,
    check:
      'The newest lines at the foot are your “Thanks. I’ll do the logins tonight…” and the Chief’s reply about tomorrow, never the card. Above the composer one amber bar, “A few things to finish setting up your team · 0 of 4 done”, with Continue',
  },
  {
    name: 'setup-continue',
    route: '/chat/chief',
    ready: 'Tomorrow is quiet',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Continue');
      await sleep(1200);
    },
    check:
      'Continue scrolled up to the card where it was posted, under the import line, lit briefly; the two later messages are under it',
  },
  {
    name: 'setup-logins',
    route: '/chat/chief',
    ready: 'Setting up your team',
    settle: 2500,
    check:
      'One card in the Chief’s chat where it was posted, under the import line: “Setting up your team”, quiet “0 of 4 done”, the source line “A few things to finish… from Grok Bot”, a quiet set-aside note (no count). Add logins open with five rows and Add; the other steps folded rows with chevrons. Skip is quiet; no accent fill anywhere',
  },
  {
    name: 'setup-routines',
    route: '/chat/chief',
    ready: 'Setting up your team',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Switch on routines');
      await sleep(800);
    },
    check:
      'Routines unfolded: who · when, what it does, a switch each (one on); Skip, then a neutral Done',
  },
  {
    name: 'setup-hello',
    route: '/chat/chief',
    ready: 'Setting up your team',
    settle: 2500,
    act: async (page) => {
      await page.clickText('Say hi to your team');
      await sleep(800);
      await scrollToText('Say hi to your team')(page);
    },
    check:
      'Say hi: one row per agent with its badge; two “Said hi”, Order QA “Replying…” with a spinner, the rest a Say hi button, disabled while Order QA replies',
  },
  {
    name: 'setup-done-step',
    route: '/chat/chief',
    ready: 'Setting up your team',
    settle: 2500,
    act: async (page) => {
      await page.clickText('What they’re missing');
      await sleep(600);
      // A second theme finds it skipped already: open it again first.
      await page
        .clickText('Open again')
        .then(() => sleep(1200))
        .catch(() => {});
      await page.clickText('Skip');
      await sleep(1500);
    },
    check:
      'What they’re missing skipped: its row reads “Skipped” with a dash, the meta “1 of 4 done”, the step folded',
  },
  {
    name: 'setup-set-aside',
    route: '/chat/imp0',
    ready: 'Newsletter',
    settle: 2500,
    check:
      'Newsletter: the import line, its login card, and the set-aside request as a receipt: clock, “Set aside · Run a command”; a tap shows why and that nothing ran',
  },
];

// ---- Report -------------------------------------------------------------------------

function report(meta) {
  const lines = [
    '# Phone screens (web build)',
    '',
    `${shots.length} shots at ${VIEWPORT.width}×${VIEWPORT.height} @${VIEWPORT.deviceScaleFactor}x, themes: ${THEMES.join(', ')}. ${meta}`,
    '',
    'Web-only artifacts to ignore: the tab bar is a pill at the top, there are no safe areas or',
    'iOS large titles, icons are Material Symbols, images behind auth are grey. See docs/mobile.md.',
    '',
  ];
  for (const s of shots) {
    lines.push(`## ${s.name}`, '', `- Route: \`${s.route}\``, `- Check: ${s.check}`);
    if (s.errors.length)
      lines.push(
        `- Console: ${s.errors
          .slice(0, 5)
          .map((e) => `\`${e}\``)
          .join('; ')}`
      );
    if (s.clipped.length)
      lines.push(
        `- Cut off: ${s.clipped
          .slice(0, 8)
          .map((t) => `“${t}”`)
          .join('; ')}`
      );
    lines.push('', `![${s.name}](${s.name}.png)`, '');
  }
  return lines.join('\n');
}

// ---- Main ---------------------------------------------------------------------------

/**
 * One send, frame by frame: from the press of Send to the agent's first
 * words. A recorder in the page reads, every animation frame, where the sent
 * bubble is, how many copies of it are drawn, whether its DOM node was
 * replaced, whether "Sending…" shows, and where the composer and the row
 * before it sit; a screencast keeps the pictures. Any jump the eye calls
 * "it tweaks" is a line in `send-<theme>/frames.md`.
 */
async function sendFrames(page, theme) {
  const dir = path.join(OUT, `send-${theme}`);
  rmSync(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const text = `Can you tighten the spacing on the pricing cards and check the hover states on phones too? (${theme})`;
  await page.goto(`${WEB}/chat/design`);
  await page.waitFor(`document.body.innerText.includes('Designer')`, 20_000, 'Designer');
  await sleep(2500);
  await page.type(text, 'textarea');
  await sleep(800);
  // The row that was newest before the send: its text, to follow it.
  await page.eval(`(() => {
    const field = document.querySelector('textarea').getBoundingClientRect().top;
    const rows = [...document.querySelectorAll('[dir="auto"]')]
      .filter((e) => e.innerText?.trim().length > 12 && !e.closest('textarea'))
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ r }) => r.height && r.bottom < field - 40 && r.top > 80);
    rows.sort((a, b) => b.r.bottom - a.r.bottom);
    window.__qaAnchor = rows[0]?.e ?? null;
  })()`);
  const frames = [];
  const onFrame = (msg) => {
    if (msg.method !== 'Page.screencastFrame') return;
    frames.push({ t: Date.now(), data: msg.params.data });
    page.send('Page.screencastFrameAck', { sessionId: msg.params.sessionId }).catch(() => {});
  };
  page.listeners.add(onFrame);
  await page.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.eval(`(() => {
    const sent = ${JSON.stringify(text)};
    const ids = new WeakMap(); let next = 1;
    const id = (n) => { if (!ids.has(n)) ids.set(n, next++); return ids.get(n); };
    const log = (window.__qaLog = []);
    const t0 = performance.now();
    const tick = () => {
      const field = document.querySelector('textarea');
      const bubbles = [...document.querySelectorAll('[dir="auto"]')].filter(
        (e) => e.innerText?.trim() === sent && !e.closest('textarea')
      );
      const texts = document.body.innerText;
      const a = window.__qaAnchor;
      log.push({
        t: Math.round(performance.now() - t0),
        n: bubbles.length,
        y: bubbles.map((b) => Math.round(b.getBoundingClientRect().top)),
        node: bubbles.map(id),
        sending: texts.includes('Sending…'),
        queued: texts.includes('Queued ·'),
        field: field ? Math.round(field.getBoundingClientRect().top) : null,
        anchor: a && a.isConnected ? Math.round(a.getBoundingClientRect().top) : null,
      });
      if (performance.now() - t0 < 4000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })()`);
  const t0 = Date.now();
  await sleep(150);
  await page.clickLabel('Send');
  await sleep(4200);
  await page.send('Page.stopScreencast');
  page.listeners.delete(onFrame);
  const rec = await page.eval('window.__qaLog');
  // Changes only: a row per frame where anything moved or appeared.
  const lines = [];
  let prev = null;
  for (const f of rec) {
    const key = JSON.stringify({ ...f, t: 0 });
    if (key === prev) continue;
    prev = key;
    lines.push(
      `| ${f.t} | ${f.n} | ${f.y.join(', ')} | ${f.node.join(', ')} | ${f.sending ? 'yes' : ''} | ${f.queued ? 'yes' : ''} | ${f.field ?? ''} | ${f.anchor ?? ''} |`
    );
  }
  for (const [i, f] of frames.entries()) {
    await writeFile(
      path.join(dir, `f${String(i).padStart(3, '0')}-${f.t - t0}ms.png`),
      Buffer.from(f.data, 'base64')
    );
  }
  await writeFile(
    path.join(dir, 'frames.md'),
    [
      `# One send, frame by frame (${theme})`,
      '',
      `Recorder from 150 ms before Send for 4 s; a row for each frame where something changed. ${frames.length} screencast frames saved beside this file.`,
      '',
      '| ms | copies | bubble top | node | Sending… | Queued | field top | row before |',
      '|---|---|---|---|---|---|---|---|',
      ...lines,
      '',
    ].join('\n')
  );
  shots.push({
    name: `send-${theme}`,
    route: '/chat/design',
    theme,
    check: `One send, frame by frame: see send-${theme}/frames.md. One copy of the bubble throughout, one node, no jump back down`,
    errors: [...new Set(page.errors)],
    clipped: [],
  });
  page.errors = [];
  log(`send frames ${theme}: ${frames.length} pictures, ${lines.length} changes`);
}
// ---- Long-chat timings (`--phases perf`) ---------------------------------------------

/**
 * Before any page script: long tasks, and when the newest line of the
 * 5,000-line "Long Rich" chat first shows (`dev/mock-torture.ts`).
 */
const PERF_PRELUDE = `(() => {
  window.__lt = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ s: e.startTime, d: e.duration }); })
      .observe({ type: 'longtask', buffered: true });
  } catch {}
  const mo = new MutationObserver(() => {
    if (window.__newest === undefined && location.pathname.includes('longrich') && document.body.innerText.includes('Question 4995:')) {
      window.__newest = performance.now();
      mo.disconnect();
    }
  });
  document.addEventListener('DOMContentLoaded', () => mo.observe(document.body, { childList: true, subtree: true, characterData: true }));
})()`;
const longTasksSince = (page, t0) =>
  page.eval(`(() => { const l = window.__lt.filter((e) => e.s + e.d >= ${t0});
    return { count: l.length, totalMs: Math.round(l.reduce((a, e) => a + e.d, 0)), max: Math.round(Math.max(0, ...l.map((e) => e.d))) }; })()`);
const frameStats = (ft) => {
  const s = [...ft].sort((a, b) => a - b);
  const q = (p) => +(s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0).toFixed(1);
  const total = ft.reduce((a, b) => a + b, 0) || 1;
  return {
    frames: ft.length,
    fps: +((ft.length / total) * 1000).toFixed(1),
    p50: q(0.5),
    p95: q(0.95),
    max: q(1),
    over33ms: ft.filter((f) => f > 33.4).length,
  };
};

/** The Long Rich chat on screen at its newest line; a picture of what was there instead. */
async function openedChat(page, failedShot) {
  try {
    await page.waitFor(
      `location.pathname.includes('longrich') && document.body.innerText.includes('Question 4995:')`,
      30_000,
      'the chat'
    );
  } catch (error) {
    await page.screenshot(path.join(OUT, failedShot)).catch(() => {});
    throw error;
  }
}

async function perfLongChat(page) {
  const results = {};
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: PERF_PRELUDE });
  // Cold: a deep link straight into the chat (the app starts, reconnects, reads the newest page).
  const cold = [];
  for (let i = 0; i < 3; i++) {
    await page.goto(`${WEB}/chat/longrich`);
    await page.waitFor('window.__newest !== undefined', 60_000, 'the newest line');
    await sleep(1500);
    cold.push({
      newestMs: Math.round(await page.eval('window.__newest')),
      longTasks: await longTasksSince(page, 0),
    });
  }
  results.cold = cold;
  log('perf', `cold ${JSON.stringify(cold)}`);
  // Warm: the app already running on the agents list, then into the chat
  // (an in-app navigation, as a tap makes it).
  const warm = [];
  // `QA_PROFILE=1`: a .cpuprofile of the last open (and of the scroll, below).
  const profileOpen = !!process.env.QA_PROFILE;
  for (let i = 0; i < 3; i++) {
    await page.goto(`${WEB}/agents`);
    await page.waitFor(`document.body.innerText.includes('Long Rich')`, 60_000, 'the agents list');
    await sleep(2500);
    if (profileOpen && i === 2) {
      await page.send('Profiler.enable');
      await page.send('Profiler.setSamplingInterval', { interval: 100 });
      await page.send('Profiler.start');
    }
    const t0 = await page.eval('performance.now()');
    await page.eval(
      `history.pushState(null, '', '/chat/longrich'); dispatchEvent(new PopStateEvent('popstate'))`
    );
    await openedChat(page, 'perf-warm-failed.png');
    const t1 = await page.eval(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now()))))'
    );
    await sleep(1000);
    if (profileOpen && i === 2) {
      const { profile: p } = await page.send('Profiler.stop');
      await writeFile(path.join(OUT, 'perf-open.cpuprofile'), JSON.stringify(p));
    }
    warm.push({ openMs: Math.round(t1 - t0), longTasks: await longTasksSince(page, t0) });
  }
  results.warm = warm;
  log('perf', `warm ${JSON.stringify(warm)}`);
  // Scrolling up (older lines: further on in the inverted list), 30 s at 250 px a frame.
  // The chat's own list: the agents list stays mounted under it in the stack.
  await page.eval(`(() => {
    const els = [...document.querySelectorAll('div')].filter((e) =>
      e.scrollHeight > e.clientHeight + 20 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) &&
      e.innerText.includes('Question 4995:'));
    els.sort((a, b) => a.innerText.length - b.innerText.length);
    window.__qaScroller = els[0] ?? null;
  })()`);
  const t0 = await page.eval('performance.now()');
  // `QA_PROFILE=1`: a .cpuprofile of the scroll beside the numbers.
  const profile = !!process.env.QA_PROFILE;
  if (profile) {
    await page.send('Profiler.enable');
    await page.send('Profiler.start');
  }
  const scroll = await page.eval(`(async () => {
    const el = window.__qaScroller;
    const ft = [];
    let last = performance.now();
    const start = last;
    while (performance.now() - start < 30000) {
      el.scrollTop += 250;
      await new Promise((r) => requestAnimationFrame(r));
      const t = performance.now();
      ft.push(t - last);
      last = t;
    }
    const q = [...document.body.innerText.matchAll(/Question (\\d+):/g)].map((x) => +x[1]);
    return { ft, oldestShown: Math.min(...q), domNodes: document.getElementsByTagName('*').length };
  })()`);
  if (profile) {
    const { profile: p } = await page.send('Profiler.stop');
    await writeFile(path.join(OUT, 'perf-scroll.cpuprofile'), JSON.stringify(p));
  }
  results.scroll = {
    ...frameStats(scroll.ft),
    longTasks: await longTasksSince(page, t0),
    oldestQuestionReached: scroll.oldestShown,

    domNodes: scroll.domNodes,
    heapMB: +((await page.eval('performance.memory?.usedJSHeapSize ?? 0')) / 1048576).toFixed(1),
  };
  await writeFile(path.join(OUT, 'perf-long-chat.json'), JSON.stringify(results, null, 2));
  log('perf', JSON.stringify(results));
}

// ---- Requests and renders (`--phases net`) ------------------------------------------

/**
 * Before any page script: a stand-in for the React DevTools hook that counts
 * commits and the components each one rendered (by name), so a run can say
 * how much of the tree an event or a tap re-renders. React sees a hook and
 * turns its profiling timers on, which is what dates each fiber's render.
 */
const RENDER_PRELUDE = `(() => {
  const counts = { commits: 0, renders: 0, byName: {}, roots: {} };
  window.__renders = counts;
  let since = 0;
  const nameOf = (f) => {
    const t = f.type;
    if (!t) return '?';
    if (typeof t === 'function') return t.displayName || t.name || 'anon';
    if (t.render) return t.displayName || t.render.displayName || t.render.name || 'forwardRef';
    if (t.type) return t.displayName || nameOf({ type: t.type });
    return '?';
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(r) { this.renderers.set(1, r); return 1; },
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
    onCommitFiberRoot(_id, root) {
      counts.commits++;
      // A render whose parent component didn't render is where it started (a
      // store subscription, state, context): counted apart as \`roots\`.
      const stack = [[root.current, false]];
      while (stack.length) {
        const [f, parentRendered] = stack.pop();
        let rendered = parentRendered;
        if ([0, 1, 11, 14, 15].includes(f.tag)) {
          // Visited this commit (dated) and not bailed out (PerformedWork).
          rendered = f.actualStartTime >= since && (f.flags & 1) === 1;
          if (rendered) {
            counts.renders++;
            const n = nameOf(f);
            counts.byName[n] = (counts.byName[n] || 0) + 1;
            if (!parentRendered) {
              // Named with the component that drew it, which is usually the one to look at.
              const o = f._debugOwner;
              const k = o && o.type ? n + ' in ' + nameOf(o) : n;
              counts.roots[k] = (counts.roots[k] || 0) + 1;
            }
          }
        }
        if (f.sibling) stack.push([f.sibling, parentRendered]);
        if (f.child) stack.push([f.child, rendered]);
      }
      since = performance.now();
    },
  };
})()`;

const resetRenders = (page) =>
  page.eval(
    `(() => { const c = window.__renders; c.commits = 0; c.renders = 0; c.byName = {}; c.roots = {}; })()`
  );
const readRenders = (page) =>
  page.eval(`(() => { const c = window.__renders;
    const top = Object.entries(c.byName).sort((a, b) => b[1] - a[1]).slice(0, 10);
    const roots = Object.entries(c.roots).sort((a, b) => b[1] - a[1]).slice(0, 12);
    return { commits: c.commits, renders: c.renders, top: Object.fromEntries(top), roots: Object.fromEntries(roots) }; })()`);
const resetRequests = () => fetch(`${MOCK}/dev/requests?reset=1`).then((r) => r.json());
async function readRequests() {
  const all = await (await fetch(`${MOCK}/dev/requests`)).json();
  const byMethod = {};
  for (const r of all) byMethod[r.method] = (byMethod[r.method] ?? 0) + 1;
  // The most requests inside any 250 ms: how hard a burst lands on the Mac.
  let burst = 0;
  for (let i = 0, j = 0; i < all.length; i++) {
    while (all[i].at - all[j].at > 250) j++;
    burst = Math.max(burst, i - j + 1);
  }
  return { total: all.length, burst250ms: burst, byMethod };
}
/** Requests and renders over `work`. */
async function measured(page, label, work) {
  await resetRequests();
  await resetRenders(page);
  const t0 = Date.now();
  const extra = (await work()) ?? {};
  const out = {
    ms: Date.now() - t0,
    ...extra,
    requests: await readRequests(),
    renders: await readRenders(page),
  };
  log('net', label, JSON.stringify(out));
  return out;
}
const navigate = (page, to) =>
  page.eval(
    `history.pushState(null, '', ${JSON.stringify(to)}); dispatchEvent(new PopStateEvent('popstate'))`
  );
const shows = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;

async function netAndRenders(page) {
  const results = {};
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RENDER_PRELUDE });
  await page.goto(`${WEB}/agents`);
  await page.waitFor(shows('Chief of Staff'), 60_000, 'the agents list');
  await sleep(4000);
  // Cold start with a saved copy: the reload reads it, then reconnects.
  results.cold = await measured(page, 'cold', async () => {
    await page.send('Page.navigate', { url: `${WEB}/agents` });
    const t0 = Date.now();
    let spinner = false;
    for (;;) {
      const s = await page
        .eval(
          `({ row: ${shows('Chief of Staff')}, spin: !!document.querySelector('[role="progressbar"]') })`
        )
        .catch(() => ({}));
      if (s.spin) spinner = true;
      if (s.row) break;
      if (Date.now() - t0 > 60_000) throw new Error('cold start never showed the list');
      await sleep(20);
    }
    const firstRowMs = Date.now() - t0;
    await sleep(5000);
    return { firstRowMs, spinnerBeforeRow: spinner };
  });
  // Nothing happening: what an idle, connected app costs.
  results.idle = await measured(page, 'idle', () => sleep(10_000));
  // Tabs, three times round.
  results.tabs = await measured(page, 'tabs', async () => {
    for (let i = 0; i < 3; i++) {
      for (const [to, text] of [
        ['/catch-up', 'Catch up'],
        ['/projects', 'Projects'],
        ['/search', 'Search'],
        ['/agents', 'Chief of Staff'],
      ]) {
        await navigate(page, to);
        await page.waitFor(shows(text), 10_000, to);
        await sleep(400);
      }
    }
  });
  // A chat, opened and left three times: the first open reads it, the rest show the copy.
  results.chat = await measured(page, 'chat', async () => {
    const opens = [];
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      await navigate(page, '/chat/site');
      await page.waitFor(
        `location.pathname === '/chat/site' && document.querySelector('textarea')`,
        15_000,
        'the chat'
      );
      opens.push(Date.now() - t0);
      await sleep(1500);
      await page.eval('history.back()');
      await page.waitFor(`location.pathname === '/agents'`, 10_000, 'back');
      await sleep(800);
    }
    return { openMs: opens };
  });
  // Tapping between chats quickly: the burst the Mac sees.
  results.burst = await measured(page, 'burst', async () => {
    for (let i = 0; i < 3; i++) {
      for (const id of ['main', 'site', 'main', 'site']) {
        await navigate(page, `/chat/${id}`);
        await sleep(120);
        await page.eval('history.back()');
        await sleep(120);
      }
    }
    await sleep(2000);
  });
  // The Mac going away and coming back under an open app.
  results.reconnect = await measured(page, 'reconnect', async () => {
    await killMock();
    await sleep(3000);
    await startMock();
    const t0 = Date.now();
    await page.waitFor(
      `!/Reconnecting|Can.t reach|Reaching|Not connected/.test(document.body.innerText)`,
      30_000,
      'reconnected'
    );
    const backMs = Date.now() - t0;
    await sleep(5000);
    return { backMs };
  });
  // A reply streaming into the open chat: what each draft event re-renders.
  await navigate(page, '/chat/site');
  await page.waitFor(`document.querySelector('textarea')`, 15_000, 'the chat');
  await sleep(1500);
  results.stream = await measured(page, 'stream', async () => {
    await page.type('Write me a long reply please', 'textarea');
    await sleep(200);
    await page.clickWhere(
      `() => [...document.querySelectorAll('[aria-label]')].find((e) => /^(Send|Queue)/.test(e.getAttribute('aria-label')))`,
      'Send'
    );
    await sleep(10_000);
  });
  // The same, watched from the agents list: what one agent's turn costs the rows.
  await sleep(5000);
  results.streamList = await measured(page, 'streamList', async () => {
    await page.type('And another long one', 'textarea');
    await sleep(200);
    await page.clickWhere(
      `() => [...document.querySelectorAll('[aria-label]')].find((e) => /^(Send|Queue)/.test(e.getAttribute('aria-label')))`,
      'Send'
    );
    await sleep(300);
    await page.eval('history.back()');
    await sleep(10_000);
  });
  await writeFile(path.join(OUT, 'net.json'), JSON.stringify(results, null, 2));
  log('net', 'written', path.join(OUT, 'net.json'));
}

async function main() {
  for (const p of [WEB_PORT, MOCK_PORT, CDP_PORT]) {
    if (!(await portFree(p)))
      throw new Error(
        `Port ${p} is in use; pass another with --web-port / --mock-port / --cdp-port`
      );
  }
  await mkdir(OUT, { recursive: true });
  const started = Date.now();
  await startMock();
  log(`starting expo web on ${WEB_PORT} (the first bundle takes a while)`);
  run(
    'expo',
    path.join(ROOT, 'node_modules/.bin/expo'),
    ['start', '--web', '--port', String(WEB_PORT)],
    {
      CI: '1',
      EXPO_NO_TELEMETRY: '1',
      BROWSER: 'none',
    }
  );
  await waitForUrl(WEB, 120_000, 'expo web');
  await startChrome();
  const page = await openTab();
  await setTheme(page, THEMES[0]);

  // Before pairing: the welcome (Tailscale on, then scan), then a Mac that
  // never answers (a silent server in the link's place): "Reaching…" while
  // it waits, then the reason, never a spinner forever.
  const link = await (await fetch(`${MOCK}/dev/link`)).text();
  const d = new URL(link.replace(/^[^:]+:\/\//, 'http://x/')).searchParams.get('d');
  // The pairing screens take minutes (an unreachable host times out); `--no-pair` skips them.
  if (!args.includes('--no-pair')) await prePairShots(page, d);
  if (phase('demo')) await demoShots(page);

  // Pair through the real confirm screen. The demo's shots end on the last
  // theme: put the first back, or "pair-confirm-light" is drawn dark.
  await setTheme(page, THEMES[0]);
  await page.goto(`${WEB}/pair?d=${d}`);
  await page.waitFor(
    `[...document.querySelectorAll('body *')].some((e) => e.innerText?.trim() === 'Pair')`,
    180_000,
    'the pairing screen'
  );
  await sleep(800);
  if (wanted(`pair-confirm-${THEMES[0]}`))
    await capture(page, `pair-confirm-${THEMES[0]}`, {
      route: '/pair?d=…',
      check: 'Which Mac, where, what it replaces',
      theme: THEMES[0],
    });
  await page.clickText('Pair');
  // The mock allows after 1.5 s: the phone's half of the wait, then the moment.
  await setTheme(page, THEMES[0]);
  await page
    .waitFor(`document.body.innerText.includes('Click Allow on your Mac')`, 10_000, 'the wait')
    .then(async () => {
      await sleep(400);
      if (wanted(`pair-waiting-${THEMES[0]}`))
        await capture(page, `pair-waiting-${THEMES[0]}`, {
          route: '/pair?d=… (waiting for the desk)',
          check:
            '“Click Allow on your Mac” with a spinner, the code’s last four, Cancel; bar at 7 of 7',
          theme: THEMES[0],
        });
    })
    .catch(() => {});
  await page
    .waitFor(`document.body.innerText.includes('Paired with')`, 15_000, 'the paired moment')
    .then(async () => {
      await sleep(700);
      if (wanted(`pair-paired-${THEMES[0]}`))
        await capture(page, `pair-paired-${THEMES[0]}`, {
          route: '/pair?d=… (allowed)',
          check:
            'A tick, “Paired with <Mac>”, the bar full; alerts asked once or “Opening your agents…”',
          theme: THEMES[0],
        });
    })
    .catch(() => {});
  await page.waitFor(
    `location.pathname.startsWith('/agents') || document.body.innerText.includes('Chief of Staff')`,
    30_000,
    'pairing to finish'
  );
  await sleep(3000);
  log('paired');

  const each = async (list) => {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const s of list) await screen(page, theme, s);
    }
    // So far, after every phase: a run stopped part-way (its time ran out) still says what it saw.
    await writeFile(
      path.join(OUT, 'report.md'),
      report(`Unfinished: ${Math.round((Date.now() - started) / 1000)} s so far.`)
    );
  };

  // Nothing opened yet: the deep-linked chat has nothing saved.
  if (phase('fresh')) {
    await stopMock();
    await each(OFFLINE_FRESH);
  }

  if (phase('live') || phase('cached')) {
    await startMock();
    if (phase('live')) await each(LIVE);
    if (phase('cached')) {
      await stopMock();
      await each(OFFLINE_CACHED);
    }
  }

  if (phase('impostor')) {
    await startMock('--impostor');
    await each(NOT_YOUR_MAC);
  }

  if (phase('bars')) {
    await startMock('--bars');
    await page.goto(`${WEB}/agents`);
    await sleep(4000); // reconnect to the real key again
    await each(BARS);
  }

  if (phase('usage-accounts')) {
    await startMock('--usage', 'room');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each([
      {
        name: 'usage-glance',
        route: '/agents',
        ready: 'Agents',
        check:
          'Under the Agents title, one compact card before the first row: "Usage" over "28% · refills in …" (the desk foot\'s words, H-09: no "used", no chip, no count) and a chevron at the right, then ONE bar that fills with use, a short fill at 28% (never a segment per account); air above and below, neutral ink',
      },
      {
        name: 'usage-total',
        route: '/usage',
        ready: 'Usage',
        check:
          'The total first: "All accounts", a large "72% left", "across 2 accounts", "Next refill in …". ONE bar filled to 72%, then how it is averaged; nothing listed under it in the card. Then "Accounts": one grouped card with a row each (keycap 1 filled for the one in use, name, % left, a thin bar, the pill and ⟳ countdown, who used it, a ticked "New work starts here" on the one in use and "Use for new work" on the others, a chevron).',
      },
      {
        name: 'usage-account',
        route: '/usage-account?engine=claude&account=default',
        ready: 'Usage',
        check:
          '"‹ Usage" above the account’s name as the title; a card with a large keycap, "In use", "1st in the order · Max plan · …" and its place arrows; then "Limits" with Limits | Tokens at its right, and each limit its own card: name and ⟳ chip, a big "% left", the pace-marked bar, a now → refills line when it runs out early, the pace sentence and "Refills …", as the desk’s account page.',
      },
      {
        name: 'usage-account-tokens',
        route: '/usage-account?engine=claude&account=default',
        ready: 'Limits',
        act: async (page) => {
          await page.clickText('Tokens');
          await sleep(700);
        },
        check:
          '"This week" on one line with Limits | Tokens, so flipping them never moves the page; a table card: Agent / Tokens / Messages, each row an agent key, name, a thin share bar and right-aligned figures, then "Tokens as Claude Code or Codex reported them … Not a cost".',
      },
      {
        name: 'usage-total-accounts',
        route: '/usage',
        ready: 'Usage',
        act: scrollToText('Accounts'),
        check:
          '"Accounts" as a heading with "Work starts on the first account with room …" under it; one list per engine when there are two, each row: keycap, name and % left, its plan, a thin bar, the pill and a ⟳ chip, who used it, "New work starts here" or "Use for new work", a chevron. Then "Runs on": each agent with its account at the right.',
      },
      {
        name: 'usage-runs-on',
        route: '/usage',
        ready: 'Usage',
        act: async (page) => {
          await scrollToText('Runs on')(page);
          await page.clickText('Any account');
          await sleep(500);
        },
        check:
          '"Runs on" with one line under it, then a card with one row per agent (its key, name, the account it runs on at the right); the first opened in place: "Any account" ticked, then each account with "Only this one, never another".',
      },
    ]);
    await startMock('--usage', 'out');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each([
      {
        name: 'usage-glance-out',
        route: '/agents',
        ready: 'Agents',
        check:
          'Out of usage (H-09, H-10): the Usage card says "Out until …" in grey, never amber, over a full grey bar; no chip, no "used", no count; a chevron at the right',
      },
    ]);
    // H-09 (CTO read): usage is neutral at every level, the phone too.
    await startMock('--usage', 'high');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each([
      {
        name: 'usage-glance-high',
        route: '/agents',
        ready: 'Agents',
        check:
          '86% used: the Usage card says "86% · 5h 85%" (or "86% · refills in …") in ink, never amber, its 5-hour figure secondary ink; the bar nearly full, in ink',
      },
      {
        name: 'usage-total-high',
        route: '/usage',
        ready: 'Usage',
        check:
          'The total "86% used across 2 accounts" in ink (never amber) over one bar nearly full, in ink; the account rows\' bars ink too',
      },
      {
        name: 'usage-account-high',
        route: '/usage-account?engine=claude&account=default',
        ready: 'Usage',
        act: scrollToText('Limits'),
        check:
          "The account page at 86% / 85%: each limit's big figure and pace bar in ink, never amber; the estimate line under it with its small triangle mark in secondary ink",
      },
      {
        name: 'usage-sheet-context-high',
        route: '/usage?id=site',
        ready: 'Usage',
        act: scrollToText('Conversation length'),
        check:
          "The sheet's foot: “Conversation length”, Acme Site’s conversation 90% full, its figure and its bar in ink, never amber (H-09: usage is neutral at every level)",
      },
    ]);
    for (const variant of ['two-claude', 'one-read', 'stale']) {
      await startMock('--usage', variant);
      await page.goto(`${WEB}/agents`);
      await sleep(4000);
      await each([
        {
          name: `usage-accounts-${variant}`,
          route: '/usage?id=site',
          ready: 'Usage',
          act: scrollToText('Accounts'),
          check:
            'Your accounts: a sheet with one headline, ONE bar of the total (an unread account left out of it and said so, never a segment per account) and the next refill; then each account as a card: a numbered keycap (the one in use filled), its name, plan and who, a state pill ("In use", "Out of usage until …", "Not signed in"), its 5-hour and Weekly bars with "Resets in …", and a pace line in secondary ink (never amber) when the Mac sent one; no account named "This Mac". In the stale variant the Mac\'s figures say "as of <a time 7 hours ago>" (headline and its card), the other account\'s do not',
        },
      ]);
    }
  }

  if (phase('folders')) {
    await startMock('--folders');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(FOLDERS);
  }

  if (phase('heavy')) {
    await startMock('--heavy');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(HEAVY);
    await stopMock();
    await each(HEAVY_OFFLINE);
  }

  if (phase('live-work')) {
    await startMock('--live-work');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(LIVE_WORK);
  }

  if (phase('turn-place')) {
    for (const [place, check] of [
      ['here', 'Working row: “Reading the Q3 revenue sheet” (this chat’s own turn)'],
      ['room', 'Working row: “Working in a room”; none of “Reading the Q3 revenue sheet”'],
      [
        'elsewhere',
        'Working row: “Working in another conversation”; none of “Reading the Q3 revenue sheet”',
      ],
    ]) {
      await startMock('--turn-place', place);
      await page.goto(`${WEB}/chat/site`);
      await sleep(4000);
      await each(TURN_PLACE(place, check));
    }
  }

  if (phase('importing')) {
    await startMock('--importing');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(IMPORTING);
  }

  if (phase('first-run')) {
    await startMock('--solo');
    // A Mac just set up has no history: drop the offline copy earlier phases
    // saved for this same Mac, or the Chief's chat opens on their lines and
    // its first-run ideas (shown only on an empty chat) never appear. Before
    // the app's code runs: the open app writes its copy again as it unloads.
    const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.keys(localStorage).filter((k) => /cache-.*\\.json$/.test(k)).forEach((k) => localStorage.removeItem(k))`,
    });
    await page.goto(`${WEB}/agents`);
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    await sleep(4000);
    await each(FIRST_RUN);
  }

  if (phase('message-sheet')) {
    // The long-press sheet (message-actions spec): your message, a reply with
    // code and links, a very long one; and neither a scroll nor a swipe opens it.
    const open = (what) => `/${what}/i.test(document.body.innerText)`;
    const sheetUp = () => page.eval(`/Select text/.test(document.body.innerText)`);
    // The sheet's own backdrop ("Close menu") closes it.
    // The web build's sheet doesn't take a synthetic tap outside it: the chat
    // is opened again instead, so every case starts with no sheet up.
    const close = async () => {
      await page.goto(`${WEB}/chat/design`);
      await sleep(5000);
      if (await sheetUp()) throw new Error('The sheet would not close');
    };
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--replies', '--sheet-messages');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(7000);
      await holdMessage(page, 'Is this the right sheet?');
      await screen(page, theme, {
        name: 'sheet-yours',
        check:
          'Your message held: Copy, Reply, Edit and resend, Fork from here, Rewind to here, Remember this, Select text; the time it was sent as the title',
      });
      await close();
      await holdMessage(page, 'Fixed it. The change');
      await screen(page, theme, {
        name: 'sheet-agent-code',
        check:
          'A reply with code and links held: Copy, Reply, Copy as Markdown, Remember this, Select text',
      });
      await close();
      await holdMessage(page, 'Here is everything');
      await screen(page, theme, {
        name: 'sheet-long',
        check: 'A very long message held: the same sheet, nothing cut off',
      });
      await close();
      // A finger that moves (a scroll) never opens it.
      const box = await page.eval(`(() => {
        const el = [...document.querySelectorAll('[tabindex="0"]')].filter((e) => (e.innerText ?? '').trim().startsWith('Fixed it. The change')).pop();
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x + 60, y: r.y + 20 };
      })()`);
      if (box) {
        const at = (type, y, buttons) =>
          page.send('Input.dispatchMouseEvent', {
            type,
            x: box.x,
            y,
            button: 'left',
            buttons,
            clickCount: 1,
          });
        await at('mousePressed', box.y, 1);
        for (let i = 1; i <= 8; i++) {
          await at('mouseMoved', box.y - i * 30, 1);
          await sleep(30);
        }
        await sleep(600);
        await at('mouseReleased', box.y - 240, 0);
        await sleep(800);
      }
      const afterScroll = await sheetUp();
      console.log(
        `[qa:web] long-press after a scroll-drag: ${afterScroll ? 'OPENED (bad)' : 'not opened'}`
      );
      await screen(page, theme, {
        name: 'sheet-not-on-scroll',
        check: 'A drag up the chat (a scroll) held past 300 ms: no sheet',
      });
      if (afterScroll) await close();
      // A swipe to reply sets a reply, never the sheet.
      await dragMessage(page, 'Is this the right sheet?', 70).catch(() => {});
      await sleep(600);
      const afterSwipe = await sheetUp();
      console.log(
        `[qa:web] long-press after a swipe: ${afterSwipe ? 'OPENED (bad)' : 'not opened'}`
      );
      await screen(page, theme, {
        name: 'sheet-not-on-swipe',
        check: 'A swipe right on your message: the reply line in the box, no sheet',
      });
      void open;
    }
  }

  if (phase('catchup-wide')) {
    // Catch up with the waiting keys, long titles and many rows: nothing wider than the screen, no clipped heading.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--heavy');
      await dropCaches(page);
      await page.goto(`${WEB}/catch-up`);
      await sleep(8000);
      const wide = await page.eval(`(() => {
        const vw = document.documentElement.clientWidth;
        let max = 0, who = '';
        for (const e of document.querySelectorAll('body *')) {
          const r = e.getBoundingClientRect();
          if (r.width > 0 && r.right > max) { max = r.right; who = (e.innerText || e.tagName).slice(0, 40); }
        }
        return { vw, max: Math.round(max), who, sw: document.documentElement.scrollWidth };
      })()`);
      console.log(
        `[qa:web] catch-up width: viewport ${wide.vw}, rightmost ${wide.max} (${wide.who}), scrollWidth ${wide.sw}`
      );
      await screen(page, theme, {
        name: 'catchup-wide',
        check:
          'Nothing past the right margin; the heading whole (no clipped glyph tops); keys on one line with +N; titles one line, ellipsised',
      });
    }
  }

  if (phase('catchup-entry')) {
    // Catch up's entry, option A (spec-catchup-entry): one card into the flow, quiet rows under it.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      // The web build draws the tab strip at the top, over the hero's title
      // (on iOS the tabs sit at the bottom): hidden for these shots.
      const hideTabs = () =>
        page.eval(`(() => {
          const all = [...document.querySelectorAll('body *')].filter((e) => {
            const t = e.innerText ?? '';
            return ['Catch up', 'Agents', 'Projects', 'Search'].every((w) => t.includes(w)) && e.getBoundingClientRect().top < 120 && e.getBoundingClientRect().height < 120;
          });
          const strip = all.pop();
          if (strip) strip.style.visibility = 'hidden';
          // The web's small header title sits over the card too (iOS shows the large title above it).
          for (const e of document.querySelectorAll('body *')) {
            const r = e.getBoundingClientRect();
            if (e.children.length === 0 && (e.innerText ?? '').trim() === 'Catch up' && r.top < 60) {
              e.style.visibility = 'hidden';
            }
          }
          return !!strip;
        })()`);
      const shot = async (s) => {
        await hideTabs();
        await sleep(300);
        await screen(page, theme, s);
      };
      const open = async (...flags) => {
        await startMock(...flags);
        await dropCaches(page);
        await page.goto(`${WEB}/catch-up`);
        await sleep(7000);
      };
      await open('--solo');
      await shot({
        name: 'catchup-entry-nothing',
        check: 'Nothing waiting: no card; “All caught up”, calm, and the way to Agents',
      });
      await open('--catchup-single');
      await shot({
        name: 'catchup-entry-one',
        check: 'One: “1 thing needs you”, what it is with the agent, its key, Review it; no list',
      });
      await open();
      await shot({
        name: 'catchup-entry-many',
        check:
          'Many: “N things need you”, “From N agents” (no minutes), the waiting keys, Start catching up; “Or pick one” rows with no buttons; no pill in the header',
      });
      // Part of a run: Start, back to the tab, three answered (on the desk here).
      await page.clickText('Start catching up');
      await sleep(3000);
      await page.eval('history.back()');
      await sleep(1500);
      await fetch(`${MOCK}/dev/answer?n=3`);
      await sleep(3500);
      await shot({
        name: 'catchup-entry-midrun',
        check:
          'Back part way: “N left”, “2 done · from N agents”, a thin progress bar, the remaining keys, Continue',
      });
      // Offline: the same card, its button off, the stale line; the rows dimmed.
      await open();
      await stopMock();
      await sleep(17000);
      await shot({
        name: 'catchup-entry-offline',
        check:
          'Offline: the card with Start catching up off, “From hh:mm · couldn’t reach your Mac”; rows dimmed',
      });
    }
  }

  if (phase('file-chip')) {
    // A big file an agent sent: the chip while it downloads, done, and cut off.
    const NAME = 'launch-walkthrough.mp4';
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--big-file');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(6000);
      await scrollToIncludes(NAME)(page).catch(() => {});
      await sleep(700);
      await screen(page, theme, {
        name: 'file-chip-rest',
        check: 'The video as a file chip: MP4 badge, its name, “20 MB”',
      });
      await page.clickText(NAME);
      await sleep(3500);
      await screen(page, theme, {
        name: 'file-chip-progress',
        check: 'Downloading: a spinner on the badge, “6.0 MB of 20 MB” counting up under the name',
      });
      await sleep(10000);
      await screen(page, theme, {
        name: 'file-chip-done',
        check: 'Done: the chip as at rest (the viewer opens on a phone; the web has none)',
      });
      await startMock('--big-file-cut');
      await dropCaches(page);
      // The first run's download is in the web stand-in's cache: forget it, or it just opens.
      await page.eval(
        `Object.keys(localStorage).filter((k) => k.includes('launch-walkthrough')).forEach((k) => localStorage.removeItem(k))`
      );
      await page.goto(`${WEB}/chat/design`);
      await sleep(6000);
      await scrollToIncludes(NAME)(page).catch(() => {});
      await sleep(700);
      await page.clickText(NAME);
      await sleep(4800);
      await screen(page, theme, {
        name: 'file-chip-failed',
        check:
          'Cut off part way: the chip back at rest and the chat’s note saying it couldn’t be fetched',
      });
    }
  }

  if (phase('reply-paths')) {
    // Paths in a reply (the four states): an image under it, a file as a link,
    // a missing one struck through, one outside the allowlist as plain words.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--reply-paths');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(8000);
      await scrollToIncludes('The notes are in')(page).catch(() => {});
      await sleep(1500);
      await screen(page, theme, {
        name: 'reply-paths',
        check:
          'One reply, four paths: hero-after.png as a link with its picture under the reply; HERO-NOTES.md a link; hero-draft.png struck through “(Not found on this Mac)”; /etc/hosts.txt plain words',
      });
    }
  }

  if (phase('done-check')) {
    // "Done means" under the reply (agents/done_status.rs): answered (Claimed,
    // the tag inline at the end of the words) and still running (no tag).
    for (const theme of THEMES) {
      for (const state of ['claimed', 'running']) {
        await setTheme(page, theme);
        await startMock('--done-check', state);
        await dropCaches(page);
        await page.goto(`${WEB}/chat/design`);
        await sleep(8000);
        await scrollToIncludes('Done means')(page).catch(() => {});
        await sleep(1500);
        await screen(page, theme, {
          name: `done-check-${state}`,
          check:
            state === 'claimed'
              ? 'Under “Here they are again…”, one quiet line “Done means: The three Catch up pictures from Tuesday, sent here in chat” wrapping, the outlined “Claimed” tag inline after the last word, never alone on a line; nothing under “On it” or “Anytime.”'
              : 'Under “On it…”, the same quiet line with no tag',
        });
      }
    }
  }

  if (phase('catchup-dir2')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      // Several: the first decision, the queue under it ("Up next · N") ending on the summary row.
      await startMock('--catchup-several');
      await dropCaches(page);
      await page.goto(`${WEB}/one-at-a-time`);
      await sleep(5000);
      await screen(page, theme, {
        name: 'catchup2-several',
        check:
          'Header: back, “Catch up”, “1 of N”; the card (key, name, age, amber eyebrow, the ask), actions stacked (strong, outline, ghosts); “Up next · N” rows under it',
      });
      // Allow / Deny: Later through the default queue (bounded) to the first approval.
      await startMock('--catchup-several');
      await dropCaches(page);
      await page.goto(`${WEB}/one-at-a-time`);
      await page.waitFor(`/up next/i.test(document.body.innerText)`, 45000, 'the queue');
      for (let i = 0; i < 12; i++) {
        if (await page.eval(`document.body.innerText.includes('Deny')`)) break;
        await page.clickText('Later').catch(() => {});
        await sleep(700);
      }
      await sleep(600);
      await screen(page, theme, {
        name: 'catchup2-allow',
        check:
          'An approval in front: Allow (strong, 48 tall, 15pt) and Deny (1pt outline), the ghosts under them, Up next below',
      });
      // One decision and what happened after it: “1 left”, “Then · While you were away”.
      await startMock('--catchup-one', '--catchup-several');
      await dropCaches(page);
      await page.goto(`${WEB}/one-at-a-time`);
      // The second decision's chat loads after the first (Ops' push arrives a few seconds in):
      // wait for the queue to settle, then answer it if it came, so the state is always “one left”.
      await sleep(12000);
      if (await page.eval(`document.body.innerText.includes('1 of 2')`)) {
        await screen(page, theme, {
          name: 'catchup2-two',
          check:
            'Two decisions: “1 of 2”, the card (flat, one container, the ask as its title), Up next · 1 with the kind under its title',
        });
        await page.clickText('Later');
        await page.waitFor(`document.body.innerText.includes('Deny')`, 15000, 'the push');
        await sleep(2500); // a card arms a moment after it arrives
        await page.clickText('Deny');
        await sleep(4000);
      }
      await page
        .waitFor(`/\\bthen\\b/i.test(document.body.innerText)`, 30000, 'one decision left')
        .catch(async (e) => {
          console.log('[debug]', JSON.stringify((await page.text()).slice(0, 400)));
          throw e;
        });
      await sleep(800);
      await screen(page, theme, {
        name: 'catchup2-one',
        check:
          'One decision: “1 left”, the card, then “Then” and the “While you were away” row (“N things, no decisions”)',
      });
      // Later on the only decision: on to the summary.
      await page.clickText('Later');
      await page.waitFor(`document.body.innerText.includes('Got it')`, 15000, 'the summary');
      await sleep(600);
      await screen(page, theme, {
        name: 'catchup2-summary',
        check:
          'Summary: header “Summary”; the card “While you were away” with a clock tile, its rows with the time at the right; Got it in a fixed bar',
      });
      await page.clickText('Got it');
      await sleep(1200);
      await screen(page, theme, {
        name: 'catchup2-clear',
        check:
          'All clear: a ring with a check, “All clear”, “Nothing needs you.”, one outline “What’s in flight”',
      });
    }
  }

  if (phase('chat-spec')) {
    // The user's bubble takes the agent's key colour (ink picked for contrast);
    // the agent's bubble is a 4% / 6% tint at 15/20.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const colorway of ['blue', 'mustard', 'sage', 'pink', 'graphite', 'forest']) {
        await startMock(`--design-colorway=${colorway}`);
        await page.goto(`${WEB}/chat/design`);
        await sleep(5000);
        await scrollToIncludes('Fix the release path')(page);
        await sleep(600);
        await screen(page, theme, {
          name: `chat-spec-${colorway}`,
          check: `Chat in ${colorway}: your bubble in the key colour with readable ink, the reply a quiet tint at 15/20`,
        });
        // Words in the box: Send turns into the key colour (muted while it's empty, above).
        await page.type('Hello there', 'textarea');
        await sleep(500);
        await screen(page, theme, {
          name: `chat-spec-${colorway}-send`,
          check: `Composer in ${colorway} with text: the + at the left, the words, the dictation mic, one round Send arrow in the key colour with readable ink`,
        });
      }
    }
  }

  if (phase('reply')) {
    // Reply to a message: the pills on sent replies, the swipe (mid-pull, armed), the line in the box.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--replies');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(6000);
      await page.eval(FIND_SCROLLER);
      await page.eval(
        'window.__qaScroller && (window.__qaScroller.scrollTop = window.__qaScroller.scrollHeight)'
      );
      await sleep(800);
      await screen(page, theme, {
        name: 'reply-sent',
        check:
          'Sent replies: a one-line outlined pill above each bubble, outside it (quoting the agent’s words, yours, a picture as “Attachment · icons@2x.png”); the last says “Message not available”',
      });
      // Tap the pill: the original is found and lit once.
      await page.clickText('Here’s the sheet before I copy it over.');
      await sleep(1200);
      await screen(page, theme, {
        name: 'reply-jump',
        check: 'After tapping a pill: the chat scrolled to the original and it glows once',
      });
      // Long-press: Reply is the first item of the sheet.
      await holdMessage(page, 'Is this the right sheet?').catch(() => {});
      await screen(page, theme, {
        name: 'reply-menu',
        check:
          'Long-press on a message: the sheet starts with Reply, then Copy, Quote, Select text',
      });
      // Reply from the sheet: the line is set in the box, then cancelled with its ×.
      await page.clickText('Reply');
      await sleep(900);
      await screen(page, theme, {
        name: 'reply-set',
        check:
          'Reply set from the menu: one outlined 32-tall line at the top of the box with the first words of the original and a ×; the box grew by that line',
      });
      await page.clickWhere(
        `() => document.querySelector('[aria-label="Cancel reply"]')`,
        'the reply’s ×'
      );
      await sleep(600);
      await screen(page, theme, {
        name: 'reply-cancelled',
        check: 'Reply cancelled with the ×: the line is gone and the box is a single line again',
      });
      // Mid-pull: under 48 the circle is outlined, the bubble follows the finger.
      await dragMessage(page, 'Is this the right sheet?', 40, { release: false });
      await screen(page, theme, {
        name: 'reply-swipe',
        check:
          'Mid swipe at 40: the bubble pulled right, the arrow circle outlined (not yet filled)',
      });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: 10,
        y: 10,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(600);
      await dragMessage(page, 'Is this the right sheet?', 110, { release: false });
      await screen(page, theme, {
        name: 'reply-armed',
        check: 'Past the threshold: the circle filled in the inverse colour with its arrow',
      });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: 200,
        y: 10,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await sleep(900);
      await screen(page, theme, {
        name: 'reply-set-swipe',
        check: 'Reply set by the swipe: the same line at the top of the box',
      });
      await page.type('The second one, please.', 'textarea');
      await sleep(400);
      await screen(page, theme, {
        name: 'reply-typed',
        check:
          'Reply set and a message typed: the line on top, the words under it, Send in the agent’s colour',
      });
      await page.clickLabel('Send');
      await sleep(2500);
      await screen(page, theme, {
        name: 'reply-sent-new',
        check:
          'The reply just sent: its pill sits above your new bubble, the box is back to one line',
      });
    }
  }

  if (phase('voice-queue')) {
    // Issue 77, as the desk: sent while it tidies, the message waits in the chat
    // ("Tidying…"), what's typed after waits its turn (dimmed), and the mic is free.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--slow-tidy');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/fin`);
      await page.waitFor(`document.body.innerText.includes('Finance')`, 20_000, 'Finance');
      await sleep(2000);
      await page.clickLabel('Dictate');
      await sleep(5500);
      await page.clickLabel('Send');
      await page.waitFor(`document.body.innerText.includes('Tidying…')`, 8000, 'held line');
      await sleep(600);
      await page.type('Also copy Dana.');
      await sleep(300);
      await page.clickLabel('Send');
      await sleep(600);
      await page.clickLabel('Dictate');
      await sleep(2500);
      await screen(page, theme, {
        name: 'voice-queue-waiting',
        check:
          'The dictated message in the chat, dimmed, “Tidying…” under it; “Also copy Dana.” after it, dimmed, no label; the composer listening again (the mic is free)',
      });
      await page.clickLabel('Cancel dictation').catch(() => {});
      // The better words land (20 s in the mock): both go, in the order they were sent.
      await page.waitFor(
        `!document.body.innerText.includes('Tidying…')`,
        40_000,
        'tidied and sent'
      );
      await sleep(2500);
      await screen(page, theme, {
        name: 'voice-queue-sent',
        check:
          'Both sent, in order: the written-out message (“Can you draft the launch email for Thursday…”), then “Also copy Dana.”; neither dimmed',
      });
    }
  }

  if (phase('video')) {
    // Videos (#101, Designer's spec-video-attachments.md): each state through + → Photo Library.
    const MB = 1024 * 1024;
    const clip = (over = {}) => ({
      uri: 'file:///qa/launch-demo.mov',
      type: 'video',
      fileName: 'launch-demo.mov',
      mimeType: 'video/quicktime',
      fileSize: 38 * MB,
      width: 1920,
      height: 1080,
      duration: 42_000,
      ...over,
    });
    const quick = { size: 38 * MB, ms: 400 };
    const has = (t) => `document.body.innerText.includes(${JSON.stringify(t)})`;
    const open = async () => {
      await page.goto(`${WEB}/chat/design`);
      await page.waitFor(has('Designer'), 20_000, 'Designer');
      await sleep(1500);
    };
    const pick = async (asset, { video = { frameMs: 40 }, upload = quick } = {}) => {
      await page.eval(
        `globalThis.__qaVideo = ${JSON.stringify(video)}; globalThis.__qaUpload = ${JSON.stringify(upload)}; globalThis.__qaPick = [${JSON.stringify(asset)}]; true`
      );
      await page.clickLabel('Attach files');
      await sleep(600);
      await page.clickText('Photo Library');
    };
    const takeOff = async (name) => {
      await page.clickLabel(`Remove ${name}`).catch(() => {});
      await sleep(500);
    };
    const cases = [
      {
        name: 'video-1-picked',
        asset: clip(),
        wait: has('0:42 · 38 MB'),
        check:
          'The card: a 64 pt tile with the poster and ×, “launch-demo.mov” and “0:42 · 38 MB” beside it; + Message, mic, Send under it',
        done: () => takeOff('launch-demo.mov'),
      },
      {
        name: 'video-2-frames',
        asset: clip(),
        qa: { video: { frameMs: 1200 } },
        wait: has('Taking frames · 4 of 12'),
        check:
          'Taking frames: the poster under a veil with a 4 pt track, “Taking frames · 4 of 12”; Send dimmed',
        done: () => takeOff('launch-demo.mov'),
      },
      {
        name: 'video-3-uploading',
        asset: clip(),
        qa: { upload: { size: 38 * MB, ms: 3000, stopAt: 'hold' } },
        wait: has('Uploading · 23 of 38 MB'),
        check:
          'Uploading: the poster under a veil with its track, “Uploading · 23 of 38 MB”, a bar under it; Cancel where + was; Send dimmed',
        // Cancel takes it off: the row goes and + is back.
        done: async () => {
          await page.clickText('Cancel');
          await page.waitFor(
            `!document.querySelector('[data-testid="video-row"]')`,
            5000,
            'cancelled'
          );
        },
      },
      {
        name: 'video-4-sent',
        asset: clip(),
        wait: has('0:42 · 38 MB'),
        then: async () => {
          await page.type('Cut this to 30 seconds.');
          await sleep(300);
          await page.clickLabel('Send');
          await page.waitFor(
            `!!document.querySelector('[data-testid="video-bubble"]')`,
            10_000,
            'bubble'
          );
          await sleep(1500);
        },
        check:
          'Sent: your bubble holds the 284 pt poster with a round play and “0:42” at its bottom left, “Cut this to 30 seconds.” under it; no frames shown',
      },
      {
        name: 'video-5-too-big',
        asset: clip({
          fileName: 'huge-recording.mov',
          fileSize: 2150 * MB,
          uri: 'file:///qa/huge-recording.mov',
        }),
        wait: has('Too big. Videos can be up to 200 MB and 10 minutes.'),
        check:
          'Too big: a file tile “MOV / 2.1 GB” with ×, the name, and the red “Too big. Videos can be up to 200 MB and 10 minutes.”; no Try again',
        done: () => takeOff('huge-recording.mov'),
      },
      {
        name: 'video-6-cant-read',
        asset: clip({
          fileName: 'clip-export.mov',
          fileSize: 6 * MB,
          uri: 'file:///qa/cant-read.mov',
        }),
        wait: has("Can't read this video. Export it again as an mp4."),
        check:
          'Can’t read: a file tile “MOV / 6.0 MB” with ×, the name, the red “Can’t read this video. Export it again as an mp4.”; no Try again',
        done: () => takeOff('clip-export.mov'),
      },
      {
        name: 'video-7-cut-off',
        asset: clip(),
        qa: { upload: { size: 38 * MB, ms: 1500, stopAt: 0.59 } },
        wait: has('Upload cut off at'),
        check:
          'Cut off: the poster with a retry mark, the red “Upload cut off at 21 of 38 MB.”, Try again under it',
        done: () => takeOff('launch-demo.mov'),
      },
      {
        name: 'video-8-mac-full',
        asset: clip({ fileName: 'mac-full.mov', uri: 'file:///qa/mac-full.mov' }),
        wait: has('Not enough room on this Mac. Free up space, then try again.'),
        check:
          'Mac full: the poster with a retry mark, the red “Not enough room on this Mac. Free up space, then try again.”, Try again',
        done: () => takeOff('mac-full.mov'),
      },
    ];
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await dropCaches(page);
      for (const c of cases) {
        await open();
        await pick(c.asset, c.qa);
        const reached = await page.waitFor(c.wait, 20_000, c.name).then(
          () => true,
          async () => {
            // Shot as it is, with what the page says, and on to the next state.
            const said = await page.eval(`document.body.innerText.slice(-600)`);
            console.log(`[qa:web] ${c.name} not reached; the page says: ${JSON.stringify(said)}`);
            return false;
          }
        );
        if (!reached) {
          await screen(page, theme, { name: `${c.name}-NOT-REACHED`, check: c.check });
          await c.done?.().catch(() => {});
          continue;
        }
        if (c.then) await c.then();
        else await sleep(400);
        await screen(page, theme, { name: c.name, check: c.check });
        if (c.done) await c.done();
      }
    }
  }

  if (phase('tasks')) {
    // The task line under the name, the ⋯ menu's Tasks row, and the list: full, then empty.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--tasks');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(7000);
      await screen(page, theme, {
        name: 'chat-header2-task-line',
        check:
          'The header: key, name, and under it the task line (a dot, what it is doing, “· 4 to do · 1 waits” with the waits amber, a chevron); no pill',
      });
      await page.clickLabel('More');
      await sleep(900);
      await screen(page, theme, {
        name: 'agent-menu-sheet',
        check:
          'The ⋯ menu: Tasks is the first row with “1 waits · 4 to do” under it, then Usage, Conversations, About',
      });
      await page.clickText('Tasks');
      await sleep(1500);
      await screen(page, theme, {
        name: 'tasks-sheet',
        check:
          'The task list sheet: Doing, Next, Waits on you (amber, “since … · on Dana’s reply”), Done today (struck, muted), marks per state, “4 to do” under the title',
      });
      await startMock('--tasks-empty');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(7000);
      await screen(page, theme, {
        name: 'chat-header2',
        check:
          'Nothing open and not working: the muted line under the name is the agent’s role again',
      });
      await page.goto(`${WEB}/tasks?id=design`);
      await sleep(5000);
      await screen(page, theme, {
        name: 'tasks-empty',
        check:
          'The empty list: “Nothing on the list” and “Nothing on the list. Ask for something and it lands here.”',
      });
    }
  }

  if (phase('deadline')) {
    // A goal with the user's time (`deadline_ask`, mock `--deadline=<story>`), one
    // story per sitting so each chat ends where its story ends: the Chief's
    // "can't make it" card waiting, each answer, set aside for a new time and for
    // a closed goal; then Designer's list with a line in Checking.
    const SOURCE = 'source “Maverick Layout Dev · Maverick: match the prototype”';
    const ABOVE =
      'above it only the ask and the 2 of 27 and 5 of 27 checks, nothing after the card';
    // A set-aside card folds to “Set aside”, as every closed card does; open, it says why.
    const openSetAside = () =>
      page.clickWhere(
        `() => [...document.querySelectorAll('[data-testid="receipt"]')].find((e) => e.textContent.includes('Set aside'))`,
        'set-aside receipt'
      );
    const stories = [
      {
        story: 'waiting',
        name: 'deadline-card-waiting',
        check: `Newest, last in the chat: “Can’t make 5:00 PM”, ${SOURCE}, “5 of 27. Even with 3 agents this lands 9:40 PM: usage runs out at 4:40 PM with 6 left, refill 8:40 PM.”, then four outlined rows alike: Use more usage (~30% of this week’s limit), Cut to the 12 main screens, Move to today 9:40 PM, Hold off; ${ABOVE}`,
      },
      {
        story: '0',
        name: 'deadline-answered-use-more',
        check: `Last: a folded card “You chose: Use more usage (~30% of this week’s limit)”, ${SOURCE}; ${ABOVE}`,
      },
      {
        story: '1',
        name: 'deadline-answered-cut',
        check: `Last: a folded card “You chose: Cut to the 12 main screens”; ${ABOVE}`,
      },
      {
        story: '2',
        name: 'deadline-answered-move',
        check: `Last: a folded card “You chose: Move to today 9:40 PM”; ${ABOVE}`,
      },
      {
        story: '3',
        name: 'deadline-answered-hold',
        check: `Last: a folded card “You chose: Hold off”; ${ABOVE}`,
      },
      {
        story: 'new-time',
        name: 'deadline-set-aside-new-time',
        open: true,
        check: `Opened: “Set aside” with ${SOURCE} and the 5 of 27 line, then “You gave a new time.”; under it “Make it 7:30 PM.” and “Time moved … was 5:00 PM, now 7:30 PM. Why: you gave a new time.”, the last line`,
      },
      {
        story: 'closed',
        name: 'deadline-set-aside-closed',
        open: true,
        check: `Opened: “Set aside” with ${SOURCE} and the 5 of 27 line, then “That goal is closed.”; under it the Chief’s “27 of 27 … Closed.” and the quiet “… was done before 5:00 PM.”, the last line`,
      },
      {
        story: 'closed',
        name: 'deadline-checked-done',
        check:
          'Last: the Chief: “27 of 27. Checked each against the prototype … it holds. Closed.”, then the quiet ““Maverick: match the prototype” was done before 5:00 PM.”; the card above it folded “Set aside”, no card waiting',
      },
    ];
    for (const theme of THEMES) {
      await setTheme(page, theme);
      let running = null;
      for (const { story, name, check, open } of stories) {
        if (running !== story) {
          // Each story starts from no copy of the chat: off the app first (it
          // writes its copy on the way out and on a 4 s timer), then the copy
          // dropped before the app's own scripts run on the next load, so no
          // earlier story's lines come back.
          await page.goto('about:blank');
          await startMock(`--deadline=${story}`, '--tasks');
          const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `Object.keys(localStorage).filter((k) => /cache-.*\\.json$/.test(k)).forEach((k) => localStorage.removeItem(k))`,
          });
          await page.goto(`${WEB}/chat/chief`);
          await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
          await sleep(7000);
          running = story;
        }
        await scrollChatToEnd(page);
        await sleep(600);
        if (open) {
          await openSetAside();
          await sleep(800);
        }
        await screen(page, theme, { name, check });
        if (open) {
          await openSetAside();
          await sleep(400);
        }
      }
      await page.goto(`${WEB}/tasks?id=design`);
      await sleep(5000);
      await screen(page, theme, {
        name: 'deadline-task-checking',
        check:
          'Designer’s list: under Doing, “Maverick: match the prototype” with “Checking · the Chief checks it against what was asked” under it (no “you asked”); the rest as in tasks-sheet',
      });
    }
  }

  if (phase('agent-traffic')) {
    // Agent traffic in a non-Chief agent's chat (Acme Site, 1.1.3, Designer's
    // spec-agent-traffic.md): a reply to Ops folds as "Replied to Ops" under Ops's message and
    // opens in place; a "[nothing new]" turn isn't shown; a batch keeps your bubble; a card stays whole.
    // No catch: a pill that can't be clicked fails the run instead of shooting a closed row.
    const pill = (n) =>
      page.clickWhere(
        `() => [...document.querySelectorAll('[data-testid="replied-pill"]')][${n}]`,
        `reply pill ${n}`
      );
    // Case-blind: a caption style may uppercase its words, and innerText returns them uppercased.
    const shows = (t) =>
      `document.body.innerText.toLowerCase().includes(${JSON.stringify(t.toLowerCase())})`;
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--agent-traffic');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/site`);
      await page.waitFor(shows('Draft intros for the 12 leads'), 20_000, 'Acme Site chat');
      await sleep(7000);
      await scrollChatToEnd(page);
      await screen(page, theme, {
        name: 'agent-traffic-newest',
        check:
          'Newest: Ops’s message, “Replied to Ops ›” as a small centred pill (no words), then “Send 10 intros?” card in full with Deny/Allow; above, the batch: Ops, “Replied to Ops ›”, then Acme Site’s bubble “I’ve told Ops…”',
      });
      // The DOM is newest first: pill 0 is the card's reply, pill 1 the batch's.
      await pill(0);
      await pill(1);
      // Both replies must be open before the shot: the short one, the long one clamped with Show more.
      await page.waitFor(shows('Go ahead once Julian allows it.'), 5000, 'card reply open');
      await page.waitFor(shows('Yes, 9:00 tomorrow.'), 5000, 'batch reply open');
      await page.waitFor(shows('Show more'), 5000, 'Show more on the long reply');
      await sleep(600);
      await screen(page, theme, {
        name: 'agent-traffic-open',
        check:
          'Both pills opened (chevron down): the reply words as a quiet line behind a 2 pt rule; the long one two lines then “Show more”; the card unchanged',
      });
      // Reload for the earlier state: the pills are folded again, as a user first sees them.
      await dropCaches(page);
      await page.goto(`${WEB}/chat/site`);
      await page.waitFor(shows('Draft intros for the 12 leads'), 20_000, 'Acme Site chat again');
      await sleep(4000);
      await scrollBackTo(page, 'Draft intros for the 12 leads');
      await page.eval(`(() => {
        const el = [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && e.textContent.includes('Draft intros for the 12 leads')).pop();
        el?.scrollIntoView({ block: 'start' });
      })()`);
      await sleep(800);
      await screen(page, theme, {
        name: 'agent-traffic-earlier',
        check:
          'Earlier: your “Draft intros…” bubble, Ops’s message, “Replied to Ops ›”; no “[nothing new]” bubble and no routine line for it anywhere; the next time line goes straight to “Where are the intros?”',
      });
    }
  }

  if (phase('md-tables')) {
    // Julian's blank grey bubble (19 Nov): two long replies with bold, bullets and a 4-column table.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--md-tables');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(6000);
      await page.eval(FIND_SCROLLER);
      await page.eval(
        'window.__qaScroller && (window.__qaScroller.scrollTop = window.__qaScroller.scrollHeight)'
      );
      await sleep(800);
      await screen(page, theme, {
        name: 'md-tables-newest',
        check: 'The newest reply (bold, a table, bullets) draws its text, not an empty grey bubble',
      });
      await scrollToIncludes('Of 234 spec states')(page);
      await sleep(600);
      await screen(page, theme, {
        name: 'md-tables-first',
        check:
          'The earlier reply with the 4-column table: stacked rows, readable text, bubble as tall as its words',
      });
    }
  }

  if (phase('desk-auto-away')) {
    // At my desk / Away: Auto picked and the Mac locked or idle (mock `--desk-away`).
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--desk-away');
      await dropCaches(page);
      await page.goto(`${WEB}/agents`);
      await sleep(5000);
      await page.eval(HIDE_TAB_PILL);
      await tapStatusRow(page);
      await sleep(800);
      await screen(page, theme, {
        name: 'desk-status-auto-away-menu',
        check:
          'The row reads “Auto · Away”. The sheet “Your status”: under the title “Auto: Away when locked or idle 10 min · now Away.”; At my desk, Away, Auto ✓, Rules…',
      });
    }
    await startMock();
  }

  if (phase('quiet-header')) {
    // The quiet chat header (spec-header-dropdown): key, name, ⌄ and one hint dot; the name opens the sheet.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--header-states', '--tasks');
      await dropCaches(page);
      const states = [
        ['qa', 'header-idle', 'QA 2: key, name, ⌄, no dot; ⋯ at the right; no role or task line'],
        ['ops', 'header-working', 'Ops: a blue 6px dot after the ⌄'],
        ['design', 'header-waits', 'Designer: an amber dot (2 requests, 2 tasks wait on you)'],
        ['fin', 'header-failed', 'Finance: a red dot (the last turn didn’t finish)'],
        ['site', 'header-long-name', 'A long name: one line, cut with an ellipsis before the ⋯'],
      ];
      for (const [id, name, check] of states) {
        await page.goto(`${WEB}/chat/${id}`);
        await sleep(4500);
        await screen(page, theme, { name, check });
      }
      // The name opens the sheet (Designer: every group).
      await page.goto(`${WEB}/chat/design`);
      await sleep(4500);
      await page.clickLabel('Designer, Waits on you');
      await sleep(2500);
      await screen(page, theme, {
        name: 'header-sheet-waits',
        check:
          'The sheet: identity (key, name, role, Runs on), Now “Waiting for your OK” in amber, Tasks with “5 to do · 2 wait on you”, top lines and All tasks, Needs your OK with Review, Conversations (current ticked), New conversation, Edit agent · Instructions and memory',
      });
      for (const [id, name, check] of [
        ['ops', 'header-sheet-working', 'Now: a blue dot, “Rotating the staging certificates”, 3m'],
        ['fin', 'header-sheet-failed', 'Now: a red dot, “Didn’t finish: …” in red'],
        ['qa', 'header-sheet-idle', 'Now: Idle; no Tasks or Needs your OK groups'],
      ]) {
        await page.goto(`${WEB}/agent-now?id=${id}`);
        await sleep(4000);
        await screen(page, theme, { name, check });
      }
    }
  }

  if (phase('tasks-menu')) {
    // The task sheet's ⋯ (Reorder / Drop / Add): closed, open, and each action.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--tasks');
      await dropCaches(page);
      await page.goto(`${WEB}/tasks?id=design`);
      await sleep(6000);
      await screen(page, theme, {
        name: 'tasks-menu-closed',
        check: 'The sheet: Tasks, “4 to do” and a ⋯ at the right where the × was',
      });
      const open = async () => {
        await page.clickLabel('Tasks menu');
        await sleep(700);
      };
      await open();
      await screen(page, theme, {
        name: 'tasks-menu-open',
        check: 'The ⋯ open: Add a task, Reorder, Drop a task (destructive)',
      });
      await page.clickText('Add a task');
      await sleep(700);
      await page.type('Book the venue for March', 'input');
      await sleep(400);
      await screen(page, theme, {
        name: 'tasks-add',
        check: 'Add: one field under the title with Add and Cancel; Add on once there are words',
      });
      await page.clickLabel('Add');
      await sleep(1500);
      await screen(page, theme, {
        name: 'tasks-added',
        check: 'The new line in Next, in the words typed, “you asked …”',
      });
      await open();
      await page.clickText('Reorder');
      await sleep(700);
      await screen(page, theme, {
        name: 'tasks-reorder',
        check:
          'Reorder: a bar “Move a line up or down” with Done; ↑ ↓ on each Next line (the first has no ↑, the last no ↓)',
      });
      await page.clickLabel('Move Update the pricing page copy up');
      await sleep(1500);
      await screen(page, theme, {
        name: 'tasks-reordered',
        check: 'The line moved up one place in Next',
      });
      await page.clickText('Done');
      await sleep(500);
      await open();
      await page.clickText('Drop a task');
      await sleep(700);
      await screen(page, theme, {
        name: 'tasks-drop',
        check: 'Drop: a bar “Tap the line to drop” with Done; a red minus on each open line',
      });
      await page.clickText('Chase the Globex invoice');
      await sleep(700);
      await screen(page, theme, {
        name: 'tasks-drop-confirm',
        check: 'Drop “Chase the Globex invoice”? with Drop it (destructive) and Cancel',
      });
      await page.clickText('Drop it');
      await sleep(1500);
      await screen(page, theme, {
        name: 'tasks-dropped',
        check: 'The line is gone from the list; “3 to do”',
      });
    }
  }

  if (phase('states-1.1')) {
    // The remaining phone states of the 1.1 gate that the mock can show (ids as Fidelity QA suggested).
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--probe');
      await dropCaches(page);
      // A turn running with nothing typed: Stop where Send would be.
      await page.goto(`${WEB}/chat/worker`);
      await sleep(6000);
      await screen(page, theme, {
        name: 'composer-working-empty',
        check:
          'A running turn, empty box: the + , the placeholder, the mic and Stop; the working row names what it is doing',
      });
      // Scrolled up in a long chat: the round ↓ button; timestamps and team lines centred.
      await page.goto(`${WEB}/chat/design`);
      await sleep(6000);
      await page.eval(FIND_SCROLLER);
      await page.eval(
        'window.__qaScroller && (window.__qaScroller.scrollTop = window.__qaScroller.scrollTop - window.__qaScroller.clientHeight * 1.5)'
      );
      await sleep(900);
      await screen(page, theme, {
        name: 'chat-scrolled-up',
        check: 'Scrolled up: a round ↓ button at the lower right to get back to the newest',
      });
      await page.eval(
        'window.__qaScroller && (window.__qaScroller.scrollTop = window.__qaScroller.scrollTop - window.__qaScroller.clientHeight * 4)'
      );
      await sleep(900);
      await screen(page, theme, {
        name: 'chat-timestamps',
        check: 'Day and time lines and the team lines centred between the bubbles',
      });
      // The agents list: a long-press on a row.
      await page.goto(`${WEB}/agents`);
      await sleep(5000);
      await holdMessage(page, 'Designer').catch(() => {});
      await screen(page, theme, {
        name: 'agents-longpress',
        check: 'Long-press on a row: its menu (Pin, Mute, Move to folder, Hide)',
      });
      await page.clickText('Cancel').catch(() => {});
      await sleep(500);
    }
  }

  if (phase('states-b')) {
    // The 1.1 gate's last phone states the mock can show (Fidelity QA's c2 MISSING list).
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--states-b');
      await dropCaches(page);
      // A sign-in that failed: the reason in red, Try again on the way it used.
      await page.goto(`${WEB}/chat/qa`);
      await sleep(5000);
      await scrollToIncludes('closed before it finished')(page).catch(() => {});
      await sleep(700);
      await screen(page, theme, {
        name: 'login-failed',
        check:
          'QA 2’s Gmail card: “The sign-in window was closed before it finished.” in red, Try again on that way',
      });
      // A Slack post draft, and an email already sent (its answered line).
      await page.goto(`${WEB}/chat/design`);
      await sleep(5000);
      await scrollToIncludes('#design-team')(page).catch(() => {});
      await sleep(700);
      await screen(page, theme, {
        name: 'card-post-draft',
        check: 'A post draft: where it goes (#design-team), the exact words, Discard · Edit · Post',
      });
      await scrollToIncludes('Email Dana')(page).catch(() => {});
      await sleep(700);
      await screen(page, theme, {
        name: 'card-draft-sent',
        check: 'An email that went: one answered line, “Allowed · Email Dana the new icon set”',
      });
      // Agents list: Ops muted, then a row swiped left.
      await page.goto(`${WEB}/agents`);
      await sleep(5000);
      await screen(page, theme, {
        name: 'agents-row-muted',
        check: 'Ops’s row muted: a bell-slash by its name, its line quieter',
      });
      await dragMessage(page, 'QA 2', -170, { release: false }).catch(() => {});
      await screen(page, theme, {
        name: 'agents-swipe',
        check: 'A row swiped left: its actions (Mute, Hide) showing at the right edge',
      });
      await dragMessage(page, 'Finance', 0).catch(() => {});
      // Catch up: a card sent Later is tagged in Up next; the long ask.
      await startMock('--states-b', '--catchup-several');
      await dropCaches(page);
      await page.goto(`${WEB}/one-at-a-time`);
      await page.waitFor(`/up next/i.test(document.body.innerText)`, 45000, 'the queue');
      await sleep(3000);
      // Later is the card's swipe left (a click on its text button doesn't reach it in the web build).
      await dragMessage(page, 'All 48 checks passed', -260).catch(() => {});
      await sleep(1200);
      await screen(page, theme, {
        name: 'catchup2-later',
        check: 'The card sent Later sits at the end of Up next with a “Later” tag',
      });
      // The long ask, opened from its Up next row.
      await scrollToIncludes('quarterly planning')(page).catch(() => {});
      await page
        .clickWhere(
          `() => [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && (e.innerText ?? '').includes('quarterly planning')).pop()`,
          'the long ask’s row'
        )
        .catch(() => {});
      await sleep(1500);
      await page.eval('window.scrollTo(0, 0)');
      await screen(page, theme, {
        name: 'catchup2-long',
        check: 'A long ask: the title over three lines, the body cut at six with Details',
      });
      // The task sheet while the list loads, and once a read failed (the stale line).
      await startMock('--tasks-slow');
      await dropCaches(page);
      await page.goto(`${WEB}/tasks?id=design`);
      await sleep(4000);
      await screen(page, theme, {
        name: 'tasks-sheet-loading',
        check:
          'The sheet before the list arrives: the title and its loading state, no empty-list words',
      });
      await startMock('--tasks', '--tasks-flaky');
      await dropCaches(page);
      await page.goto(`${WEB}/tasks?id=design`);
      await sleep(5000);
      await page.clickLabel('Tasks menu').catch(() => {});
      await sleep(700);
      await page.clickText('Add a task').catch(() => {});
      await sleep(600);
      await page.type('Book the venue for March', 'input').catch(() => {});
      await page.clickLabel('Add').catch(() => {});
      await sleep(2500);
      await screen(page, theme, {
        name: 'tasks-sheet-failed',
        check:
          'A read that failed after one that worked: the list stays, with “From your Mac at <time>” in amber',
      });
    }
  }

  if (phase('cards-gallery')) {
    // The card states of spec-cards.md that the Mac's own fixtures carry (`/chat/fixtures`), one shot each.
    const CARDS = [
      [
        'card-approval-ask',
        'Run a command',
        'Approval ask: the title, the command, Allow and Deny stacked 48 tall, no chips',
      ],
      ['card-folded-expired', 'Send an email', 'Answered: Expired, a muted line with its glyph'],
      ['card-secret', 'Bank login', 'A key (secret) pending: masked field, Save, Not now'],
      [
        'card-prompt',
        'Do you want to make this edit to Header.tsx?',
        'Needs your input: the question with its choices',
      ],
      ['card-plan', 'Do these under your name?', 'Plan card: the listed actions with one Allow'],
      ['card-error', 'Something broke.', 'Error card: what failed, in words'],
      [
        'card-signed-out',
        'Claude Code is signed out.',
        'A signed-out engine as a line with its action',
      ],
      ['card-result', 'October invoice summary', 'Result card: title, summary, Ask for changes'],
    ];
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await dropCaches(page);
      await page.goto(`${WEB}/chat/fixtures`);
      await sleep(7000);
      for (const [name, text, check] of CARDS) {
        await scrollToIncludes(text)(page).catch(() => {});
        await sleep(700);
        await screen(page, theme, { name, check });
      }
      // A high-risk card whose Always is scoped to one repo's issue comments: it lives in the mock's
      // Designer chat (the fixtures chat is the Mac's own output).
      if (wanted('card-approval-gh-repo')) {
        await page.goto(`${WEB}/chat/design`);
        await sleep(7000);
        await scrollToIncludes('Comment on an issue')(page).catch(() => {});
        await sleep(2500);
        await screen(page, theme, {
          name: 'card-approval-gh-repo',
          check:
            'A high-risk card for one repo’s issue comments: the danger icon, and “Always allow comment on issues in native-io-team/mogbot…” offered under Allow and Deny',
        });
        await page.goto(`${WEB}/chat/fixtures`);
        await sleep(7000);
      }
      // The same approval with its details open, and an answered line opened on tap.
      await scrollToIncludes('Run a command')(page).catch(() => {});
      await page.clickText('Details').catch(() => {});
      await sleep(800);
      await screen(page, theme, {
        name: 'card-approval-details',
        check: 'The approval in full: the exact command under Details',
      });
      await scrollToIncludes('Fetch a page')(page).catch(() => {});
      await page.clickText('Fetch a page').catch(() => {});
      await sleep(800);
      await screen(page, theme, {
        name: 'card-folded-open',
        check: 'An answered line opened on tap: what it was about, unfolded under it',
      });
    }
  }

  if (phase('task-cards')) {
    // Task cards (designs/task-cards/spec.md): opt-in, `--phases task-cards`.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--task-card');
      await dropCaches(page);
      await page.goto(`${WEB}/chat/design`);
      await sleep(7000);
      await scrollToIncludes('Push branch memberstack-page?')(page).catch(() => {});
      await sleep(1500);
      await screen(page, theme, {
        name: 'card-task-short',
        check:
          'The question “Push branch memberstack-page?”, then “For: “push the memberstack page live”” in secondary text, Details folded, no raw command',
      });
      await page.clickText('Details').catch(() => {});
      await sleep(800);
      await screen(page, theme, {
        name: 'card-task-details',
        check: 'Details open: “Action: Run a command”, then the exact command inside the card',
      });
      await scrollToIncludes('Delete old-exports?')(page).catch(() => {});
      await sleep(1200);
      await screen(page, theme, {
        name: 'card-task-noask',
        check: 'The agent asks on its own: the question, no For line and no gap',
      });
    }
  }

  if (phase('task-pairs')) {
    // Real cards before and after task cards: opt-in, `--phases task-pairs`.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const mode of ['before', 'after']) {
        await startMock(`--task-pairs-${mode}`);
        await dropCaches(page);
        await page.goto(`${WEB}/chat/design`);
        await sleep(7000);
        for (const [name, before, after] of [
          ['push', 'aeo/with-netlify', 'Push branch aeo/with-netlify?'],
          ['pr', 'gh pr create', 'Open pull request'],
          ['commit', 'Take WorkSpan off the site', null],
        ]) {
          const text = mode === 'before' ? before : after;
          if (!text) continue;
          await scrollToIncludes(text)(page).catch(() => {});
          await sleep(1200);
          await screen(page, theme, {
            name: `pair-${name}-${mode}`,
            check:
              mode === 'before'
                ? 'Today’s card: Run a command and the raw command'
                : 'The question, For in the user’s words, the command behind Details',
          });
        }
      }
    }
  }

  if (phase('nested-list')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await page.goto(`${WEB}/chat/design`);
      await sleep(5000);
      await scrollToIncludes('Fix the release path')(page);
      await sleep(600);
      await screen(page, theme, {
        name: 'nested-list',
        check:
          'A reply that is only a nested list: the numbers, the bullets and every line of text, on the bubble’s full width',
      });
    }
  }

  if (phase('deny-116')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--hold-answer');
      await page.goto(`${WEB}/chat/design`);
      await sleep(5000);
      await scrollToIncludes('Deletes this folder and everything in it')(page);
      await sleep(600);
      await page.clickLabel('Deny');
      await sleep(9000);
      await screen(page, theme, {
        name: 'deny-116-still-waiting',
        check: 'The Deny card at 9 s: “Still waiting for your Mac…” under the buttons, Deny busy',
      });
      // Past the 35 s bound: the buttons are free again, the line stays.
      await sleep(28000);
      await screen(page, theme, {
        name: 'deny-116-freed',
        check:
          'At 37 s: Deny and Allow tappable again, “Still waiting for your Mac…” still under them',
      });
    }
  }
  if (phase('cards-tonight')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await page.goto(`${WEB}/chat/design`);
      await sleep(5000);
      for (const [name, text, check] of [
        [
          'card-cp-path',
          'Exported 24 icons. I need to copy them into the site repo.',
          'The copy card under it: the title names where it goes, the whole path wrapped in the command',
        ],
        [
          'card-risk-note',
          'Deletes this folder and everything in it. It can’t be undone.',
          'A risky call: the warning icon, the command, the Mac’s one-line why under it, the always-allow sentence as the card note',
        ],
        ['card-folded-phone', 'Allowed on your phone', 'A folded card: “Allowed on your phone”'],
        [
          'card-folded-lock',
          'Allowed from the Lock Screen',
          'A folded card: “Allowed from the Lock Screen”',
        ],
        ['card-folded-rule', 'Declined by your rule', 'A folded card: “Declined by your rule”'],
      ]) {
        await scrollToIncludes(text)(page);
        await sleep(600);
        await screen(page, theme, { name, check });
      }
    }
  }

  if (phase('dictation-words')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await page.goto(`${WEB}/settings`);
      await sleep(4000);
      await scrollToText('Dictation words')(page);
      await sleep(600);
      await screen(page, theme, {
        name: 'dictation-words',
        check:
          'Settings → Dictation words: two typed words (“Added on your Mac”) and two learned (“Learned from your fixes · heard as …”), the footer',
      });
      await page.clickText('Tailscale');
      await sleep(600);
      await screen(page, theme, {
        name: 'dictation-words-remove',
        check: 'Tapping a word offers Remove, and only that',
      });
    }
  }

  if (phase('project-preview')) {
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock();
      await page.goto(`${WEB}/projects`);
      await sleep(4000);
      await screen(page, theme, {
        name: 'project-preview-empty',
        check: 'Each project card has one quiet Preview row with "Show the site"',
      });
      await page.clickLabel('Show the site');
      await sleep(3500);
      await screen(page, theme, {
        name: 'project-preview-phone',
        check: 'The phone-width picture on the card, "Taken just now", refresh beside the toggle',
      });
      await page.clickText('Desktop');
      await sleep(500);
      await page.clickText('Show it at desktop width');
      await sleep(3500);
      await screen(page, theme, {
        name: 'project-preview-desktop',
        check: 'The desktop picture, wide, on the same card',
      });
      await page.clickText('Show the site');
      await sleep(2500);
      await screen(page, theme, {
        name: 'project-preview-notrunning',
        check: 'A site that isn’t running: one plain sentence and Try again, on its own card',
      });
    }
  }

  if (phase('team-setup')) {
    await startMock('--team-setup');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(TEAM_SETUP);
  }

  if (phase('engine')) {
    await startMock('--both-engines');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(ENGINE);
  }

  if (phase('send')) {
    await startMock();
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await sendFrames(page, theme);
    }
  }

  if (phase('probe')) {
    // Each theme on a fresh Mac: the desk answers and deletes as it goes.
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await startMock('--probe');
      await page.goto(`${WEB}/agents`);
      await sleep(4000);
      for (const s of PROBE) await screen(page, theme, s);
      await startMock('--probe', '--restarted');
      await page.goto(`${WEB}/agents`);
      await sleep(4000);
      for (const s of PROBE_RESTARTED) await screen(page, theme, s);
    }
    await writeFile(
      path.join(OUT, 'report.md'),
      report(`Unfinished: ${Math.round((Date.now() - started) / 1000)} s so far.`)
    );
  }

  if (phase('reconnecting')) await reconnectingShots(page);
  if (phase('chief-slot')) await chiefSlotShots(page);
  if (phase('quiet-drops')) await quietDropShots(page);
  if (phase('link-down')) await linkDownShots(page);

  if (phase('perf')) {
    await startMock('--torture');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await perfLongChat(page);
  }

  if (phase('net')) {
    await startMock();
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await netAndRenders(page);
  }

  if (phase('torture')) {
    await startMock('--torture');
    await page.goto(`${WEB}/agents`);
    await sleep(4000);
    await each(TORTURE);
  }

  page.close();
  await writeFile(
    path.join(OUT, 'report.md'),
    report(`Took ${Math.round((Date.now() - started) / 1000)} s.`)
  );
  const failed = shots.filter((s) =>
    s.errors.some((e) => e.startsWith('failed') || e.startsWith('exception'))
  );
  log(`${shots.length} shots in ${OUT}; ${failed.length} with failures or exceptions`);
  return failed.length ? 1 : 0;
}

main()
  .then(async (code) => {
    await Promise.all([...children].map(stop));
    process.exit(code);
  })
  .catch(async (e) => {
    console.error('[qa:web]', e.message);
    for (const c of children)
      if (c.output && VERBOSE === false)
        console.error(`--- ${c.spawnargs[1] ?? ''}\n${c.output.slice(-2000)}`);
    await Promise.all([...children].map(stop));
    process.exit(2);
  });
