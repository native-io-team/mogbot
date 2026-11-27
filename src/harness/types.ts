/**
 * Harness scenario vocabulary.
 *
 * A scenario is a named set of command answers layered over `baseCommands`.
 * Values are either literal responses or functions of the invoke args, which
 * is what lets a scenario model a *changing* backend (a build that moves from
 * queued to ready over ten seconds) rather than only a frozen snapshot.
 */

export type CommandHandler = (args: Record<string, unknown>) => unknown;
/**
 * A literal response or a function of the invoke args. `unknown` already
 * subsumes the handler type, so the union is expressed as `unknown` with the
 * handler documented here and narrowed by `isHandler` at the call site.
 */
export type CommandMap = Record<string, unknown>;

/**
 * One interaction the harness performs before capturing.
 *
 * `fill` writes through React's own value setter and dispatches `input`, which
 * is what a controlled component listens for — assigning `el.value` directly
 * updates the DOM and leaves React's state (and therefore the disabled Save
 * button) untouched, which would photograph a state the app never has.
 */
export interface ScenarioStep {
  /** Click this once it exists. */
  click?: string;
  /** Right-click this once it exists, to open its context menu. */
  rightClick?: string;
  /** Point at this once it exists, e.g. to show its tooltip. */
  hover?: string;
  /** Type into this input once it exists. */
  fill?: string;
  /** Choose this value from a native select once it exists. */
  select?: string;
  /** Scroll this to the middle of its scroller once it exists, with no focus ring. */
  scroll?: string;
  /** Focus this once it exists, so a following `key` step lands on it. */
  focus?: string;
  /**
   * Paste these files (harness URLs, fetched) into this element once it
   * exists, as a clipboard paste: a screenshot pasted into the message box.
   */
  paste?: string;
  /** What `paste` pastes. */
  files?: string[];
  /**
   * Put the caret in this field once it exists, just after `value` (at the
   * end without one), as a click there would: the place a paste lands.
   */
  caret?: string;
  /** The text `fill` types. */
  value?: string;
  /**
   * Press a key at what has focus (else the window), e.g. `mod+k` for the palette (`mod` is ⌘).
   * How the per-agent palette commands are reached: they exist only with an
   * agent selected, which the default-context palette sweep never has.
   */
  key?: string;
  /**
   * Act on the first match whose text contains this, not the first match.
   * Menus gain items; "the seventh item" silently becomes a different one.
   */
  text?: string;
  /** Let this many ms of real time pass (a state that only arrives after a while). */
  wait?: number;
  /**
   * Pick this up with the pointer and hold it over `to` (pointerdown, then
   * moves, no release): a drag photographed mid-way, through the app's own
   * pointer handlers.
   */
  drag?: string;
  /** Where `drag` holds what it picked up. */
  to?: string;
}

export interface Scenario {
  /** URL slug: `?scenario=<id>`. */
  id: string;
  /** One line shown in the harness switcher and in captured screenshots. */
  title: string;
  /**
   * What a reviewer is meant to check here. Written for a human or an agent
   * reading a screenshot, so a capture run can print it as the caption.
   */
  looksRightWhen: string;
  /**
   * The app opens on Agents. A scenario about the Projects side (the
   * dashboard and what hangs off it) says so, and the harness clicks the
   * sidebar's Projects toggle first, as a person would.
   */
  startOn?: 'projects';
  /**
   * Open straight into this project's workspace instead of the dashboard.
   * Saved a whole class of brittle "click the third card" capture steps.
   */
  project?: string;
  /**
   * CSS selector clicked once the app has settled, so a scenario about a
   * popover or a modal can be captured unattended. Declared here rather than
   * scripted in the capture runner, because the scenario is the thing that
   * knows which control it is about.
   */
  openSelector?: string;
  /** Extra query string appended to the harness URL (e.g. `&chatWidth=wide`). */
  query?: string;
  /**
   * Further interaction after `openSelector`, in order, once the app has
   * settled.
   *
   * `openSelector` reaches a popover in one click, which is as far as most
   * surfaces are. A connect flow is not one of them: its modal opens from a
   * button *inside* the popover, and its interesting states (a token typed but
   * not saved, a save in flight, a provider chosen and its projects loading)
   * exist only after two or three interactions. Without this the whole flow is
   * unreachable by the harness, which is how it ended up with no coverage at
   * all.
   *
   * Each step waits for its selector to appear before acting, so a step
   * depending on the previous one's render is not a race. A step whose
   * selector never appears is logged and recorded in `window.__harness.steps`
   * — and, because the states these reach are exactly the ones a `requires`
   * selector describes, a missed step shows up as a failed capture rather
   * than as a tidy screenshot of the wrong screen.
   */
  steps?: ScenarioStep[];
  /**
   * Steps run after `command`, for a surface the command opens (a Settings
   * section) that then needs a click or a key. `steps` run before it.
   */
  afterCommand?: ScenarioStep[];

  /**
   * Capture only this element. A scenario about a popover is reviewed on the
   * popover, not on 1400px of surrounding workspace that the harness cannot
   * make realistic anyway (no dev server, no real PTY).
   */
  clipSelector?: string;
  /**
   * Capture at this window size instead of 1440×900, e.g. below the 750px
   * compact breakpoint. The capture runner emulates it before the app loads.
   */
  viewport?: { width: number; height: number };
  /**
   * `localStorage` seeded after the harness wipes storage. Use it for states
   * that only exist as a stored preference (onboarding mode, a dismissed
   * banner) rather than as backend data.
   */
  storage?: Record<string, string>;
  /**
   * Leave the Chief's phone offer unanswered. Every other capture seeds it as
   * answered ("later"): the offer shows under any Chief reply on a fresh
   * install, so without this it sat in most agents scenarios as noise.
   */
  phoneOffer?: true;
  /**
   * Draw a build with our hosted relay (`brand.json`'s `links.relay`, null
   * in this repo): sign-in screens, Settings → Account, the phone through an
   * account. Applied before the app renders (`resetStorage.ts`).
   */
  relay?: true;
  /**
   * A selector that must be present for this capture to mean anything.
   *
   * A scenario is a claim about a surface. When that surface stops rendering —
   * the feature is not on this branch, the component was renamed, a capture
   * attached to the wrong tree — the run still produces a clean screenshot of
   * *something*, captioned with this scenario's name, and nothing says the
   * subject is missing. A fixture written before or after its subject exists
   * has an expiry date, and this is what marks it.
   *
   * Missing means the capture failed, not that the screen is empty.
   */
  requires?: string;
  /**
   * Elements that must share one column: their left edges, and their right
   * edges, agree within 1px or the capture fails. A selector ending in
   * `@content` is measured at its content box (inside padding and border),
   * else at its border box; the first drawn match counts, and a selector
   * with no drawn match fails too. The measured edges go in the report.
   */
  sameColumn?: string[];
  /**
   * A real pointer move onto this element just before the screenshot, so its
   * `:hover` state renders (the `hover` step only fires events, which don't).
   */
  pointAt?: string;
  /**
   * A Cmd+K command run once the app has settled, to navigate to the surface
   * this scenario is about. Reuses the same plumbing as `?command=`; a
   * scenario that needs a panel or modal open should say so here rather than
   * relying on the app's default view happening to show it.
   */
  command?: string;
  /**
   * Deliver Tauri events between `emit` and `listen` (Tauri's own event
   * mocking). Off by default so other scenarios keep today's behaviour; a
   * fixture that streams backend events (dictation) turns it on and calls
   * `emit` from `@tauri-apps/api/event`.
   */
  mockEvents?: boolean;
  /**
   * Render this window's root instead of the app: `quick-entry` is Agents'
   * floating composer (its own Tauri window, `?window=quick-entry`).
   */
  root?: 'quick-entry';
  commands: CommandMap;
}
