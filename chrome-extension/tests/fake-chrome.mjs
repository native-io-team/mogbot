// A small stand-in for the parts of `chrome.*` the extension uses, enough
// to drive its modules from `node --test`.

function listeners() {
  const fns = [];
  return {
    addListener: (f) => fns.push(f),
    removeListener: (f) => {
      const i = fns.indexOf(f);
      if (i >= 0) fns.splice(i, 1);
    },
    fire: (...args) => fns.slice().forEach((f) => f(...args)),
    count: () => fns.length,
  };
}

export function fakeChrome() {
  const session = {};
  const local = {};
  const tabs = new Map();
  const windows = new Map();
  let nextId = 100;
  let nextWindow = 2;
  const sent = [];
  const attached = new Set();
  const chrome = {
    runtime: {
      id: 'acpipahophpoekcmokoejnkooedofagk',
      lastError: undefined,
      getManifest: () => ({ version: '0.1.0' }),
      ports: [],
      connectNative(name) {
        const port = {
          name,
          posted: [],
          onMessage: listeners(),
          onDisconnect: listeners(),
          postMessage(m) {
            port.posted.push(m);
          },
          disconnect() {
            port.closed = true;
          },
        };
        chrome.runtime.ports.push(port);
        return port;
      },
    },
    storage: {
      session: {
        get: async (k) => ({ [k]: session[k] }),
        set: async (o) => Object.assign(session, JSON.parse(JSON.stringify(o))),
      },
      local: {
        get: async (ks) => Object.fromEntries(ks.map((k) => [k, local[k]])),
        set: async (o) => Object.assign(local, o),
      },
    },
    tabs: {
      onRemoved: listeners(),
      onUpdated: listeners(),
      async get(id) {
        const t = tabs.get(id);
        if (!t) throw new Error(`No tab with id: ${id}.`);
        return { ...t };
      },
      async create({ windowId, url, active }) {
        if (active) for (const o of tabs.values()) if (o.windowId === windowId) o.active = false;
        const t = {
          id: nextId++,
          windowId,
          url,
          title: 'Page',
          active: !!active,
          status: 'complete',
        };
        tabs.set(t.id, t);
        return { ...t };
      },
      async remove(id) {
        tabs.delete(id);
        chrome.tabs.onRemoved.fire(id);
      },
      async update(id, props) {
        const t = tabs.get(id);
        if (props.active) {
          for (const o of tabs.values()) if (o.windowId === t.windowId) o.active = false;
        }
        Object.assign(t, props);
        return { ...t };
      },
      async move(id, { windowId }) {
        const t = tabs.get(id);
        if (t.active) {
          const next = [...tabs.values()].find((o) => o.windowId === t.windowId && o.id !== id);
          if (next) next.active = true;
        }
        t.windowId = windowId;
        t.active = false;
        return { ...t };
      },
      async group() {
        return 7;
      },
    },
    tabGroups: {
      get: async () => ({ windowId: 1 }),
      update: async () => ({}),
    },
    windows: {
      onRemoved: listeners(),
      async get(id) {
        if (!windows.has(id)) throw new Error('No window');
        return { ...windows.get(id) };
      },
      async getLastFocused() {
        const w = [...windows.values()].find((x) => x.focused);
        if (w) return { ...w };
        const any = [...windows.values()].pop();
        if (!any) throw new Error('No window');
        return { ...any };
      },
      async update(id, props) {
        if (!windows.has(id)) throw new Error('No window');
        if (props.focused) for (const x of windows.values()) x.focused = x.id === id;
        return { ...windows.get(id) };
      },
      // The first window made is 1, as the tests have always had it.
      async create({ url, tabId, focused }) {
        const id = windows.size === 0 && !windows.has(1) ? 1 : nextWindow++;
        const w = { id, focused: false };
        windows.set(id, w);
        if (focused || chrome.windows.raisesUnfocused) {
          for (const x of windows.values()) x.focused = x.id === id;
        }
        let t;
        if (tabId != null) {
          t = tabs.get(tabId);
          await chrome.tabs.move(tabId, { windowId: id });
          t.active = true;
        } else {
          t = { id: nextId++, windowId: id, url, title: 'Page', active: true, status: 'complete' };
          tabs.set(t.id, t);
        }
        return { id, tabs: [{ ...t }] };
      },
      /** A window of the user's, with a tab: `focused` when they're in it. */
      add({ focused = false } = {}) {
        const id = nextWindow++;
        windows.set(id, { id, focused });
        const t = {
          id: nextId++,
          windowId: id,
          url: 'https://mine.example/',
          title: 'Mine',
          active: true,
          status: 'complete',
        };
        tabs.set(t.id, t);
        if (focused) for (const x of windows.values()) x.focused = x.id === id;
        return { windowId: id, tabId: t.id };
      },
      /** The user clicks into a window (null: another app is in front). */
      focusOn(id) {
        for (const x of windows.values()) x.focused = x.id === id;
      },
    },
    debugger: {
      onDetach: listeners(),
      onEvent: listeners(),
      async getTargets() {
        return [];
      },
      async attach({ tabId }) {
        attached.add(tabId);
      },
      async detach({ tabId }) {
        attached.delete(tabId);
      },
      async sendCommand({ tabId }, method, params) {
        sent.push({ tabId, method, params });
        return { ok: method };
      },
    },
  };
  return { chrome, tabs, sent, attached, session, local };
}
