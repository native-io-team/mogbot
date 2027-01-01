// The app's own page functions (`cdp.js`, the copies of
// `src-tauri/src/agent_browser/page.rs`) in a real Chrome, on a page with the
// controls a CMS puts in front of an agent (`fixtures/forms.html`): a native
// select, a React-style controlled select, a tag input, file inputs hidden
// behind drop zones, and a menu in a portal. Every command an agent's step
// sends goes through the extension's own `vet` first, so what runs here is
// what the extension would relay. A headless Chrome with a profile of its
// own (`scripts/headless-chrome.mjs`); skipped where there's no Chrome.
// Run: node --test chrome-extension/tests/

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CHROME, launchChrome } from '../../scripts/headless-chrome.mjs';
import {
  ATTACH_CHUNK_FN,
  EXPRESSIONS,
  SELECT_FN,
  UPLOAD_FILE_FN,
  vet,
} from '../extension/src/cdp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = pathToFileURL(path.join(here, 'fixtures', 'forms.html')).href;
const ENTER_SAFE_JS = [...EXPRESSIONS].find((e) => e.includes("return 'multiline'"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const skip = CHROME ? false : 'no Chrome on this machine';

let chrome;
let ws;
let seq = 0;
const pending = new Map();

/** A raw CDP command: setting up the test, never an agent's step. */
function raw(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** An agent's step: refused here exactly as the extension would refuse it. */
const step = (method, params) => raw(method, vet(method, params));

before(async () => {
  if (skip) return;
  chrome = await launchChrome({ tool: 'ext-page-fns', basePort: 9471, maxMs: 120000 });
  const target = await (
    await fetch(`http://127.0.0.1:${chrome.port}/json/new?about:blank`, { method: 'PUT' })
  ).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  });
  for (const m of ['Page.enable', 'DOM.enable', 'Accessibility.enable', 'Runtime.enable'])
    await raw(m);
  await raw('Page.navigate', { url: FIXTURE });
  await sleep(500);
});

after(() => {
  ws?.close();
  chrome?.close();
});

/** The backend node id of the first match, as a read's ref carries it. */
async function backend(selector) {
  const { root } = await raw('DOM.getDocument', { depth: -1 });
  const { nodeId } = await raw('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, `no ${selector}`);
  const { node } = await raw('DOM.describeNode', { nodeId });
  return node.backendNodeId;
}

async function callOn(backendNodeId, fn, values) {
  const { object } = await step('DOM.resolveNode', { backendNodeId });
  const r = await step('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: fn,
    arguments: values.map((value) => ({ value })),
  });
  assert.ok(!r.exceptionDetails, JSON.stringify(r.exceptionDetails));
  return r.result.value;
}

async function logText() {
  const r = await raw('Runtime.evaluate', {
    expression: "document.getElementById('log').textContent",
    returnByValue: true,
  });
  return r.result.value;
}

async function centre(backendNodeId) {
  await step('DOM.scrollIntoViewIfNeeded', { backendNodeId });
  const { model } = await step('DOM.getBoxModel', { backendNodeId });
  const q = model.content;
  return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
}

/** The page logic's click (`PageCdp::click`): move, press, release. */
async function click(backendNodeId) {
  const [x, y] = await centre(backendNodeId);
  await step('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (const type of ['mousePressed', 'mouseReleased'])
    await step('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

test(
  'a native select is chosen by its text, its value, or a click on its option',
  { skip },
  async () => {
    const status = await backend('#status');
    // How Chrome shows it to a read: a combobox, its options not clickable.
    const { nodes } = await step('Accessibility.getFullAXTree', {});
    const sel = nodes.find((n) => n.backendDOMNodeId === status);
    assert.equal(sel.role.value, 'combobox');

    assert.deepEqual(await callOn(status, SELECT_FN, ['published']), {
      r: 'selected',
      text: 'Published',
    });
    assert.match(await logText(), /status pub/);
    assert.deepEqual(await callOn(status, SELECT_FN, ['draft']), { r: 'selected', text: 'Draft' });
    // A click on an option's ref chooses it (`click` sends it here).
    const option = await backend('#status option[value=pub]');
    assert.deepEqual(await callOn(option, SELECT_FN, ['']), { r: 'selected', text: 'Published' });
    // Nothing asked, or nothing matching: the options, so the agent can pick.
    const none = await callOn(status, SELECT_FN, ['Deleted']);
    assert.equal(none.r, 'options');
    assert.deepEqual(none.list, ['Choose…', 'Draft', 'Published', 'Archived']);
    assert.equal((await callOn(status, SELECT_FN, [''])).r, 'options');
    assert.equal((await callOn(status, SELECT_FN, ['Archived'])).r, 'disabled');
    // Not a select at all.
    assert.deepEqual(await callOn(await backend('#title'), SELECT_FN, ['x']), { r: 'notselect' });
  }
);

test('a controlled select keeps the choice: the page heard a change', { skip }, async () => {
  const cat = await backend('#category');
  const value = async () =>
    (
      await raw('Runtime.evaluate', {
        expression: "document.getElementById('category').value",
        returnByValue: true,
      })
    ).result.value;
  // Setting the value with no event is undone by the next render.
  await raw('Runtime.evaluate', {
    expression: "document.getElementById('category').value = 'opinion'",
  });
  await sleep(100);
  assert.equal(await value(), 'news');
  assert.deepEqual(await callOn(cat, SELECT_FN, ['Guides']), { r: 'selected', text: 'Guides' });
  await sleep(100);
  assert.equal(await value(), 'guides');
  assert.match(await logText(), /category guides/);
});

test('a tag is typed, then added with Enter, which submits nothing', { skip }, async () => {
  await click(await backend('#tags'));
  await step('Input.insertText', { text: 'cms' });
  const safe = await step('Runtime.evaluate', { expression: ENTER_SAFE_JS });
  assert.equal(safe.result.value, 'ok');
  // `Key::Enter.events()`.
  const enter = {
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await step('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...enter,
    text: '\r',
    unmodifiedText: '\r',
  });
  await step('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  await sleep(50);
  const log = await logText();
  assert.match(log, /tag cms/);
  assert.doesNotMatch(log, /submitted/);
});

test('Enter is held back where it could send', { skip }, async () => {
  const at = async (sel) => {
    await click(await backend(sel));
    return (await step('Runtime.evaluate', { expression: ENTER_SAFE_JS })).result.value;
  };
  assert.equal(await at('#comment-box'), 'form', 'a form with a submit button');
  assert.equal(await at('#notes'), 'multiline');
});

async function sendFile(backendNodeId, name, type, bytes) {
  const id = 'a' + Math.floor(Math.random() * 1e9).toString(16);
  const b64 = Buffer.from(bytes).toString('base64');
  assert.equal(await callOn(backendNodeId, ATTACH_CHUNK_FN, [id, 0, b64]), 1);
  return callOn(backendNodeId, UPLOAD_FILE_FN, [id, name, type, 1]);
}

test(
  'a file lands in the file input of the field the ref is in, hidden or not',
  { skip },
  async () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
    // The thumbnail's drop zone: its own hidden input, not the hero's (the
    // first on the page).
    assert.equal(
      await sendFile(await backend('#thumb .drop'), 'photo.png', 'image/png', png),
      'input'
    );
    let log = await logText();
    assert.match(log, /thumb-file photo\.png:image\/png:7/);
    assert.doesNotMatch(log, /hero-file/);
    // The hidden input itself.
    assert.equal(
      await sendFile(await backend('#hero-file'), 'hero.png', 'image/png', png),
      'input'
    );
    assert.match(await logText(), /hero-file hero\.png/);
    // A PDF near only image inputs: dropped on the zone, which takes it.
    assert.equal(
      await sendFile(await backend('#pdf-drop'), 'report.pdf', 'application/pdf', [0x25, 0x50]),
      'drop'
    );
    assert.match(await logText(), /dropped report\.pdf:application\/pdf/);
    // A PDF on an image input: refused, not forced.
    assert.equal(
      await sendFile(await backend('#hero-file'), 'report.pdf', 'application/pdf', [0x25]),
      'accept'
    );
  }
);

test(
  'a menu in a portal opens on a press with the button held, and its item clicks',
  { skip },
  async () => {
    // Chrome reports the primary button held on the press (`buttons: 1`)
    // without being told, so a menu that checks it opens.
    await click(await backend('#actions'));
    const { nodes } = await step('Accessibility.getFullAXTree', {});
    const item = nodes.find((n) => n.role?.value === 'menuitem' && n.name?.value === 'Duplicate');
    assert.ok(item, 'the menu opened and reads as menu items');
    await click(item.backendDOMNodeId);
    assert.match(await logText(), /menu Duplicate/);
  }
);
