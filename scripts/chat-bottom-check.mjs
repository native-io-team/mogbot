#!/usr/bin/env node
/**
 * Does a long chat heavy with pictures land on its newest line, and stay
 * there while the pictures load? (1.1.3: "when I re-enter chats it's way up
 * high, and Jump to latest takes ten clicks".)
 *
 * Against a running harness (`agents-long-chat`), in headless Chrome, with
 * every picture served 1.5 s late (the scene's `?late=`) and the cache off, so each one grows
 * its row after the chat has scrolled:
 *   0. restart   the app opens on a chat the last launch left read to far up
 *                (agents-long-chat-after-restart): it opens on the newest line
 *   1. open      the chat opens: distance from the bottom, sampled for 4 s
 *   2. reenter   wheel up a little, open another agent, come back
 *   3. jump      wheel far up, one click on Jump to latest
 * Each step passes when every sample from 1.5 s after the action on is
 * within 2 px of the bottom. Prints the samples; exits 1 on a failure.
 *
 *   SHIPSTUDIO_HARNESS_PORT=1465 TMPDIR=… node scripts/chat-bottom-check.mjs \
 *     [--out dir] [--theme light]
 *
 * `--out` also saves a frame per sample (PNG), for before/after sheets.
 */

import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './headless-chrome.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const OUT = arg('out', null);
const THEME = arg('theme', 'light');
const PORT = Number(process.env.SHIPSTUDIO_HARNESS_PORT ?? 1425);
const SAMPLES = [200, 600, 1000, 1500, 2000, 2500, 3000, 4000];
const SETTLED_FROM = 1500;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (OUT) fs.mkdirSync(OUT, { recursive: true });

const { port: cdp, close } = await launchChrome({ tool: 'chat-bottom-check', basePort: 9881 });
let failed = false;
try {
  let targets;
  for (let i = 0; i < 50 && !targets; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${cdp}/json`)).json();
    } catch {
      await wait(200);
    }
  }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
      return;
    }
  });
  const ev = async (expr) =>
    (
      await send('Runtime.evaluate', {
        expression: `(async()=>{${expr}})()`,
        returnByValue: true,
        awaitPromise: true,
      })
    ).result?.result?.value;

  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 860,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const open = async (scenario) => {
    await send('Page.navigate', {
      url: `http://127.0.0.1:${PORT}/harness.html?chrome=off&freeze=off&theme=${THEME}&scenario=${scenario}`,
    });
    for (let i = 0; i < 150; i++) {
      if (await ev(`return !!document.querySelector('.agent-chat__scroll .agent-bubble--agent')`))
        break;
      await wait(100);
    }
  };

  const away = () =>
    ev(`const s=document.querySelector('.agent-chat__scroll'); if(!s) return null;
        return Math.round(s.scrollHeight - s.scrollTop - s.clientHeight);`);
  const box = () =>
    ev(`const r=document.querySelector('.agent-chat__scroll').getBoundingClientRect();
        return {x:r.left+r.width/2, y:r.top+r.height/2};`);
  const wheel = async (times, dy) => {
    const { x, y } = await box();
    for (let i = 0; i < times; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
      await wait(30);
    }
  };
  const click = (selector) =>
    ev(
      `const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.click(); return true;`
    );

  const sample = async (step) => {
    const start = Date.now();
    const rows = [];
    for (const at of SAMPLES) {
      await wait(Math.max(0, at - (Date.now() - start)));
      const d = await away();
      rows.push({ at, away: d });
      if (OUT) {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(
          path.join(OUT, `${step}-${String(at).padStart(4, '0')}.png`),
          Buffer.from(shot.result.data, 'base64')
        );
      }
    }
    const ok = rows
      .filter((r) => r.at >= SETTLED_FROM)
      .every((r) => r.away !== null && r.away <= 2);
    if (!ok) failed = true;
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${step.padEnd(8)} ${rows.map((r) => `${r.at}ms:${r.away}`).join(' ')}`
    );
  };

  await open('agents-long-chat-after-restart');
  await sample('restart');

  await open('agents-long-chat');
  await wait(1500);
  // A first click is eaten by the focus-click guard: press something harmless first.
  await click('[data-agent-id="acme"]');
  await wait(600);
  await click('[data-agent-id="chief"]');
  await sample('open');

  await wheel(6, -400);
  await wait(800);
  await click('[data-agent-id="acme"]');
  await wait(800);
  await click('[data-agent-id="chief"]');
  await sample('reenter');

  await wheel(40, -800);
  await wait(1500);
  const before = await away();
  const jumped = await click('[aria-label="Jump to latest"]');
  console.log(`  jump from ${before}px above the bottom, button ${jumped ? 'clicked' : 'MISSING'}`);
  if (!jumped) failed = true;
  await sample('jump');
} finally {
  close();
}
process.exit(failed ? 1 : 0);
