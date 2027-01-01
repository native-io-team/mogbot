// Driving an agent's tab: Chrome's DevTools protocol through
// `chrome.debugger`, limited to the commands the app's page logic sends
// (`src-tauri/src/agent_browser/page.rs`, `METHODS` and `EXPRESSIONS`; a
// Rust test holds this file to that list).
//
// While the extension drives any tab Chrome shows its own bar, "Mogbot
// started debugging this browser". Pressing Cancel there stops every
// agent's driving for a while (`PAUSE_MS`): the user said stop.

import { Logs } from './logs.js';
import { CODES, ExtError, event, isWebUrl } from './protocol.js';

/** The CDP commands the app may send. Nothing else is relayed. */
export const METHODS = new Set([
  'Accessibility.getFullAXTree',
  'DOM.describeNode',
  'DOM.getBoxModel',
  'DOM.resolveNode',
  'DOM.scrollIntoViewIfNeeded',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
  'Input.insertText',
  'Page.captureScreenshot',
  'Page.getLayoutMetrics',
  'Page.getNavigationHistory',
  'Page.navigate',
  'Page.navigateToHistoryEntry',
  'Runtime.callFunctionOn',
  'Runtime.evaluate',
]);

/**
 * Sent by the extension itself when it starts driving a tab. `Runtime` and
 * `Network` only report what the page logs and requests, for `tab_logs`
 * (`logs.js`); neither domain's commands are on [METHODS].
 */
export const ON_ATTACH = [
  'Page.enable',
  'DOM.enable',
  'Accessibility.enable',
  'Runtime.enable',
  'Network.enable',
];

/**
 * Also sent on attach: the page acts as if its window had focus. The agents'
 * window opens unfocused (so it never takes the user's typing), and a page
 * in a window without focus refuses the clipboard ("Document is not
 * focused": a site's own Copy and Paste buttons) and has menus that close
 * when the window loses focus. Its focus is only pretended: the user's
 * typing still goes where it went.
 */
export const FOCUS_EMULATION = ['Emulation.setFocusEmulationEnabled', { enabled: true }];

/** The events kept for `tab_logs`. */
export const LOGGED_EVENTS = new Set([
  'Runtime.consoleAPICalled',
  'Runtime.exceptionThrown',
  'Network.requestWillBeSent',
  'Network.responseReceived',
  'Network.loadingFailed',
]);

/** The only expressions the app evaluates in a page: the app's own. */
export const EXPRESSIONS = new Set([
  /* FOCUSED_FIELD_JS */ "(() => { let e = document.activeElement; for (let i = 0; e; i++) { if (i > 32) return 'unknown'; if (e.shadowRoot && e.shadowRoot.activeElement) { e = e.shadowRoot.activeElement; continue; } const tag = (e.tagName || '').toUpperCase(); if (tag === 'IFRAME' || tag === 'FRAME') { let d = null; try { d = e.contentDocument; } catch (_) { return 'unknown'; } if (!d) return 'unknown'; e = d.activeElement; continue; } break; } if (!e || (e.tagName || '').toUpperCase() !== 'INPUT') return 'plain'; const t = (e.type || '').toLowerCase(); const a = (e.autocomplete || '').toLowerCase(); return (t === 'password' || a.includes('one-time-code') || a.includes('current-password') || a.includes('new-password')) ? 'secret' : 'plain'; })()",
  /* TEXT_JS */ "document.body ? document.body.innerText : ''",
  /* ENTER_SAFE_JS */ "(() => { let e = document.activeElement; for (let i = 0; e && e.shadowRoot && e.shadowRoot.activeElement && i < 32; i++) e = e.shadowRoot.activeElement; if (!e || e === document.body) return 'none'; const tag = (e.tagName || '').toUpperCase(); if (tag === 'IFRAME' || tag === 'FRAME') return 'frame'; if (e.isContentEditable) return 'rich'; if (tag === 'TEXTAREA') return 'multiline'; if (tag !== 'INPUT') return 'other'; const t = (e.type || '').toLowerCase(); if (!['text', 'search', 'email', 'url', 'tel'].includes(t)) return 'other'; const f = e.form; if (!f) return 'ok'; const els = Array.from(f.elements); if (els.some((x) => (x.tagName === 'BUTTON' && x.type === 'submit') || (x.tagName === 'INPUT' && (x.type === 'submit' || x.type === 'image')))) return 'form'; const blocking = ['text', 'search', 'email', 'url', 'tel', 'password', 'date', 'datetime-local', 'month', 'week', 'time', 'number']; return els.filter((x) => x.tagName === 'INPUT' && blocking.includes((x.type || '').toLowerCase())).length > 1 ? 'ok' : 'form'; })()",
  /* READY_JS */ 'document.readyState',
  /* VISIBILITY_JS */ 'document.visibilityState',
  /* SCROLL_UP_JS */ 'window.scrollBy(0, -120)',
  /* SCROLL_DOWN_JS */ 'window.scrollBy(0, 120)',
  /* SCROLL_LEFT_JS */ 'window.scrollBy(-120, 0)',
  /* SCROLL_RIGHT_JS */ 'window.scrollBy(120, 0)',
]);

/** Collects one piece of a picture's base64 on the page (`ATTACH_CHUNK_FN`). */
export const ATTACH_CHUNK_FN =
  "function (id, i, part) { const k = '__mogbotAttach'; const s = window[k] || (window[k] = {}); if (i === 0) s[id] = []; if (!s[id]) return -1; s[id][i] = part; return s[id].length; }";

/**
 * Hands the collected picture to the page's file input, or drops it on the
 * node (`ATTACH_FILE_FN`): for sites that ignore a pasted picture.
 */
export const ATTACH_FILE_FN =
  "function (id, name, type, mayDrop) { const s = window['__mogbotAttach'] || {}; const parts = s[id]; delete s[id]; if (!parts) return 'lost'; const b = atob(parts.join('')); const bytes = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type: type })); const ext = '.' + type.split('/')[1]; const fits = (e) => { const a = (e.accept || '').toLowerCase(); return !e.disabled && (a === '' || a.includes('image') || a.includes(type) || a.includes(ext)); }; const me = this && this.nodeType === 1 ? this : null; const all = []; const walk = (root) => { for (const e of root.querySelectorAll('input[type=file]')) all.push(e); for (const h of root.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot); }; if (me && me.tagName === 'INPUT' && (me.type || '').toLowerCase() === 'file') all.push(me); else walk(document); const input = all.find((e) => fits(e) && (e.accept || '') !== '') || all.find(fits); if (input) { input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); return 'input'; } if (!mayDrop || !me) return 'none'; for (const t of ['dragenter', 'dragover', 'drop']) me.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt })); return 'drop'; }";

/**
 * Picks an option of a native `<select>` by its text or value, through the
 * element's own setter, then `input` and `change` (`SELECT_FN`): a native
 * select's menu is Chrome's own, which no click from here reaches.
 */
export const SELECT_FN =
  "function (want) { let e = this && this.nodeType === 1 ? this : null; let opt = null; if (e && e.tagName === 'OPTION') { opt = e; e = e.closest('select'); } else if (e && e.tagName !== 'SELECT' && e.querySelector) { const inner = e.querySelector('select'); if (inner) e = inner; } if (!e || e.tagName !== 'SELECT') return { r: 'notselect' }; const n = (s) => String(s == null ? '' : s).trim().toLowerCase().split(' ').filter(Boolean).join(' '); const all = Array.from(e.options); const list = all.slice(0, 80).map((o) => (o.label || o.text || '').trim()); if (e.disabled) return { r: 'disabled', list: list }; const w = n(want); if (!opt && w) opt = all.find((o) => n(o.label || o.text) === w) || all.find((o) => n(o.value) === w) || null; if (!opt && w) { const some = all.filter((o) => n(o.label || o.text).includes(w)); if (some.length === 1) opt = some[0]; } if (!opt) return { r: 'options', list: list }; if (opt.disabled) return { r: 'disabled', list: list }; e.focus(); if (e.multiple) opt.selected = true; else Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(e, opt.index); e.dispatchEvent(new Event('input', { bubbles: true, composed: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return { r: 'selected', text: (opt.label || opt.text || '').trim() }; }";

/**
 * Hands a collected file of any type to the file input nearest the node
 * (hidden ones behind a drop zone too), or drops it there (`UPLOAD_FILE_FN`).
 */
export const UPLOAD_FILE_FN =
  "function (id, name, type, mayDrop) { const s = window['__mogbotAttach'] || {}; const parts = s[id]; delete s[id]; if (!parts) return 'lost'; const b = atob(parts.join('')); const bytes = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type: type })); const lower = name.toLowerCase(); const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : ''; let saw = false; const fits = (e) => { saw = true; if (e.disabled) return false; const a = (e.accept || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean); return a.length === 0 || a.some((x) => x === type || x === ext || (x.endsWith('/*') && type.startsWith(x.slice(0, -1)))); }; const isFile = (e) => !!e && e.nodeType === 1 && e.tagName === 'INPUT' && (e.type || '').toLowerCase() === 'file'; const within = (root) => { const out = []; const walk = (r) => { for (const e of r.querySelectorAll('input[type=file]')) out.push(e); for (const h of r.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot); }; if (root.shadowRoot) walk(root.shadowRoot); if (root.querySelectorAll) walk(root); return out; }; const me = this && this.nodeType === 1 ? this : null; let input = null; if (isFile(me)) { if (fits(me)) input = me; } else if (me && isFile(me.control)) { if (fits(me.control)) input = me.control; } if (!input && me && !isFile(me)) { for (let e = me, i = 0; e && i < 12 && !input; i++) { input = within(e).find(fits) || null; const r = e.getRootNode && e.getRootNode(); e = e.parentElement || (r && r.host) || null; } } if (!input && !isFile(me)) { const all = within(document).filter(fits); if (all.length === 1) input = all[0]; } if (input) { input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); return 'input'; } if (mayDrop && me && !isFile(me)) { for (const t of ['dragenter', 'dragover', 'drop']) me.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt })); return 'drop'; } return saw ? 'accept' : 'none'; }";

/** The largest piece of base64 one call carries (the app sends 512 KB). */
export const ATTACH_PIECE_MAX = 600 * 1024;

const ATTACH_ID = /^a[0-9a-f]{1,40}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** A media type: `type/subtype`, nothing else. */
const MEDIA_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,100}$/;
/** What `select` may be asked for: an option's text or value. */
export const SELECT_WANT_MAX = 300;

/**
 * The only functions the app calls on a page's node (`Runtime.callFunctionOn`),
 * with numbers as their only arguments, except the attach functions, whose
 * arguments are checked one by one: the app's own.
 */
export const FUNCTIONS = new Set([
  /* SCROLL_WITHIN_FN */ "function (dx, dy) { let e = this && this.nodeType === 1 ? this : this && this.parentElement; for (let i = 0; e && i < 64; i++) { if (e.nodeType === 1 && e !== document.body && e !== document.documentElement) { const s = getComputedStyle(e); const y = dy !== 0 && /(auto|scroll|overlay)/.test(s.overflowY) && e.scrollHeight > e.clientHeight; const x = dx !== 0 && /(auto|scroll|overlay)/.test(s.overflowX) && e.scrollWidth > e.clientWidth; if (x || y) { const t = e.scrollTop, l = e.scrollLeft; e.scrollBy({ left: dx, top: dy, behavior: 'instant' }); return e.scrollTop !== t || e.scrollLeft !== l ? 'moved' : 'end'; } } const r = e.getRootNode && e.getRootNode(); e = e.parentElement || (r && r.host) || null; } return 'none'; }",
  ATTACH_CHUNK_FN,
  ATTACH_FILE_FN,
  SELECT_FN,
  UPLOAD_FILE_FN,
]);

/** How long the user's Cancel on Chrome's bar holds. */
export const PAUSE_MS = 5 * 60 * 1000;

const PROTOCOL_VERSION = '1.3';

/** Pages Chrome doesn't let extensions drive. */
export function protectedUrl(u) {
  const s = String(u || '');
  return (
    !/^https?:/i.test(s) ||
    /^https:\/\/chromewebstore\.google\.com\//i.test(s) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(s)
  );
}

/** Each function's arguments: numbers only, or exactly the attach, upload and select ones. */
function attachArgsOk(fn, args) {
  const v = args.map((a) => (a && typeof a === 'object' ? a.value : undefined));
  if (!args.every((a) => a && typeof a === 'object' && Object.keys(a).every((k) => k === 'value')))
    return false;
  if (fn === ATTACH_CHUNK_FN)
    return (
      v.length === 3 &&
      typeof v[0] === 'string' &&
      ATTACH_ID.test(v[0]) &&
      Number.isInteger(v[1]) &&
      v[1] >= 0 &&
      v[1] < 100 &&
      typeof v[2] === 'string' &&
      v[2].length <= ATTACH_PIECE_MAX &&
      BASE64.test(v[2])
    );
  if (fn === ATTACH_FILE_FN)
    return (
      v.length === 4 &&
      typeof v[0] === 'string' &&
      ATTACH_ID.test(v[0]) &&
      typeof v[1] === 'string' &&
      v[1].length > 0 &&
      v[1].length <= 200 &&
      PICTURE_TYPES.has(v[2]) &&
      (v[3] === 0 || v[3] === 1)
    );
  if (fn === UPLOAD_FILE_FN)
    return (
      v.length === 4 &&
      typeof v[0] === 'string' &&
      ATTACH_ID.test(v[0]) &&
      typeof v[1] === 'string' &&
      v[1].length > 0 &&
      v[1].length <= 200 &&
      typeof v[2] === 'string' &&
      MEDIA_TYPE.test(v[2]) &&
      (v[3] === 0 || v[3] === 1)
    );
  if (fn === SELECT_FN)
    return v.length === 1 && typeof v[0] === 'string' && v[0].length <= SELECT_WANT_MAX;
  return args.length <= 4 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Check one command before it's sent, and narrow its parameters to what
 * the app's page logic uses. Throws `not_allowed` for anything else.
 */
export function vet(method, params) {
  if (!METHODS.has(method))
    throw new ExtError(CODES.notAllowed, `${String(method).slice(0, 60)} isn't allowed`);
  const p = params && typeof params === 'object' ? params : {};
  if (method === 'Runtime.evaluate') {
    if (!EXPRESSIONS.has(p.expression))
      throw new ExtError(CODES.notAllowed, 'only the app’s own expressions run');
    return { expression: p.expression, returnByValue: true, silent: true };
  }
  if (method === 'Runtime.callFunctionOn') {
    if (!FUNCTIONS.has(p.functionDeclaration))
      throw new ExtError(CODES.notAllowed, 'only the app’s own functions run');
    const args = Array.isArray(p.arguments) ? p.arguments : [];
    if (typeof p.objectId !== 'string' || !attachArgsOk(p.functionDeclaration, args))
      throw new ExtError(CODES.notAllowed, 'a function call the app never makes');
    return {
      objectId: p.objectId,
      functionDeclaration: p.functionDeclaration,
      arguments: args.map((a) => ({ value: a.value })),
      returnByValue: true,
      silent: true,
    };
  }
  if (method === 'DOM.resolveNode') {
    if (!Number.isInteger(p.backendNodeId))
      throw new ExtError(CODES.notAllowed, 'a node the app never names');
    return { backendNodeId: p.backendNodeId };
  }
  if (method === 'Page.navigate') {
    if (!isWebUrl(p.url)) throw new ExtError(CODES.notAllowed, 'only http and https pages open');
    return { url: String(p.url) };
  }
  return p;
}

export class Cdp {
  /**
   * @param {typeof chrome} chrome
   * @param {import('./tabs.js').Tabs} tabs
   */
  constructor(chrome, tabs) {
    this.chrome = chrome;
    this.tabs = tabs;
    /** Tabs this extension is attached to. */
    this.attached = new Set();
    /**
     * Tabs with an input event (a click, a key) Chrome hasn't answered yet.
     * Chrome answers input only once the tab paints, so one sent to a tab
     * it isn't painting waits; anything sent after it would queue behind it
     * and land late, after the app was told it failed. So nothing is.
     */
    this.inputs = new Set();
    this.pausedUntil = 0;
    this.onEvent = () => {};
    /** What each attached tab logged and requested. */
    this.logs = new Logs();
  }

  listen(onEvent) {
    this.onEvent = onEvent;
    this.chrome.debugger.onDetach.addListener((source, reason) => {
      void this.detached(source.tabId, reason);
    });
    this.chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source && LOGGED_EVENTS.has(method)) this.logs.record(source.tabId, method, params);
    });
    this.chrome.tabs.onRemoved.addListener((tabId) => this.logs.drop(tabId));
  }

  async detached(tabId, reason) {
    this.attached.delete(tabId);
    this.inputs.delete(tabId);
    if (reason === 'canceled_by_user') this.pausedUntil = Date.now() + PAUSE_MS;
    await this.tabs.ready;
    const owned = this.tabs.state.tabs[tabId];
    if (owned)
      this.onEvent(
        event('debugger_detached', { tab_id: tabId, agent: owned.agent, reason: String(reason) })
      );
  }

  /** Attached already, by this extension (a restarted service worker forgets). */
  async ours(tabId) {
    if (this.attached.has(tabId)) return true;
    try {
      const targets = await this.chrome.debugger.getTargets();
      const t = targets.find((x) => x.tabId === tabId);
      if (t && t.attached && t.extensionId === this.chrome.runtime.id) {
        this.attached.add(tabId);
        return true;
      }
    } catch {
      // Not known: attach and see.
    }
    return false;
  }

  async attach(tab) {
    if (Date.now() < this.pausedUntil) {
      throw new ExtError(
        CODES.attachFailed,
        'the user pressed Cancel on Chrome’s “debugging this browser” bar a moment ago; ask them before trying again'
      );
    }
    if (protectedUrl(tab.url || tab.pendingUrl)) {
      throw new ExtError(CODES.protected, 'Chrome doesn’t let extensions use this page');
    }
    if (await this.ours(tab.id)) return;
    try {
      await this.chrome.debugger.attach({ tabId: tab.id }, PROTOCOL_VERSION);
    } catch (e) {
      throw new ExtError(CODES.attachFailed, String((e && e.message) || e));
    }
    this.attached.add(tab.id);
    // Before the domains are on, so nothing they report is missed.
    this.logs.start(tab.id);
    for (const [m, params] of [...ON_ATTACH.map((m) => [m, {}]), FOCUS_EMULATION]) {
      try {
        await this.chrome.debugger.sendCommand({ tabId: tab.id }, m, params);
      } catch {
        // A domain that won't enable still leaves the rest usable.
      }
    }
  }

  /** One allowed command on one of `agent`'s tabs. */
  async send(agent, tabId, method, params) {
    const clean = vet(method, params);
    const tab = await this.tabs.owned(agent, tabId);
    const input = method.startsWith('Input.');
    if (input && this.inputs.has(tabId)) {
      throw new ExtError(
        CODES.busy,
        'Chrome hasn’t answered the last input event on this tab; nothing more was sent'
      );
    }
    await this.attach(tab);
    if (input) this.inputs.add(tabId);
    try {
      const r = await this.chrome.debugger.sendCommand({ tabId }, method, clean);
      return r === undefined ? {} : r;
    } catch (e) {
      throw new ExtError(CODES.cdp, String((e && e.message) || e));
    } finally {
      if (input) this.inputs.delete(tabId);
    }
  }

  /**
   * What one of `agent`'s tabs logged (`kind` "console") or requested
   * ("network"). Kept from when the extension first drove the tab; a tab it
   * hasn't driven yet is attached now, and says so (`started`).
   */
  async logsOf(agent, tabId, kind, since, limit) {
    const tab = await this.tabs.owned(agent, tabId);
    let started = false;
    if (!(await this.ours(tabId))) {
      await this.attach(tab);
      started = true;
    }
    // Attached before a service worker restart: kept from now.
    this.logs.start(tabId);
    const got = this.logs.read(tabId, kind, since, limit);
    if (!got) throw new ExtError(CODES.badRequest, 'kind is console or network');
    return { started, ...got };
  }

  /** Stop driving `agent`'s tabs. */
  async release(agent) {
    await this.tabs.ready;
    for (const [id, o] of Object.entries(this.tabs.state.tabs)) {
      if (o.agent !== agent) continue;
      const tabId = Number(id);
      this.logs.drop(tabId);
      if (!this.attached.has(tabId)) continue;
      try {
        await this.chrome.debugger.detach({ tabId });
      } catch {
        // Already detached.
      }
      this.attached.delete(tabId);
    }
  }
}
