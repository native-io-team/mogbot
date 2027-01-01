//! What the tools do to one page, over any CDP transport.
//!
//! The agents' browser reaches a page over its own CDP pipe (`service`);
//! the user's own Chrome reaches one through the app's extension, which
//! relays an allow-listed set of CDP commands with `chrome.debugger`
//! (`user_chrome`). Both answer the same calls, so both run the same page
//! logic: what a ref's centre is, whether a field takes a password, how a
//! click, a key or a screenshot is made. One copy, so the two browsers
//! can't drift apart in what "click ref_4" or "is this a password" means.
//!
//! Every expression evaluated in a page is one of [`EXPRESSIONS`]: the app's
//! own, never an agent's. The extension refuses any other (a test holds its
//! copy of the list to this one).

use serde_json::{json, Value};
use std::time::{Duration, Instant};

use super::keys::Key;

/// What the focused field is, before anything is typed into it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    /// Not a password or a code.
    Plain,
    /// A password or one-time-code field.
    Secret,
    /// Couldn't be told: focus in another site's frame, or no answer.
    Unknown,
}

impl Focus {
    /// [`FOCUSED_FIELD_JS`]'s answer. Anything but a plain "plain" fails
    /// closed.
    pub fn from_answer(answer: Result<Value, String>) -> Focus {
        match answer.ok().as_ref().and_then(Value::as_str) {
            Some("plain") => Focus::Plain,
            Some("secret") => Focus::Secret,
            _ => Focus::Unknown,
        }
    }
}

/// Follows focus through shadow roots and into same-origin frames; a frame
/// whose document it can't read (another site's) is "unknown", as is a
/// chain too deep to follow.
pub const FOCUSED_FIELD_JS: &str = "(() => { let e = document.activeElement; for (let i = 0; e; i++) { if (i > 32) return 'unknown'; if (e.shadowRoot && e.shadowRoot.activeElement) { e = e.shadowRoot.activeElement; continue; } const tag = (e.tagName || '').toUpperCase(); if (tag === 'IFRAME' || tag === 'FRAME') { let d = null; try { d = e.contentDocument; } catch (_) { return 'unknown'; } if (!d) return 'unknown'; e = d.activeElement; continue; } break; } if (!e || (e.tagName || '').toUpperCase() !== 'INPUT') return 'plain'; const t = (e.type || '').toLowerCase(); const a = (e.autocomplete || '').toLowerCase(); return (t === 'password' || a.includes('one-time-code') || a.includes('current-password') || a.includes('new-password')) ? 'secret' : 'plain'; })()";

/// The page's visible text.
pub const TEXT_JS: &str = "document.body ? document.body.innerText : ''";
/// Whether the document has finished loading.
pub const READY_JS: &str = "document.readyState";
/// Whether Chrome is painting the page: "hidden" in a background tab or a
/// minimised (or fully covered) window. A pointer move waits for a frame,
/// so one sent there waits out Chrome's 5 s input timeout.
pub const VISIBILITY_JS: &str = "document.visibilityState";

/// One scroll step of the page itself, by direction. A wheel event waits
/// for the page to paint, which a window Chrome thinks is hidden (behind
/// others, on another Space) never does; scrolling the document doesn't.
pub const SCROLL_UP_JS: &str = "window.scrollBy(0, -120)";
pub const SCROLL_DOWN_JS: &str = "window.scrollBy(0, 120)";
pub const SCROLL_LEFT_JS: &str = "window.scrollBy(-120, 0)";
pub const SCROLL_RIGHT_JS: &str = "window.scrollBy(120, 0)";

/// The step for a direction.
pub fn scroll_step_js(direction: &str) -> Option<&'static str> {
    Some(match direction {
        "up" => SCROLL_UP_JS,
        "down" => SCROLL_DOWN_JS,
        "left" => SCROLL_LEFT_JS,
        "right" => SCROLL_RIGHT_JS,
        _ => return None,
    })
}

/// Scroll the box a node is in: the node itself or its nearest ancestor that
/// scrolls that way (through shadow roots), by `dx`, `dy` CSS pixels, at
/// once (never smooth: a page Chrome isn't painting never animates). Says
/// `moved`, `end` (it scrolls, but is already at that end) or `none`
/// (nothing around the node scrolls that way).
///
/// Run on the node with `Runtime.callFunctionOn`, never a wheel: a wheel
/// event waits for a frame, and a tab Chrome isn't painting (a background
/// tab, an unfocused window behind others, a minimised one) never makes
/// one, so the wheel waited out the whole 20 s and left the tab's input
/// queue stuck behind it.
pub const SCROLL_WITHIN_FN: &str = "function (dx, dy) { let e = this && this.nodeType === 1 ? this : this && this.parentElement; for (let i = 0; e && i < 64; i++) { if (e.nodeType === 1 && e !== document.body && e !== document.documentElement) { const s = getComputedStyle(e); const y = dy !== 0 && /(auto|scroll|overlay)/.test(s.overflowY) && e.scrollHeight > e.clientHeight; const x = dx !== 0 && /(auto|scroll|overlay)/.test(s.overflowX) && e.scrollWidth > e.clientWidth; if (x || y) { const t = e.scrollTop, l = e.scrollLeft; e.scrollBy({ left: dx, top: dy, behavior: 'instant' }); return e.scrollTop !== t || e.scrollLeft !== l ? 'moved' : 'end'; } } const r = e.getRootNode && e.getRootNode(); e = e.parentElement || (r && r.host) || null; } return 'none'; }";

/// Collects one piece of a picture's base64 on the page, for
/// [`ATTACH_FILE_FN`]: a message to the extension carries at most 1 MB, so
/// a picture goes over in pieces. Arguments: an id, the piece's index and
/// the piece.
pub const ATTACH_CHUNK_FN: &str = "function (id, i, part) { const k = '__mogbotAttach'; const s = window[k] || (window[k] = {}); if (i === 0) s[id] = []; if (!s[id]) return -1; s[id][i] = part; return s[id].length; }";

/// Hands the collected picture to the page as a file, for sites that ignore
/// a pasted picture (LinkedIn): onto the page's picture `input[type=file]`
/// (the node itself when it is one, else the first that takes images, open
/// shadow roots included) with a change event; else, with `mayDrop`, dropped
/// on the node. Returns 'input', 'drop', 'none' or 'lost'.
pub const ATTACH_FILE_FN: &str = "function (id, name, type, mayDrop) { const s = window['__mogbotAttach'] || {}; const parts = s[id]; delete s[id]; if (!parts) return 'lost'; const b = atob(parts.join('')); const bytes = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type: type })); const ext = '.' + type.split('/')[1]; const fits = (e) => { const a = (e.accept || '').toLowerCase(); return !e.disabled && (a === '' || a.includes('image') || a.includes(type) || a.includes(ext)); }; const me = this && this.nodeType === 1 ? this : null; const all = []; const walk = (root) => { for (const e of root.querySelectorAll('input[type=file]')) all.push(e); for (const h of root.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot); }; if (me && me.tagName === 'INPUT' && (me.type || '').toLowerCase() === 'file') all.push(me); else walk(document); const input = all.find((e) => fits(e) && (e.accept || '') !== '') || all.find(fits); if (input) { input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); return 'input'; } if (!mayDrop || !me) return 'none'; for (const t of ['dragenter', 'dragover', 'drop']) me.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt })); return 'drop'; }";

/// The largest piece of base64 sent in one call (under the extension's 1 MB
/// message cap, with room for the envelope).
pub const ATTACH_CHUNK: usize = 512 * 1024;

/// Picks an option of a native `<select>`, as choosing it would: the node is
/// the select (or something holding one), or one of its options. `want` is
/// the option's text or value (exact, any case; else the one option whose
/// text holds it). Set through the element's own `selectedIndex` setter,
/// then `input` and `change` bubble, which is what React (and every other
/// framework) listens to. A click can't do this: a native select opens
/// Chrome's own menu, outside the page, which no page event reaches.
/// Answers `{ r: 'selected', text }`, `{ r: 'options', list }` (nothing
/// matched, or nothing asked), `{ r: 'notselect' }`, `{ r: 'disabled' }`.
pub const SELECT_FN: &str = "function (want) { let e = this && this.nodeType === 1 ? this : null; let opt = null; if (e && e.tagName === 'OPTION') { opt = e; e = e.closest('select'); } else if (e && e.tagName !== 'SELECT' && e.querySelector) { const inner = e.querySelector('select'); if (inner) e = inner; } if (!e || e.tagName !== 'SELECT') return { r: 'notselect' }; const n = (s) => String(s == null ? '' : s).trim().toLowerCase().split(' ').filter(Boolean).join(' '); const all = Array.from(e.options); const list = all.slice(0, 80).map((o) => (o.label || o.text || '').trim()); if (e.disabled) return { r: 'disabled', list: list }; const w = n(want); if (!opt && w) opt = all.find((o) => n(o.label || o.text) === w) || all.find((o) => n(o.value) === w) || null; if (!opt && w) { const some = all.filter((o) => n(o.label || o.text).includes(w)); if (some.length === 1) opt = some[0]; } if (!opt) return { r: 'options', list: list }; if (opt.disabled) return { r: 'disabled', list: list }; e.focus(); if (e.multiple) opt.selected = true; else Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(e, opt.index); e.dispatchEvent(new Event('input', { bubbles: true, composed: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return { r: 'selected', text: (opt.label || opt.text || '').trim() }; }";

/// Hands the collected file (any type, [`ATTACH_CHUNK_FN`]'s pieces) to the
/// file input nearest the node: the node itself or its label's control, else
/// the first that takes this type inside the node, then inside each ancestor
/// in turn (12 up, through shadow roots), so a form with three image fields
/// gets it in the one the ref is in; else the page's only one that takes it.
/// Hidden inputs behind a drop zone count. Set with `input` and `change`
/// events; else, with `mayDrop`, dropped on the node. Returns 'input',
/// 'drop', 'accept' (file inputs there, none taking this type), 'none' or
/// 'lost'.
pub const UPLOAD_FILE_FN: &str = "function (id, name, type, mayDrop) { const s = window['__mogbotAttach'] || {}; const parts = s[id]; delete s[id]; if (!parts) return 'lost'; const b = atob(parts.join('')); const bytes = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([bytes], name, { type: type })); const lower = name.toLowerCase(); const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : ''; let saw = false; const fits = (e) => { saw = true; if (e.disabled) return false; const a = (e.accept || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean); return a.length === 0 || a.some((x) => x === type || x === ext || (x.endsWith('/*') && type.startsWith(x.slice(0, -1)))); }; const isFile = (e) => !!e && e.nodeType === 1 && e.tagName === 'INPUT' && (e.type || '').toLowerCase() === 'file'; const within = (root) => { const out = []; const walk = (r) => { for (const e of r.querySelectorAll('input[type=file]')) out.push(e); for (const h of r.querySelectorAll('*')) if (h.shadowRoot) walk(h.shadowRoot); }; if (root.shadowRoot) walk(root.shadowRoot); if (root.querySelectorAll) walk(root); return out; }; const me = this && this.nodeType === 1 ? this : null; let input = null; if (isFile(me)) { if (fits(me)) input = me; } else if (me && isFile(me.control)) { if (fits(me.control)) input = me.control; } if (!input && me && !isFile(me)) { for (let e = me, i = 0; e && i < 12 && !input; i++) { input = within(e).find(fits) || null; const r = e.getRootNode && e.getRootNode(); e = e.parentElement || (r && r.host) || null; } } if (!input && !isFile(me)) { const all = within(document).filter(fits); if (all.length === 1) input = all[0]; } if (input) { input.files = dt.files; input.dispatchEvent(new Event('input', { bubbles: true, composed: true })); input.dispatchEvent(new Event('change', { bubbles: true, composed: true })); return 'input'; } if (mayDrop && me && !isFile(me)) { for (const t of ['dragenter', 'dragover', 'drop']) me.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt })); return 'drop'; } return saw ? 'accept' : 'none'; }";

/// Every function the app calls on a page's node (`Runtime.callFunctionOn`).
/// The extension holds a copy and refuses anything else, and checks each
/// one's arguments (numbers only, except the attach, upload and select
/// functions' own).
pub const FUNCTIONS: &[&str] = &[
    SCROLL_WITHIN_FN,
    ATTACH_CHUNK_FN,
    ATTACH_FILE_FN,
    SELECT_FN,
    UPLOAD_FILE_FN,
];

/// Whether Enter in the focused field can only add what was typed (a tag, a
/// list item) and can't send: a one-line text input (followed through open
/// shadow roots) that isn't in a form Enter would submit (one with a submit
/// button, or with no other text field: the browser's own implicit
/// submission). Answers 'ok', or why not: 'form', 'multiline' (a textarea),
/// 'rich' (an editor: where messages are written), 'frame', 'other', 'none'.
/// A page's own key handler can still do anything; the label check
/// (`browser_gate`) is the other half.
pub const ENTER_SAFE_JS: &str = "(() => { let e = document.activeElement; for (let i = 0; e && e.shadowRoot && e.shadowRoot.activeElement && i < 32; i++) e = e.shadowRoot.activeElement; if (!e || e === document.body) return 'none'; const tag = (e.tagName || '').toUpperCase(); if (tag === 'IFRAME' || tag === 'FRAME') return 'frame'; if (e.isContentEditable) return 'rich'; if (tag === 'TEXTAREA') return 'multiline'; if (tag !== 'INPUT') return 'other'; const t = (e.type || '').toLowerCase(); if (!['text', 'search', 'email', 'url', 'tel'].includes(t)) return 'other'; const f = e.form; if (!f) return 'ok'; const els = Array.from(f.elements); if (els.some((x) => (x.tagName === 'BUTTON' && x.type === 'submit') || (x.tagName === 'INPUT' && (x.type === 'submit' || x.type === 'image')))) return 'form'; const blocking = ['text', 'search', 'email', 'url', 'tel', 'password', 'date', 'datetime-local', 'month', 'week', 'time', 'number']; return els.filter((x) => x.tagName === 'INPUT' && blocking.includes((x.type || '').toLowerCase())).length > 1 ? 'ok' : 'form'; })()";

/// What [`PageCdp::select_option`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Selected {
    /// Chosen: the option's text.
    Chosen(String),
    /// Nothing matched (or nothing was asked): the options there are.
    Options(Vec<String>),
    /// The select, or that option, is disabled.
    Disabled,
    /// Not a native select: a custom list, opened by clicking it.
    NotSelect,
}

/// What a node is, for a click: Chrome's node name (`SELECT`, `OPTION`).
pub fn node_name_of(described: &Value) -> String {
    described["node"]["nodeName"]
        .as_str()
        .unwrap_or("")
        .to_ascii_uppercase()
}

/// What [`PageCdp::attach_file`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Attached {
    /// Set on the page's file input.
    Input,
    /// Dropped on the node.
    Dropped,
    /// Nothing on the page takes a file there.
    Nothing,
}

/// What [`PageCdp::upload_file`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Uploaded {
    /// Set on the nearest file input.
    Input,
    /// Dropped on the node.
    Dropped,
    /// File inputs there, none taking this type.
    WrongType,
    /// Nothing there takes a file.
    Nothing,
}

/// What [`PageCdp::scroll_within`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scrolled {
    /// The box around the node moved.
    Moved,
    /// It scrolls, but is already at that end.
    AtEnd,
    /// Nothing around the node scrolls that way.
    Nothing,
}

/// Every expression the app evaluates in a page. The extension holds a copy
/// and refuses anything else (`chrome-extension/src/cdp.js`).
pub const EXPRESSIONS: &[&str] = &[
    FOCUSED_FIELD_JS,
    ENTER_SAFE_JS,
    TEXT_JS,
    READY_JS,
    VISIBILITY_JS,
    SCROLL_UP_JS,
    SCROLL_DOWN_JS,
    SCROLL_LEFT_JS,
    SCROLL_RIGHT_JS,
];

/// Every CDP method the page logic sends. The extension relays these and
/// nothing else.
pub const METHODS: &[&str] = &[
    "Accessibility.getFullAXTree",
    "DOM.describeNode",
    "DOM.getBoxModel",
    "DOM.resolveNode",
    "DOM.scrollIntoViewIfNeeded",
    "Input.dispatchKeyEvent",
    "Input.dispatchMouseEvent",
    "Input.insertText",
    "Page.captureScreenshot",
    "Page.getLayoutMetrics",
    "Page.getNavigationHistory",
    "Page.navigate",
    "Page.navigateToHistoryEntry",
    "Runtime.callFunctionOn",
    "Runtime.evaluate",
];

/// The roles a click by position may be named by.
const POINT_ROLES: &[&str] = &[
    "button",
    "link",
    "radio",
    "checkbox",
    "switch",
    "tab",
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "option",
    "combobox",
    "textbox",
    "searchbox",
    "listbox",
    "slider",
    "spinbutton",
    "treeitem",
];

/// Controls looked at for one click by position.
const MAX_POINT_LOOKUPS: usize = 400;

/// Which is the smallest box (a CDP quad) holding the point. Pure.
pub fn smallest_under(boxes: &[(String, Vec<f64>)], x: f64, y: f64) -> Option<usize> {
    // Only controls: a dialog or group holding the point says nothing about
    // an unlabelled button inside it, which stays unknown.
    super::axtree::index_under(boxes, x, y, |label| {
        let role = label.split_whitespace().next().unwrap_or("");
        POINT_ROLES.contains(&role)
    })
}

/// The most elements measured, and the longest spent, naming what is under
/// a click by position ([`PageCdp::text_at`]): it runs only when a card is
/// about to be shown, and a card isn't worth a long wait.
pub const POINT_TEXT_MAX: usize = 1500;
pub const POINT_TEXT_BUDGET: Duration = Duration::from_secs(4);

/// The viewport used when the page doesn't say.
pub const FALLBACK_VIEWPORT: (f64, f64) = (1280.0, 860.0);

/// One page, reached over some CDP transport. Implementors provide [`cdp`];
/// everything else is the shared page logic.
///
/// [`cdp`]: PageCdp::cdp
pub trait PageCdp {
    /// Send one CDP command to this page and wait for its answer.
    fn cdp(&self, method: &str, params: Value) -> Result<Value, String>;

    /// Go to `url` (or "back"/"forward"), then wait for it to settle.
    fn navigate(&self, url: &str) -> Result<(), String> {
        match url.trim() {
            "back" | "forward" => {
                let h = self.cdp("Page.getNavigationHistory", json!({}))?;
                let at = h["currentIndex"].as_i64().unwrap_or(0);
                let entries = h["entries"].as_array().cloned().unwrap_or_default();
                let to = if url.trim() == "back" { at - 1 } else { at + 1 };
                let entry = usize::try_from(to)
                    .ok()
                    .and_then(|i| entries.get(i))
                    .ok_or("There's no page to go to that way.")?;
                self.cdp(
                    "Page.navigateToHistoryEntry",
                    json!({ "entryId": entry["id"] }),
                )?;
            }
            u => {
                let r = self.cdp("Page.navigate", json!({ "url": u }))?;
                if let Some(e) = r["errorText"].as_str().filter(|e| !e.is_empty()) {
                    return Err(format!("The page didn't load ({e})."));
                }
            }
        }
        self.settle(Duration::from_secs(15));
        Ok(())
    }

    /// Wait until the document has loaded (or `max` passes).
    fn settle(&self, max: Duration) {
        let end = Instant::now() + max;
        std::thread::sleep(Duration::from_millis(150));
        while Instant::now() < end {
            let ready = self
                .eval(READY_JS)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string));
            if ready.as_deref() == Some("complete") {
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    /// One of the app's own [`EXPRESSIONS`] in the page, its value returned.
    fn eval(&self, expression: &str) -> Result<Value, String> {
        let r = self.cdp(
            "Runtime.evaluate",
            json!({ "expression": expression, "returnByValue": true, "silent": true }),
        )?;
        if r.get("exceptionDetails").is_some() {
            return Err("The page didn't answer.".into());
        }
        Ok(r["result"]["value"].clone())
    }

    /// The page's visible text, cut at `max` characters.
    fn text(&self, max: usize) -> String {
        let t = self
            .eval(TEXT_JS)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_default();
        cut(t, max)
    }

    /// What the focused field is, followed into shadow roots and same-origin
    /// frames. Focus in a frame the page can't see into (another site's), or
    /// a check that didn't answer, is [`Focus::Unknown`]: never typed into.
    fn focused_field(&self) -> Focus {
        Focus::from_answer(self.eval(FOCUSED_FIELD_JS))
    }

    fn ax_nodes(&self) -> Result<Vec<Value>, String> {
        let r = self.cdp("Accessibility.getFullAXTree", json!({}))?;
        Ok(r["nodes"].as_array().cloned().unwrap_or_default())
    }

    /// What the page shows under a point (CSS pixels) that is no control:
    /// the words of the smallest element there (`text "Field 12"`, `cell
    /// "Field 12"`), for a card about a click by position. `None` when
    /// nothing with words is there, or when the page has more such elements
    /// than can be measured in [`POINT_TEXT_BUDGET`] (a part of the page
    /// can't name the smallest thing under the point, so nothing is said).
    /// Only the main frame's tree is read: a point inside another frame
    /// finds nothing.
    fn text_at(&self, x: f64, y: f64) -> Option<String> {
        let worded = super::axtree::worded(&self.ax_nodes().ok()?);
        if worded.len() > POINT_TEXT_MAX {
            return None;
        }
        let end = Instant::now() + POINT_TEXT_BUDGET;
        let mut boxes: Vec<(String, Vec<f64>)> = Vec::new();
        for (id, label) in worded {
            if Instant::now() > end {
                return None;
            }
            let Ok(bm) = self.cdp("DOM.getBoxModel", json!({ "backendNodeId": id })) else {
                continue;
            };
            if let Some(q) = bm["model"]["border"].as_array() {
                boxes.push((label, q.iter().filter_map(Value::as_f64).collect()));
            }
        }
        super::axtree::under_point(&boxes, x, y, |_| true)
    }

    /// The control under a point (CSS pixels): the smallest one there, read
    /// from the page's controls and their boxes. `None` when nothing that
    /// can be named is.
    fn control_at(&self, x: f64, y: f64) -> Option<super::axtree::RefTarget> {
        let mut found = super::axtree::controls(&self.ax_nodes().ok()?);
        // Some of them can't say which is the smallest.
        if found.len() > MAX_POINT_LOOKUPS {
            return None;
        }
        let boxes: Vec<(String, Vec<f64>)> = found
            .iter()
            .map(|t| {
                let quad = self
                    .cdp(
                        "DOM.getBoxModel",
                        json!({ "backendNodeId": t.backend_node_id }),
                    )
                    .ok()
                    .and_then(|bm| {
                        let q = bm["model"]["border"].as_array()?;
                        Some(q.iter().filter_map(Value::as_f64).collect())
                    });
                (t.label.clone(), quad.unwrap_or_default())
            })
            .collect();
        smallest_under(&boxes, x, y).map(|i| found.swap_remove(i))
    }

    /// The centre of a node, scrolled into view, in CSS pixels.
    fn center_of(&self, backend_node_id: i64) -> Result<(f64, f64), String> {
        let _ = self.cdp(
            "DOM.scrollIntoViewIfNeeded",
            json!({ "backendNodeId": backend_node_id }),
        );
        let bm = self
            .cdp(
                "DOM.getBoxModel",
                json!({ "backendNodeId": backend_node_id }),
            )
            .map_err(|_| "That control isn't on the page any more. Read the page again.")?;
        quad_center(&bm["model"]["content"])
            .ok_or_else(|| "That control has no size on the page.".into())
    }

    /// The node is a password (or one-time code) input, or couldn't be
    /// described: either way nothing is typed into it.
    fn node_is_secret(&self, backend_node_id: i64) -> bool {
        match self.cdp(
            "DOM.describeNode",
            json!({ "backendNodeId": backend_node_id }),
        ) {
            Ok(d) => attrs_are_secret(&d["node"]["attributes"]),
            Err(_) => true,
        }
    }

    /// A real click: move, press, release.
    fn click(&self, x: f64, y: f64) -> Result<(), String> {
        self.cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": x, "y": y }),
        )?;
        self.press_at(x, y)
    }

    /// Whether Chrome is painting the page ([`VISIBILITY_JS`]). No answer
    /// counts as painted: the caller then does what it always did.
    fn painted(&self) -> bool {
        self.eval(VISIBILITY_JS)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .is_none_or(|v| v != "hidden")
    }

    /// Press and release at a point, with no move first: for a page Chrome
    /// isn't painting, where a move waits for a frame that never comes (a
    /// press carries its own position, so the click lands the same).
    fn press_at(&self, x: f64, y: f64) -> Result<(), String> {
        for t in ["mousePressed", "mouseReleased"] {
            self.cdp(
                "Input.dispatchMouseEvent",
                json!({ "type": t, "x": x, "y": y, "button": "left", "clickCount": 1 }),
            )?;
        }
        Ok(())
    }

    /// Chrome's name for a node (`SELECT`, `OPTION`, `INPUT`); empty when it
    /// can't be described.
    fn node_name(&self, backend_node_id: i64) -> String {
        self.cdp(
            "DOM.describeNode",
            json!({ "backendNodeId": backend_node_id }),
        )
        .map(|d| node_name_of(&d))
        .unwrap_or_default()
    }

    /// A handle on a node for `Runtime.callFunctionOn`.
    fn object_of(&self, backend_node_id: i64) -> Result<String, String> {
        let gone = "That control isn't on the page any more. Read the page again.";
        let node = self
            .cdp(
                "DOM.resolveNode",
                json!({ "backendNodeId": backend_node_id }),
            )
            .map_err(|_| gone.to_string())?;
        node["object"]["objectId"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| gone.to_string())
    }

    /// One of the app's own [`FUNCTIONS`] on a node, its value returned.
    fn call_on(&self, object: &str, function: &str, args: Value) -> Result<Value, String> {
        let r = self.cdp(
            "Runtime.callFunctionOn",
            json!({
                "objectId": object,
                "functionDeclaration": function,
                "arguments": args,
                "returnByValue": true,
                "silent": true,
            }),
        )?;
        if r.get("exceptionDetails").is_some() {
            return Err("The page didn't answer.".into());
        }
        Ok(r["result"]["value"].clone())
    }

    /// Choose an option of the native `<select>` at a node ([`SELECT_FN`]).
    fn select_option(&self, backend_node_id: i64, want: &str) -> Result<Selected, String> {
        let object = self.object_of(backend_node_id)?;
        let v = self.call_on(&object, SELECT_FN, json!([{ "value": want }]))?;
        let list = || {
            v["list"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };
        Ok(match v["r"].as_str() {
            Some("selected") => Selected::Chosen(v["text"].as_str().unwrap_or("").to_string()),
            Some("options") => Selected::Options(list()),
            Some("disabled") => Selected::Disabled,
            Some("notselect") => Selected::NotSelect,
            _ => return Err("The page didn't answer.".into()),
        })
    }

    /// Whether Enter in the focused field can only add what was typed
    /// ([`ENTER_SAFE_JS`]): `Ok(())`, or why not.
    fn enter_safe(&self) -> Result<(), String> {
        match self.eval(ENTER_SAFE_JS)?.as_str() {
            Some("ok") => Ok(()),
            Some(why) => Err(why.to_string()),
            None => Err("unknown".into()),
        }
    }

    /// Send `bytes` to the page in pieces ([`ATTACH_CHUNK_FN`]), kept under
    /// an id the file functions take.
    fn send_pieces(&self, object: &str, bytes: &[u8]) -> Result<String, String> {
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let id = format!(
            "a{:x}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        // base64 is ASCII, so byte offsets are char boundaries.
        let pieces: Vec<&str> = if b64.is_empty() {
            vec![""]
        } else {
            b64.as_bytes()
                .chunks(ATTACH_CHUNK)
                .map(|c| std::str::from_utf8(c).unwrap_or(""))
                .collect()
        };
        for (i, piece) in pieces.iter().enumerate() {
            let got = self
                .call_on(
                    object,
                    ATTACH_CHUNK_FN,
                    json!([{ "value": id }, { "value": i }, { "value": piece }]),
                )
                .map_err(|e| {
                    if e == "The page didn't answer." {
                        "The page didn't take the file.".to_string()
                    } else {
                        e
                    }
                })?;
            if got.as_i64() != Some(i as i64 + 1) {
                return Err("The page didn't take the file.".into());
            }
        }
        Ok(id)
    }

    /// Give the page `bytes` as a file named `name`, of any type, at the file
    /// input nearest the node ([`UPLOAD_FILE_FN`]), else dropped on it.
    fn upload_file(
        &self,
        backend_node_id: i64,
        bytes: &[u8],
        name: &str,
        mime: &str,
    ) -> Result<Uploaded, String> {
        let object = self.object_of(backend_node_id)?;
        let id = self.send_pieces(&object, bytes)?;
        let got = self.call_on(
            &object,
            UPLOAD_FILE_FN,
            json!([
                { "value": id },
                { "value": name },
                { "value": mime },
                { "value": 1 },
            ]),
        )?;
        match got.as_str() {
            Some("input") => Ok(Uploaded::Input),
            Some("drop") => Ok(Uploaded::Dropped),
            Some("accept") => Ok(Uploaded::WrongType),
            Some("none") => Ok(Uploaded::Nothing),
            _ => Err("The page didn't take the file.".into()),
        }
    }

    /// The pointer over a point, nothing pressed.
    fn hover(&self, x: f64, y: f64) -> Result<(), String> {
        self.cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseMoved", "x": x, "y": y }),
        )
        .map(|_| ())
    }

    /// Text at the focused field, as typing would put it there.
    fn insert_text(&self, text: &str) -> Result<(), String> {
        self.cdp("Input.insertText", json!({ "text": text }))
            .map(|_| ())
    }

    /// Paste what's on the clipboard where the cursor is, as ⌘V would:
    /// Chrome's own paste command, so a page gets a real paste event with
    /// the clipboard's files (an image a site's composer attaches).
    fn paste(&self) -> Result<(), String> {
        let ev = |t: &str| {
            json!({
                "type": t, "key": "v", "code": "KeyV", "modifiers": 4,
                "windowsVirtualKeyCode": 86, "nativeVirtualKeyCode": 86,
            })
        };
        let mut down = ev("keyDown");
        down["commands"] = json!(["paste"]);
        self.cdp("Input.dispatchKeyEvent", down)?;
        self.cdp("Input.dispatchKeyEvent", ev("keyUp"))?;
        Ok(())
    }

    fn key(&self, key: Key) -> Result<(), String> {
        let (down, up) = key.events();
        self.cdp("Input.dispatchKeyEvent", down)?;
        self.cdp("Input.dispatchKeyEvent", up)?;
        Ok(())
    }

    /// Scroll the box `backend_node_id` is in by `dx`, `dy` CSS pixels
    /// ([`SCROLL_WITHIN_FN`]): works whether or not Chrome paints the tab.
    fn scroll_within(&self, backend_node_id: i64, dx: f64, dy: f64) -> Result<Scrolled, String> {
        let gone = "That control isn't on the page any more. Read the page again.";
        let node = self
            .cdp(
                "DOM.resolveNode",
                json!({ "backendNodeId": backend_node_id }),
            )
            .map_err(|_| gone.to_string())?;
        let object = node["object"]["objectId"]
            .as_str()
            .ok_or_else(|| gone.to_string())?
            .to_string();
        let r = self.cdp(
            "Runtime.callFunctionOn",
            json!({
                "objectId": object,
                "functionDeclaration": SCROLL_WITHIN_FN,
                "arguments": [{ "value": dx }, { "value": dy }],
                "returnByValue": true,
                "silent": true,
            }),
        )?;
        if r.get("exceptionDetails").is_some() {
            return Err("The page didn't answer.".into());
        }
        Ok(match r["result"]["value"].as_str() {
            Some("moved") => Scrolled::Moved,
            Some("end") => Scrolled::AtEnd,
            _ => Scrolled::Nothing,
        })
    }

    /// Give the page `bytes` as a file named `name` ([`ATTACH_FILE_FN`]),
    /// starting from the node `backend_node_id`. An extension too old to
    /// know the attach functions refuses the first call: that error comes
    /// back as it is, so the caller can paste instead.
    fn attach_file(
        &self,
        backend_node_id: i64,
        bytes: &[u8],
        name: &str,
        mime: &str,
        may_drop: bool,
    ) -> Result<Attached, String> {
        use base64::Engine as _;
        let gone = "That control isn't on the page any more. Read the page again.";
        let node = self
            .cdp(
                "DOM.resolveNode",
                json!({ "backendNodeId": backend_node_id }),
            )
            .map_err(|_| gone.to_string())?;
        let object = node["object"]["objectId"]
            .as_str()
            .ok_or_else(|| gone.to_string())?
            .to_string();
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let id = format!(
            "a{:x}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        let call = |f: &str, args: Value| {
            let r = self.cdp(
                "Runtime.callFunctionOn",
                json!({
                    "objectId": object,
                    "functionDeclaration": f,
                    "arguments": args,
                    "returnByValue": true,
                    "silent": true,
                }),
            )?;
            if r.get("exceptionDetails").is_some() {
                return Err("The page didn't take the picture.".to_string());
            }
            Ok(r["result"]["value"].clone())
        };
        // base64 is ASCII, so byte offsets are char boundaries.
        let pieces: Vec<&str> = if b64.is_empty() {
            vec![""]
        } else {
            b64.as_bytes()
                .chunks(ATTACH_CHUNK)
                .map(|c| std::str::from_utf8(c).unwrap_or(""))
                .collect()
        };
        for (i, piece) in pieces.iter().enumerate() {
            let got = call(
                ATTACH_CHUNK_FN,
                json!([{ "value": id }, { "value": i }, { "value": piece }]),
            )?;
            if got.as_i64() != Some(i as i64 + 1) {
                return Err("The page didn't take the picture.".into());
            }
        }
        let got = call(
            ATTACH_FILE_FN,
            json!([
                { "value": id },
                { "value": name },
                { "value": mime },
                { "value": if may_drop { 1 } else { 0 } },
            ]),
        )?;
        match got.as_str() {
            Some("input") => Ok(Attached::Input),
            Some("drop") => Ok(Attached::Dropped),
            Some("none") => Ok(Attached::Nothing),
            _ => Err("The page didn't take the picture.".into()),
        }
    }

    fn wheel(&self, x: f64, y: f64, dx: f64, dy: f64) -> Result<(), String> {
        self.cdp(
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy }),
        )
        .map(|_| ())
    }

    /// The viewport's size in CSS pixels.
    fn viewport(&self) -> (f64, f64) {
        self.cdp("Page.getLayoutMetrics", json!({}))
            .ok()
            .and_then(|m| {
                let v = m.get("cssLayoutViewport")?;
                Some((v["clientWidth"].as_f64()?, v["clientHeight"].as_f64()?))
            })
            .unwrap_or(FALLBACK_VIEWPORT)
    }

    /// A JPEG of the viewport, at CSS-pixel size (so a point on it is a
    /// point `click` takes).
    fn screenshot(&self) -> Result<(Vec<u8>, u32, u32), String> {
        let (cw, ch) = self.viewport();
        let r = self.cdp(
            "Page.captureScreenshot",
            json!({ "format": "jpeg", "quality": 70, "optimizeForSpeed": true }),
        )?;
        use base64::Engine as _;
        let raw = base64::engine::general_purpose::STANDARD
            .decode(r["data"].as_str().unwrap_or(""))
            .map_err(|e| e.to_string())?;
        to_css_jpeg(&raw, cw, ch)
    }
}

/// `t`, cut at `max` characters with a note saying so.
pub fn cut(t: String, max: usize) -> String {
    if t.chars().count() > max {
        t.chars().take(max).collect::<String>() + "\n… (cut)"
    } else {
        t
    }
}

/// The centre of a CDP quad (`[x1,y1,…,x4,y4]`).
pub fn quad_center(quad: &Value) -> Option<(f64, f64)> {
    let q: Vec<f64> = quad
        .as_array()
        .map(|a| a.iter().filter_map(Value::as_f64).collect())
        .unwrap_or_default();
    (q.len() == 8).then(|| {
        (
            (q[0] + q[2] + q[4] + q[6]) / 4.0,
            (q[1] + q[3] + q[5] + q[7]) / 4.0,
        )
    })
}

/// A described node's flat `[name, value, …]` attributes name a password or
/// one-time-code input.
pub fn attrs_are_secret(attributes: &Value) -> bool {
    let attrs: Vec<String> = attributes
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_ascii_lowercase()))
                .collect()
        })
        .unwrap_or_default();
    attrs.chunks(2).any(|kv| match kv {
        [k, v] => {
            (k == "type" && v == "password")
                || (k == "autocomplete" && (v.contains("password") || v.contains("one-time-code")))
        }
        _ => false,
    })
}

/// A screenshot scaled down to the viewport's CSS size, as JPEG.
pub fn to_css_jpeg(raw: &[u8], cw: f64, ch: f64) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::load_from_memory(raw).map_err(|e| e.to_string())?;
    let (w, h) = (cw.round().max(1.0) as u32, ch.round().max(1.0) as u32);
    let img = if img.width() > w {
        img.resize_exact(w, h, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 70)
        .encode_image(&rgb)
        .map_err(|e| e.to_string())?;
    Ok((out, rgb.width(), rgb.height()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// Answers from a script and records what was sent.
    struct Fake {
        sent: RefCell<Vec<(String, Value)>>,
        answer: fn(&str, &Value) -> Result<Value, String>,
    }

    impl PageCdp for Fake {
        fn cdp(&self, method: &str, params: Value) -> Result<Value, String> {
            self.sent.borrow_mut().push((method.into(), params.clone()));
            (self.answer)(method, &params)
        }
    }

    fn fake(answer: fn(&str, &Value) -> Result<Value, String>) -> Fake {
        Fake {
            sent: RefCell::new(Vec::new()),
            answer,
        }
    }

    #[test]
    fn every_method_sent_is_on_the_list() {
        let f = fake(|m, _| {
            Ok(match m {
                "DOM.getBoxModel" => json!({ "model": { "content": [0,0, 10,0, 10,10, 0,10] } }),
                "Runtime.evaluate" => json!({ "result": { "value": "complete" } }),
                _ => json!({}),
            })
        });
        let _ = f.center_of(4);
        let _ = f.click(1.0, 2.0);
        let _ = f.hover(1.0, 2.0);
        let _ = f.key(Key::Enter);
        let _ = f.insert_text("hi");
        let _ = f.wheel(1.0, 1.0, 0.0, 120.0);
        let _ = f.scroll_within(5, 0.0, 120.0);
        let _ = f.viewport();
        let _ = f.text(10);
        let _ = f.focused_field();
        let _ = f.node_is_secret(3);
        let _ = f.ax_nodes();
        let _ = f.navigate("https://example.com/");
        let _ = f.screenshot();
        for (m, p) in f.sent.borrow().iter() {
            assert!(METHODS.contains(&m.as_str()), "{m} isn't allow-listed");
            if m == "Runtime.evaluate" {
                let e = p["expression"].as_str().unwrap();
                assert!(EXPRESSIONS.contains(&e), "an unlisted expression: {e}");
            }
            if m == "Runtime.callFunctionOn" {
                let d = p["functionDeclaration"].as_str().unwrap();
                assert!(FUNCTIONS.contains(&d), "an unlisted function: {d}");
                assert!(p["arguments"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|a| a["value"].is_number()));
            }
        }
    }

    #[test]
    fn scrolling_inside_a_control_is_a_script_on_the_node_never_a_wheel() {
        let f = fake(|m, _| {
            Ok(match m {
                "DOM.resolveNode" => json!({ "object": { "objectId": "obj-1" } }),
                "Runtime.callFunctionOn" => json!({ "result": { "value": "moved" } }),
                _ => json!({}),
            })
        });
        assert_eq!(f.scroll_within(9, 0.0, 120.0).unwrap(), Scrolled::Moved);
        let sent = f.sent.borrow();
        assert!(sent.iter().all(|(m, _)| m != "Input.dispatchMouseEvent"));
        assert_eq!(sent[0].1["backendNodeId"], 9);
        assert_eq!(sent[1].1["objectId"], "obj-1");
        assert_eq!(sent[1].1["arguments"][1]["value"], 120.0);
        drop(sent);
        let f = fake(|m, _| {
            Ok(match m {
                "DOM.resolveNode" => json!({ "object": { "objectId": "o" } }),
                _ => json!({ "result": { "value": "end" } }),
            })
        });
        assert_eq!(f.scroll_within(1, 0.0, -120.0).unwrap(), Scrolled::AtEnd);
        let f = fake(|m, _| {
            Ok(match m {
                "DOM.resolveNode" => json!({ "object": { "objectId": "o" } }),
                _ => json!({ "result": { "value": "none" } }),
            })
        });
        assert_eq!(f.scroll_within(1, 0.0, 120.0).unwrap(), Scrolled::Nothing);
        let f = fake(|_, _| Err("No node with given id found".into()));
        assert!(f
            .scroll_within(1, 0.0, 120.0)
            .unwrap_err()
            .contains("Read the page again"));
        // Never smooth: a tab Chrome isn't painting never animates.
        assert!(SCROLL_WITHIN_FN.contains("behavior: 'instant'"));
    }

    #[test]
    fn a_picture_goes_over_in_pieces_then_as_a_file() {
        let f = fake(|m, p| match m {
            "DOM.resolveNode" => Ok(json!({ "object": { "objectId": "o-1" } })),
            _ if p["functionDeclaration"] == ATTACH_CHUNK_FN => Ok(
                json!({ "result": { "value": p["arguments"][1]["value"].as_i64().unwrap() + 1 } }),
            ),
            _ => Ok(json!({ "result": { "value": "input" } })),
        });
        let bytes = vec![7u8; ATTACH_CHUNK * 2];
        assert_eq!(
            f.attach_file(4, &bytes, "post.png", "image/png", true)
                .unwrap(),
            Attached::Input
        );
        let sent = f.sent.borrow();
        let calls: Vec<_> = sent
            .iter()
            .filter(|(m, _)| m == "Runtime.callFunctionOn")
            .collect();
        // base64 of 1 MB is ~1.4 MB: three pieces, then the file.
        assert_eq!(calls.len(), 4);
        assert!(calls[..3]
            .iter()
            .all(|(_, p)| p["arguments"][2]["value"].as_str().unwrap().len() <= ATTACH_CHUNK));
        let last = &calls[3].1;
        assert_eq!(last["functionDeclaration"], ATTACH_FILE_FN);
        assert_eq!(last["arguments"][1]["value"], "post.png");
        assert_eq!(last["arguments"][3]["value"], 1);
        // An extension that doesn't know the functions: its refusal comes back as is.
        let old = fake(|m, _| match m {
            "DOM.resolveNode" => Ok(json!({ "object": { "objectId": "o-1" } })),
            _ => Err("The extension refused that (only the app’s own functions run).".into()),
        });
        assert!(old
            .attach_file(4, b"x", "a.png", "image/png", true)
            .unwrap_err()
            .starts_with("The extension refused"));
        // No double quotes or backslashes: the extension's copy is the same literal.
        for f in [ATTACH_CHUNK_FN, ATTACH_FILE_FN] {
            assert!(!f.contains('"') && !f.contains('\\'));
        }
    }

    #[test]
    fn a_file_of_any_type_goes_over_in_pieces_to_the_nearest_input() {
        let f = fake(|m, p| match m {
            "DOM.resolveNode" => Ok(json!({ "object": { "objectId": "o-1" } })),
            _ if p["functionDeclaration"] == ATTACH_CHUNK_FN => Ok(
                json!({ "result": { "value": p["arguments"][1]["value"].as_i64().unwrap() + 1 } }),
            ),
            _ if p["functionDeclaration"] == UPLOAD_FILE_FN => {
                Ok(json!({ "result": { "value": "accept" } }))
            }
            _ => Ok(json!({ "result": { "value": "input" } })),
        });
        assert_eq!(
            f.upload_file(4, b"%PDF-1.7", "report.pdf", "application/pdf")
                .unwrap(),
            Uploaded::WrongType
        );
        let sent = f.sent.borrow();
        let last = &sent.last().unwrap().1;
        assert_eq!(last["functionDeclaration"], UPLOAD_FILE_FN);
        assert_eq!(last["arguments"][2]["value"], "application/pdf");
        assert_eq!(last["arguments"][3]["value"], 1);
        let old = fake(|m, _| match m {
            "DOM.resolveNode" => Ok(json!({ "object": { "objectId": "o-1" } })),
            _ => Err("The extension refused that (only the app’s own functions run).".into()),
        });
        assert!(old
            .upload_file(4, b"x", "a.pdf", "application/pdf")
            .unwrap_err()
            .starts_with("The extension refused"));
    }

    #[test]
    fn a_dropdown_answers_its_choice_or_its_options() {
        let f = fake(|m, p| match m {
            "DOM.resolveNode" => Ok(json!({ "object": { "objectId": "o-1" } })),
            _ => Ok(match p["arguments"][0]["value"].as_str() {
                Some("pub") => {
                    json!({ "result": { "value": { "r": "selected", "text": "Published" } } })
                }
                Some("") => {
                    json!({ "result": { "value": { "r": "options", "list": ["Draft", "Published"] } } })
                }
                _ => json!({ "result": { "value": { "r": "notselect" } } }),
            }),
        });
        assert_eq!(
            f.select_option(3, "pub").unwrap(),
            Selected::Chosen("Published".into())
        );
        assert_eq!(
            f.select_option(3, "").unwrap(),
            Selected::Options(vec!["Draft".into(), "Published".into()])
        );
        assert_eq!(f.select_option(3, "x").unwrap(), Selected::NotSelect);
        assert!(f
            .sent
            .borrow()
            .iter()
            .filter(|(m, _)| m == "Runtime.callFunctionOn")
            .all(|(_, p)| p["functionDeclaration"] == SELECT_FN));
        // Enter's check is one of the app's expressions, read as ok or why not.
        let e = fake(|_, p| {
            Ok(
                json!({ "result": { "value": if p["expression"] == ENTER_SAFE_JS { "form" } else { "?" } } }),
            )
        });
        assert_eq!(e.enter_safe().unwrap_err(), "form");
        // No double quotes or backslashes: the extension's copy is the same literal.
        for f in [SELECT_FN, UPLOAD_FILE_FN, ENTER_SAFE_JS] {
            assert!(!f.contains('"') && !f.contains('\\'));
        }
        assert_eq!(
            node_name_of(&json!({ "node": { "nodeName": "select" } })),
            "SELECT"
        );
    }

    #[test]
    fn centre_of_a_box() {
        let f = fake(|_, _| Ok(json!({ "model": { "content": [0,0, 10,0, 10,20, 0,20] } })));
        assert_eq!(f.center_of(1).unwrap(), (5.0, 10.0));
        let f = fake(|_, _| Ok(json!({ "model": { "content": [] } })));
        assert!(f.center_of(1).is_err());
        let f = fake(|_, _| Err("gone".into()));
        assert!(f.center_of(1).unwrap_err().contains("Read the page again"));
    }

    #[test]
    fn secrets_fail_closed() {
        let f = fake(|_, _| Ok(json!({ "node": { "attributes": ["type", "PASSWORD"] } })));
        assert!(f.node_is_secret(1));
        let f =
            fake(|_, _| Ok(json!({ "node": { "attributes": ["autocomplete", "one-time-code"] } })));
        assert!(f.node_is_secret(1));
        let f = fake(|_, _| Ok(json!({ "node": { "attributes": ["type", "text"] } })));
        assert!(!f.node_is_secret(1));
        let f = fake(|_, _| Err("no".into()));
        assert!(f.node_is_secret(1));
        let f = fake(|_, _| Err("no".into()));
        assert_eq!(f.focused_field(), Focus::Unknown);
    }

    #[test]
    fn a_failed_load_says_why() {
        let f = fake(|m, _| {
            Ok(if m == "Page.navigate" {
                json!({ "errorText": "net::ERR_NAME_NOT_RESOLVED" })
            } else {
                json!({})
            })
        });
        assert!(f
            .navigate("https://nope.invalid/")
            .unwrap_err()
            .contains("ERR_NAME"));
    }

    #[test]
    fn long_text_is_cut_and_says_so() {
        assert_eq!(cut("abc".into(), 5), "abc");
        assert!(cut("abcdef".into(), 3).starts_with("abc\n… (cut)"));
    }
}
