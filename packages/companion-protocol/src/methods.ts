/**
 * Every request the phone can make, with its params and result.
 *
 * Each `agents.*` method is the Tauri command of the same name
 * (`agents.answerApproval` → `agents_answer_approval`) and takes the same
 * arguments, so the server is a thin router onto `src-tauri/src/commands/agents.rs`.
 * Where a method differs from its command, the comment says how and why.
 */

import type { Conversations } from './conversations';
import type { ConversationPage, PageVersion } from './page';
import type { Cursor } from './frames';
import type { AgentPolicyView } from './policy';
import type { Skill, SkillsView } from './skills';
import type { OnItsOwn, OnItsOwnNarrow, OnItsOwnTeam } from './onItsOwn';
import type { QuietHours, QuietWindow } from './quiet';
import type { DeskStatus, DeskStatusChange } from './deskStatus';
import type { MorningBrief } from './brief';
import type { AgentTask, AgentTasks, EndOfDay } from './tasks';
import type { EngineId, Mission } from './missions';
import type { WatchCheckOutcome, WatchOptions } from './whenComposer';
import type {
  AgentDraft,
  AgentEngine,
  RoutineStep,
  AgentMessage,
  AgentReach,
  AppConnection,
  AppGrant,
  AppPhoneBegin,
  AppsOverview,
  LoginPhoneBegin,
  DeclineReceipt,
  SigninBegun,
  SigninVia,
  SigninFrame,
  SigninInput,
  SigninOutcome,
  TeamLogins,
  TurnWork,
  AgentSecret,
  AgentsOverview,
  CheckIn,
  WatchSource,
  Device,
  FileDiff,
  ImportApplied,
  PhoneImportStatus,
  KeptCopy,
  MacStatus,
  MemoryChange,
  MemoryView,
  ExportImportPreview,
  ExportImportPosted,
  ProjectSummary,
  PushEnvironment,
  RoomView,
  AgentRef,
  PushStatus,
  SchedulePreview,
  SearchHit,
  SessionScreen,
  SharedFile,
  StoredAgent,
  TeamSetupStepId,
  TeamSetupStepState,
  TeamSetupView,
  NewAgentInput,
  NewAgentDefaults,
  AgentIndependence,
  ImportChoice,
  NewAgentDefaultsChange,
  RoleTemplateSummary,
  UpdateAgentInput,
  UsageSummary,
  Quota,
  UsageAccount,
  UsageInventory,
  UsageMode,
} from './model';

/** A file uploaded with `PUT /v1/blobs`, referenced by id. Replaces a desktop path. */
export interface BlobRef {
  blobId: string;
  name: string;
  mime: string;
  size: number;
}

/** One crash or error the phone logged (`system.reportCrashes`). */
export interface PhoneCrash {
  /** When, ms since the epoch. */
  at: number;
  /** `js`: an uncaught error; `render`: a screen that failed to draw. */
  where: 'js' | 'render';
  fatal: boolean;
  message: string;
  stack?: string;
}

export interface Methods {
  // ---- The Mac and this device ------------------------------------------
  'system.status': { params: Record<string, never>; result: MacStatus };
  /** This device's own record. Other devices are managed on the Mac only. */
  'devices.self': { params: Record<string, never>; result: Device };
  /** "Forget this Mac" from the phone: revokes this device's token. */
  'devices.unpairSelf': { params: Record<string, never>; result: null };
  /**
   * Hand the Mac this phone's APNs (or FCM) token, or `null` to stop. The Mac
   * registers it with Ship Studio's content-free push relay when its owner
   * has push on, and says where that leaves this phone (docs/push-relay.md).
   * Call on every connect: an unchanged token costs nothing.
   */
  'devices.setPush': {
    params: { token: string | null; environment?: PushEnvironment };
    result: { status: PushStatus };
  };
  /**
   * Crashes and errors this phone logged since it last sent them (the phone's
   * crash log), for the Mac to report the way it reports its own
   * (docs/error-reporting.md): the Mac's "Usage analytics & error reports"
   * switch decides, and the Mac scrubs them. At most 20 a call.
   * `accepted`: how many the Mac took (0 with reporting off: drop them anyway).
   */
  'system.reportCrashes': {
    params: { crashes: PhoneCrash[]; platform: 'ios' | 'android'; appVersion: string };
    result: { accepted: number };
  };

  // ---- Agents ------------------------------------------------------------
  'agents.overview': { params: Record<string, never>; result: AgentsOverview };
  /**
   * `agents_messages`, plus `before` for scrollback (a message id: the page
   * ending just before it). `asOf` is the event cursor at the moment of the
   * read; see "Events, cursors and resync" in docs/mobile.md for why the
   * merge needs it.
   */
  'agents.messages': {
    params: {
      agentId: string;
      limit?: number;
      before?: string;
      /**
       * `'summary'`: each timeline as its folded line only (`stepsOmitted`,
       * no steps), read with `agents.workSteps` as one opens. They were most
       * of a page. An older Mac ignores it and sends steps inline, so check
       * `stepsOmitted`, never the Mac's version.
       */
      work?: 'summary';
      /**
       * One of the agent's conversations (`agents.conversations`); absent,
       * all of them interleaved, as an older Mac always sends.
       */
      conversation?: string;
    };
    result: { messages: AgentMessage[]; asOf: Cursor; more: boolean };
  };
  /**
   * `agents_conversations`: the agent's conversations, newest first, and
   * which one the user is in. Newer Macs only: check `welcome.methods`.
   */
  'agents.conversations': { params: { agentId: string }; result: Conversations };
  /** "New conversation": the list after, `current` the new one (or the empty one it was already in). */
  'agents.conversationNew': { params: { agentId: string }; result: Conversations };
  /** The user opened one: the desk and an older phone's sends follow it. */
  'agents.conversationSelect': {
    params: { agentId: string; conversationId: string };
    result: Conversations;
  };
  /** Name one; an empty title gives it back to its first message. */
  'agents.conversationRename': {
    params: { agentId: string; conversationId: string; title: string };
    result: Conversations;
  };
  /**
   * "Rewind to here" (and Edit and resend, before its send): the conversation
   * carries on from just before the user's message; what came after is
   * folded (`ConversationView.rewinds`), never deleted. Refused while a turn
   * runs. Newer Macs only: check `welcome.methods`.
   */
  'agents.conversationRewind': {
    params: { agentId: string; conversationId: string; messageId: string };
    result: Conversations;
  };
  /**
   * "Fork from here": a new conversation (`current` in the result) whose
   * history is everything before the user's message; the original stays.
   * Newer Macs only: check `welcome.methods`.
   */
  'agents.conversationFork': {
    params: { agentId: string; conversationId: string; messageId: string };
    result: Conversations;
  };
  /**
   * Move a routine to another of the agent's conversations: it fires there
   * from its next run. Newer Macs only: check `welcome.methods`.
   */
  'agents.conversationRoutine': {
    params: { agentId: string; routineId: string; conversationId: string };
    result: Conversations;
  };
  /**
   * `agents_page`: a conversation's living page (`page.ts`) and its history,
   * or null when it has none. No `conversationId`: the one the user is in.
   * Newer Macs only: check `welcome.methods`.
   */
  'agents.page': {
    params: { agentId: string; conversationId?: string };
    result: ConversationPage | null;
  };
  /** `agents_page_version`: one kept version, for reading; null once it isn't kept. */
  'agents.pageVersion': {
    params: { agentId: string; conversationId?: string; version: number };
    result: PageVersion | null;
  };
  /** `agents_page_pin`: pin the page above the chat, or unpin it; the page after. */
  'agents.pagePin': {
    params: { agentId: string; conversationId?: string; pinned: boolean };
    result: ConversationPage | null;
  };
  /**
   * `agents_turn_work`: what the turn ending on `messageId` did, steps and
   * all; null when nothing was kept (pruned). Only for a line its page sent
   * with `stepsOmitted`, so only ever asked of a Mac that serves it.
   */
  'agents.workSteps': {
    params: { agentId: string; messageId: string };
    result: { work: TurnWork | null };
  };
  /**
   * `agents_send`. Attachments are uploaded first and passed by blob id.
   * `clientId` is required: a send retried after a reconnect with the same
   * `clientId` returns the original message instead of sending twice.
   * Text gets Remote Access's refusal rules (no control characters, no
   * leading `!`, `/` commands from the allowlist only, 20k characters).
   * The message it returns, and its `agents.message` event, carry the same
   * `clientId`, so the phone swaps its optimistic bubble by id.
   */
  'agents.send': {
    params: {
      agentId: string;
      text: string;
      clientId: string;
      /**
       * At most one `role: 'video'` (with `durationMs` as the phone read it;
       * the Mac's own reading wins), then its `role: 'frame'` images in time
       * order (at most 16, outside the 10-file limit). No role: a file.
       */
      attachments?: { blobId: string; role?: 'video' | 'frame'; durationMs?: number }[];
      mentions?: string[];
      /**
       * "Ask for changes": the id of the result this message asks to revise.
       * Send only to a Mac whose `welcome.features` has `results.revise`.
       */
      revises?: string;
      /**
       * Reply: the id of the message this one answers; the Mac fills the quote
       * (`replyTo` on the stored message). An unknown id sends with no reply.
       * Send only to a Mac whose `welcome.features` has `messages.reply`.
       */
      replyTo?: string;
      /** The conversation on screen; absent, the one the user is in on the Mac. */
      conversation?: string;
      /**
       * When the user wrote it (ms, phone clock), kept across retries: a typed
       * yes answers only a card open then, and only within a minute. An older
       * Mac ignores it.
       */
      writtenAt?: number;
      /**
       * On a tap that answers a card (a choice): that card's message id. The
       * card shows the answer, and a Chief's card asked for another agent
       * (`owner`) sends it there as the user's words. An older Mac ignores it.
       */
      answers?: string;
    };
    result: AgentMessage;
  };
  'agents.stop': { params: { agentId: string }; result: boolean };
  'agents.interrupt': { params: { agentId: string }; result: boolean };
  /** "Stop this step": ends the command the agent is running; its turn carries on. Says what it did. */
  'agents.stopStep': { params: { agentId: string }; result: string };
  /** "Check on it": what the Mac can see of the turn now, in one line. Never interrupts it. */
  'agents.checkOn': { params: { agentId: string }; result: string };
  /**
   * "Not now" on one of the Chief's queued decisions (`card`: the message the
   * card is on). Parked, still open; nothing is sent or picked, and the next
   * one shows. Whether it was one waiting.
   */
  'agents.decisionLater': { params: { agentId: string; card: string }; result: boolean };
  /** `choice`: on a session's question (`approval.prompt`), the option picked, by index. */
  'agents.answerApproval': {
    params: {
      agentId: string;
      requestId: string;
      allow: boolean;
      always?: boolean;
      note?: string;
      choice?: number;
      /** `lockScreen`: Allow or Deny tapped on a notification. Says where the answer is from, nothing more. */
      from?: 'lockScreen';
    };
    result: null;
  };
  /**
   * `agents_save_secret`: a secure input card's values, one per field, into
   * the Mac's Keychain. Only over the Tailscale route (TLS end to end); the
   * audit line names the secret, never a value, and a malformed request is
   * refused without echoing what it carried.
   */
  'agents.saveSecret': {
    params: { agentId: string; requestId: string; values: string[] };
    result: AgentSecret;
  };
  /**
   * Logins (Mac feature `logins`). The token is always made and kept on
   * the Mac; the card's `login.flow` follows the sign-in on both devices.
   * Without `onPhone`, Connect opens the sign-in in the Mac's browser. With
   * `onPhone` (Mac feature `logins.phone`), the sign-in is on the phone:
   * claude.ai there, or GitHub's device code shown in `login.flow`.
   */
  'agents.loginStart': {
    params: { agentId: string; requestId: string; optionId: string; onPhone?: boolean };
    result: null;
  };
  /**
   * Mac feature `logins.phone`: an `oauth` way in, signed in on the phone's
   * sign-in sheet. The Mac registers the companion app's redirect and keeps
   * the PKCE verifier and `state`; the phone gets only the URL to open. One
   * card, or a team row (`key`, `skip`) whose other cards get the same
   * connection.
   */
  'agents.loginPhoneBegin': {
    params:
      | { agentId: string; requestId: string; optionId: string }
      | { key: string; optionId: string; skip?: string[] };
    result: LoginPhoneBegin;
  };
  /**
   * The sheet's redirect, as it came back. Accepted once, within ten
   * minutes, only from the device that began it; exchanged on the Mac, the
   * token kept in its Keychain. Never logged.
   */
  'agents.loginPhoneFinish': {
    params: { flowId: string; callbackUrl: string };
    result: null;
  };
  /**
   * Mac feature `signin.phone`: open a login card's site in a tab of the
   * Mac's own in its Chrome, for this phone to sign in on (the card must
   * have a `browser` way in). One at a time on a Mac; five idle minutes
   * end it. Never audited beyond the domain and how it ended.
   */
  'agents.signinBegin': {
    /**
     * `way`: the phone asked for one ("Try the agents' browser"); none, the
     * Mac picks at this moment (the agents' browser when it's on there).
     */
    params: {
      agentId: string;
      requestId: string;
      way?: SigninVia;
      /**
       * A login card's OAuth option the app won't hand to the phone's sign-in
       * sheet (Mac feature `signin.connect`): the Mac runs its own sign-in in
       * the window shown, and the card answers itself once it's done.
       */
      connect?: string;
    };
    result: SigninBegun;
  };
  /**
   * One picture of the tab. Polling it doesn't keep the session alive.
   * `after`: the picture the phone has; the agents' browser waits (up to a
   * second and a half) for a newer one.
   */
  'agents.signinFrame': { params: { sessionId: string; after?: number }; result: SigninFrame };
  /** A tap, typing, a key, a scroll, Back or Reload. Only from the phone that began it. */
  'agents.signinInput': { params: { sessionId: string; input: SigninInput }; result: null };
  /**
   * Checked on the Mac: signed in, the card answers itself and the agent
   * carries on. `anyway`: hand it over without the check.
   */
  'agents.signinDone': {
    params: { sessionId: string; anyway?: boolean };
    result: { outcome: SigninOutcome };
  };
  /** The tab closes; nothing is kept. */
  'agents.signinStop': { params: { sessionId: string }; result: null };
  /**
   * The site refused the agents' browser (a `blocked` frame): the same
   * profile in a plain Chrome window, shown here through macOS window
   * capture. Refused, in words to show, when the Mac hasn't given the app
   * Screen Recording and Accessibility.
   */
  'agents.signinFallback': { params: { sessionId: string }; result: SigninBegun };
  'agents.loginCancel': { params: { agentId: string; requestId: string }; result: null };
  'agents.loginDecline': {
    params: { agentId: string; requestId: string; note?: string };
    result: null;
  };
  /** A login card's API key (its `key` option), into the Mac's Keychain. As saveSecret. */
  'agents.loginSaveKey': {
    params: { agentId: string; requestId: string; value: string };
    result: AgentSecret;
  };
  /**
   * "Apps your agents can use" (desktop `agents_app_connections`): the apps
   * the Mac signs in to itself, every connection and who can use it, and any
   * connect under way. Never a token.
   */
  'agents.apps': { params: Record<string, never>; result: AppsOverview };
  /**
   * `agents_app_connect`: sign in to one of those apps in the Mac's browser,
   * for exactly these agents (none: kept for a later card's "Use <account>").
   * `again`: a connection that needs signing in again, kept as that one.
   */
  'agents.appsConnect': {
    params: { service: string; grants: AppGrant[]; again?: string };
    result: null;
  };
  /**
   * The same sign-in on this phone's sign-in sheet, as a card's
   * (`agents.loginPhoneBegin`): the Mac keeps the PKCE verifier and `state`;
   * the sheet's answer goes back with `agents.loginPhoneFinish`.
   */
  'agents.appsPhoneBegin': {
    params: { service: string; grants: AppGrant[]; again?: string };
    result: AppPhoneBegin;
  };
  /** Stop a connect under way. */
  'agents.appsCancel': { params: { service: string }; result: null };
  /**
   * `agents_connection_set_grants`: exactly these agents may use it, each as
   * given. The user's own answer, as on the desk: it can narrow or widen
   * (a full grant still asks on a card before each change).
   */
  'agents.appsSetGrants': {
    params: { connectionId: string; grants: AppGrant[] };
    result: AppConnection;
  };
  /** `agents_connection_delete`: the connection, and its token from the Mac's Keychain. */
  'agents.appsRemove': { params: { connectionId: string }; result: null };
  /** What an agent can reach: connections, browser, secrets. Read-only. */
  'agents.reach': { params: { agentId: string }; result: AgentReach };
  /** "What it can do" (`agents/policy.rs`): its settings in plain words. Read-only; changed in chat. */
  'agents.policy': { params: { agentId: string }; result: AgentPolicyView };
  /** "Skills" (`agents/skills_learn.rs`): its setting and saved skills. */
  'agents.skills': { params: { agentId: string }; result: SkillsView };
  /** The user's edit of one skill, cleaned as a new one is; a new name moves it. */
  'agents.skillEdit': {
    params: { agentId: string; slug: string; name: string; when: string; steps: string };
    result: Skill;
  };
  /** One skill removed from its home. */
  'agents.skillRemove': { params: { agentId: string; slug: string }; result: null };
  /** "What can it do on its own?" (`agents/on_its_own.rs`): every standing rule, in plain words. */
  'agents.onItsOwn': { params: { agentId: string }; result: OnItsOwn };
  /** The same for the team: its level, rules every agent shares, each agent in a line. */
  'agents.onItsOwnTeam': { params: Record<string, never>; result: OnItsOwnTeam };
  /**
   * Take one thing away, at once, with a line in the agent's chat. Only a
   * narrow the agent's current view offers applies; nothing here gives.
   */
  'agents.onItsOwnNarrow': {
    params: { agentId: string; narrow: OnItsOwnNarrow };
    result: OnItsOwn;
  };
  /**
   * "What your team needs": every login card waiting, one row per service
   * (Gmail + Calendar as one Google row), with each agent on it; `since`
   * adds the ones answered since then, for "4 of 9 connected".
   */
  'agents.loginsTeam': { params: { since?: number }; result: TeamLogins };
  /** One row's way in, for every agent on it but those in `skip` (agent ids). */
  'agents.loginsConnect': {
    params: { key: string; optionId: string; skip?: string[]; onPhone?: boolean };
    result: null;
  };
  /** One agent's card put away (the agent isn't woken). */
  'agents.loginDismiss': { params: { agentId: string; requestId: string }; result: null };
  /**
   * "Not needed" on a card: its app, declined for the whole team and
   * remembered; every waiting ask for it closes and no agent asks again.
   * Present when the Mac lists it in `welcome.methods`.
   */
  'agents.loginNotNeeded': {
    params: { agentId: string; requestId: string };
    result: DeclineReceipt;
  };
  /** "Not needed" on rows of "What your team needs" (`keys`), or "Skip the rest" (no `keys`). */
  'agents.loginsNotNeeded': { params: { keys?: string[] }; result: DeclineReceipt };
  /** Undo a decline, or turn one back on: how many cards came back (only right after). */
  'agents.loginsUndecline': { params: { keys: string[] }; result: number };
  /** The phone is back in front of the user: the Mac checks claude.ai connectors now. */
  'agents.loginsRecheck': { params: Record<string, never>; result: null };
  /** `agents_memory`: the agent's `## Memory` entries. */
  'agents.memory': { params: { agentId: string }; result: MemoryView };
  /** `agents_memory_change`: add, edit or delete one entry. */
  'agents.memoryChange': {
    params: { agentId: string; change: MemoryChange };
    result: MemoryView;
  };
  /** `agents_memory_suggest`: "Remember this", the message as one line to edit. */
  'agents.memorySuggest': { params: { text: string }; result: string };
  'agents.revokePermission': { params: { agentId: string; ruleId: string }; result: null };
  /**
   * `agents_focus`, scoped to this device instead of a window. Sent when a
   * chat is on screen with the app in the foreground, and `null` on leaving
   * it. The server also clears it when the connection drops.
   */
  'agents.focus': { params: { agentId: string | null }; result: null };
  'agents.markUnread': { params: { agentId: string }; result: null };
  /**
   * `agents_start_fresh`: its next message starts a new conversation, with
   * its instructions and memory and no recap; the chat stays, with a `fresh`
   * note as a divider. Refused (`expected`) while it's working. Newer Macs
   * only: check `welcome.methods`.
   */
  'agents.startFresh': { params: { agentId: string }; result: StoredAgent };
  /**
   * `agents_create`, from the phone: a name (at most 40 characters), what it
   * should do (one line, at most 500) and a colour; any other field is
   * refused with `bad_params`. It goes on the defaults for new agents
   * (`defaults` in the overview: the chosen engine when ready, else the first
   * engine that is) with the model chosen for that engine, and on the first free colour when none is given.
   * `clientId` makes a retry return the agent the first try made. Newer
   * Macs only: check `welcome.methods`.
   */
  'agents.create': {
    params: {
      /** `instructions` and `routines`: a Mac listing `MAC_FEATURES.draft`. */
      input: Pick<
        NewAgentInput,
        | 'name'
        | 'role'
        | 'color'
        | 'template'
        | 'instructions'
        | 'routines'
        | 'colorway'
        | 'icon'
        | 'boundKey'
      >;
      clientId?: string;
    };
    result: StoredAgent;
  };
  /**
   * "Describe the agent you want": a draft (name, role, colour, briefing,
   * routines as the Mac's grammar read them, apps it will need), on the
   * engine new agents start on. Nothing is created; `agents.create` makes it
   * from what the user kept. Counts toward the phone's new-agent limit.
   * A Mac listing `MAC_FEATURES.draft`.
   */
  'agents.draft': { params: { description: string }; result: AgentDraft };
  /**
   * From the phone, only the row's toggles (`pinned`, `muted`, `hidden`)
   * and `instructions` (at most 20,000 characters), and from a Mac listing
   * `MAC_FEATURES.looks`, `color` (an older phone's `avatar`, a look from
   * before keys, is accepted and ignored), and from one listing
   * `MAC_FEATURES.agentKeys`, `colorway`, `icon` and `boundKey` (a key
   * someone else has is refused, naming whose); any other field is refused
   * with `bad_params`. The name, role, model and project stay the desk's.
   */
  'agents.update': { params: { agentId: string; input: UpdateAgentInput }; result: StoredAgent };
  /** The phone asks for confirmation first; the server asks nothing further. */
  'agents.delete': { params: { agentId: string }; result: null };
  'agents.instructions': { params: { agentId: string }; result: string };
  'agents.usage': { params: { agentId: string }; result: UsageSummary };
  /**
   * Each engine's plan as it last reported it (Claude Code's
   * `rate_limit_event`, Codex's `account/rateLimits`), windows already past
   * their reset left out. Empty when no engine has said. Newer Macs only.
   */
  'agents.quota': { params: Record<string, never>; result: Quota[] };
  /**
   * `agents_set_defaults`: what new agents start on (Settings → Agents),
   * read back from `agents.overview`'s `defaults`. Checked as the desk checks
   * it (an engine installed and signed in, a model its engine offers) and
   * audited. Existing agents don't change. Newer Macs only.
   */
  'agents.setDefaults': { params: NewAgentDefaultsChange; result: NewAgentDefaults };
  /**
   * `agents_set_independence`: how much agents do on their own (Settings →
   * Agents), read back from `agents.overview`'s `independence`. Audited.
   * Changes what agents are told on their next turn, never what asks for the
   * user's OK. Newer Macs only.
   */
  'agents.setIndependence': {
    params: { level: AgentIndependence };
    result: { level: AgentIndependence };
  };
  /**
   * `agents_quiet_hours`: the team's quiet hours (Settings → Agents →
   * Notifications), `window` null when off. Read-only. Newer Macs only.
   */
  'agents.quietHours': { params: Record<string, never>; result: QuietHours };
  /**
   * `agents_set_quiet_hours`: set them, or `window: null` for off. They only
   * hold things back (nothing scheduled runs, only approvals notify), so the
   * user's choice applies at once. Audited. Newer Macs only.
   */
  'agents.setQuietHours': { params: { window: QuietWindow | null }; result: QuietHours };
  /**
   * `agents_desk_status`: At my desk / Away, what's picked and what holds
   * now. Read-only. Newer Macs only.
   */
  'agents.deskStatus': { params: Record<string, never>; result: DeskStatus };
  /**
   * `agents_set_desk_status`: the user's change, applied at once (only what
   * it names). Audited. Newer Macs only.
   */
  'agents.setDeskStatus': { params: DeskStatusChange; result: DeskStatus };
  /**
   * `agents_morning_brief`: the morning brief's settings (Settings → Agents
   * → Notifications) and when one was last posted. Read-only. Newer Macs only.
   */
  'agents.morningBrief': { params: Record<string, never>; result: MorningBrief };
  /**
   * Every mission's record (`agents::missions`): goal, criteria, shares, state,
   * agents and asks. The phone draws the page from the shared rules in
   * `missions.ts`. Newer Macs only.
   */
  'agents.missions': { params: Record<string, never>; result: Mission[] };
  /**
   * The set-up screen's own calls: `save` a draft (a `MissionDraft`, `id` to
   * save over one), `start` it (`{ id }`, or a whole draft), or `discard` one.
   * Audited. Newer Macs only.
   */
  'agents.missions.setup': {
    params: {
      action: 'save' | 'start' | 'discard';
      draft: Record<string, unknown>;
    };
    result: { said: string };
  };
  /**
   * The user's own call on a mission: pause, resume, stop, add_more (an
   * `engine` and `points`, 10 by default) or accept. Starting one is the Chief's.
   * Audited. Newer Macs only.
   */
  'agents.missions.act': {
    params: {
      id: string;
      action: 'pause' | 'resume' | 'stop' | 'add_more' | 'accept';
      engine?: EngineId;
      points?: number;
    };
    result: { said: string };
  };
  /**
   * `agents_set_morning_brief`: on or off, its time (minutes after
   * midnight) and whether it posts on quiet days. The user's checks stay as
   * they are. Audited. Newer Macs only.
   */
  'agents.setMorningBrief': {
    params: { on: boolean; at: number; always: boolean };
    result: MorningBrief;
  };
  /**
   * One agent's own task list (`agents::tasks`): its open asks (doing,
   * next, waiting, stuck), the last few closed, and what it is doing now.
   * Read-only. Newer Macs only.
   */
  'agents.tasks': { params: { agentId: string }; result: AgentTasks };
  /**
   * The task list's own actions, from the phone sheet's ⋯ (Add, Reorder, Drop).
   * Send only to a Mac whose `welcome.methods` has them; an older one hides the
   * rows. `taskAdd` puts a line in Next in the user's own words; `taskMove` moves a
   * line one place up or down in its group; `taskDrop` closes it (it stays in the
   * list for the day as Dropped). Newer Macs only.
   */
  /**
   * Pause (`paused: true`) or resume one agent, from its ⋯ menu: its routines
   * switch off (resume starts only the ones this switched), running work stops,
   * and `Agent.paused` says so. Messages still reach it. Newer Macs only.
   */
  'agents.pause': {
    params: { agentId: string; paused: boolean };
    result: { paused: boolean; routines: number; stopped: boolean };
  };
  'agents.taskAdd': { params: { agentId: string; title: string }; result: AgentTask };
  'agents.taskMove': {
    params: { agentId: string; taskId: string; direction: 'up' | 'down' };
    result: boolean;
  };
  'agents.taskDrop': { params: { agentId: string; taskId: string }; result: boolean };
  /**
   * `agents_end_of_day`: the end-of-day check-in's settings (Settings →
   * Notifications). Read-only. Newer Macs only.
   */
  'agents.endOfDay': { params: Record<string, never>; result: EndOfDay };
  /**
   * `agents_set_end_of_day`: on or off and its time (minutes after
   * midnight). Audited. Newer Macs only.
   */
  'agents.setEndOfDay': { params: { on: boolean; at: number }; result: EndOfDay };
  /**
   * `agents_set_import_choice`: "bring your agents from another assistant,
   * or start fresh?" answered (the phone home's one-time card), read back
   * from `agents.overview`'s `importChoice`. An import that brings anything
   * across sets `imported` by itself. Audited. Newer Macs only.
   */
  'agents.setImportChoice': {
    params: { choice: ImportChoice };
    result: { choice: ImportChoice };
  };
  /**
   * `agents_set_admin`: the user's own "Admin — can manage and approve for
   * other agents" switch, per agent. No agent can set it. Audited. Newer
   * Macs only.
   */
  'agents.setAdmin': {
    params: { agentId: string; admin: boolean };
    result: { agentId: string; admin: boolean };
  };
  /**
   * One agent's own independence level (`agents/policy.rs`), or `team` to put
   * it back on the team's. The user choosing it, so it applies at once (from
   * chat, raising one needs a card). Read back from each overview agent's
   * `independence`. Audited. Newer Macs only.
   */
  'agents.setAgentIndependence': {
    params: { agentId: string; level: AgentIndependence | 'team' };
    result: { agentId: string; level: AgentIndependence | null };
  };
  /**
   * Each engine's usage accounts, in the order turns try them when one
   * reaches its usage limit (`agents::wallet`). Read-only: they are added
   * and signed in on the Mac. Newer Macs only.
   */
  'agents.accounts': { params: Record<string, never>; result: UsageAccount[] };
  /**
   * "Use this one now": the account goes first in its engine's order, so
   * every turn that starts from now on tries it first; a turn already
   * running finishes on its own account, and an agent set to one account
   * stays on it. Refused for an account that isn't signed in. Answers the
   * accounts as `agents.accounts` does. Audited. Newer Macs only.
   */
  'agents.accounts.use': {
    params: { engine: AgentEngine; id: string };
    result: UsageAccount[];
  };
  /** An engine's accounts in this order, every id once. Audited. Newer Macs only. */
  'agents.accounts.reorder': {
    params: { engine: AgentEngine; ids: string[] };
    result: UsageAccount[];
  };
  /**
   * The capacity inventory: the usage mode, every account with what its
   * engine last reported, other compute, spare windows, estimates from past
   * runs and the list of ideas for leftover usage (`agents::inventory`). Read-only on the
   * phone. Newer Macs only.
   */
  'agents.usagePlan': { params: Record<string, never>; result: UsageInventory };
  /**
   * The usage mode, chosen by the user on the phone: applies at once, as in
   * the desk's Settings (an agent asking for it gets a card instead).
   * Answers the inventory as `agents.usagePlan` does. Audited. Newer Macs only.
   */
  'agents.usage.setMode': { params: { mode: UsageMode }; result: UsageInventory };
  /**
   * Something for the list of ideas for leftover usage, added by "you" (at most 600
   * characters), optionally for one agent. Answers the inventory. Audited.
   * Newer Macs only.
   */
  'agents.spare.add': {
    params: { text: string; agentId?: string };
    result: UsageInventory;
  };
  /**
   * "Give agents something to do": the Chief starts the list of ideas for leftover usage
   * on a limit near its reset with room left, on any account (the one turns
   * run on next first). Answers the line to show. Audited. Newer Macs only.
   */
  'agents.spare.spendNow': { params: Record<string, never>; result: { line: string } };
  /**
   * The ready-made agents the phone's New agent sheet offers. `template` on
   * `agents.create` takes one's id, and the Mac fills in its briefing. A Mac
   * that lists this method accepts `template`. Newer Macs only.
   */
  'agents.templates': { params: Record<string, never>; result: RoleTemplateSummary[] };
  'agents.files': { params: { agentId: string }; result: SharedFile[] };
  'agents.changeDiff': {
    params: { agentId: string; messageId: string; path: string };
    result: FileDiff;
  };
  /**
   * "Keep changes" on a change card: the agent's copy merged into the
   * project's current branch. `copyId` is the card's `changes.copy.id`; a
   * copy already kept or discarded is refused.
   */
  'agents.keepCopy': {
    /** `into`: the project's current branch, confirmed after an `otherBranch` answer. */
    params: { agentId: string; copyId: string; into?: string };
    result: KeptCopy;
  };
  /** "Discard" on a change card: the copy and everything in it, gone. */
  'agents.discardCopy': { params: { agentId: string; copyId: string }; result: null };
  /**
   * "Watch live" on a card with a project: a one-time link (valid a minute)
   * to that card's running dev server, read-only, served on this Mac's own
   * tailnet only (`companion/watch.rs`). Refused when the site isn't running
   * on the Mac (its Preview starts it).
   */
  'agents.watchLive': {
    /**
     * `link`: the index of one of the message's `localLinks` to watch
     * instead of the card's own server (Macs with `watch.links`).
     */
    params: { agentId: string; messageId: string; link?: number };
    result: { url: string; expiresAt: number };
  };
  /**
   * The phone's stand-in for `agents_open_path` (which opens Finder on the
   * Mac): a path written in an agent's reply, made downloadable. Only paths
   * `files::shareable` accepts for that agent; folders and apps are refused.
   */
  'agents.fetchPath': { params: { agentId: string; path: string }; result: BlobRef };
  /**
   * The paths written in an agent's reply, checked against what a tap may
   * open (the desk's `agents_check_paths`; at most 64): an image is drawn
   * under the reply, a file or folder is a link, a missing one is muted, one
   * outside the allowlist is plain text. Never the real path back.
   */
  'agents.checkPaths': {
    params: { agentId: string; paths: string[] };
    result: PathCheck[];
  };
  'agents.search': { params: { query: string }; result: SearchHit[] };

  'agents.schedule.preview': { params: { when: string }; result: SchedulePreview };
  'agents.schedule.create': {
    /** `then`: steps after the first, on a Mac listing `MAC_FEATURES.steps`. */
    params: { agentId: string; when: string; note: string; then?: RoutineStep[] };
    result: CheckIn;
  };
  'agents.schedule.update': {
    /**
     * An empty `when` keeps the schedule and changes only the note, on a Mac
     * whose welcome has `timeZone`; an older one refuses it.
     */
    params: { agentId: string; id: string; when: string; note: string; then?: RoutineStep[] };
    result: CheckIn;
  };
  'agents.schedule.pause': {
    params: { agentId: string; id: string; paused: boolean };
    result: null;
  };
  'agents.schedule.cancel': { params: { agentId: string; id: string }; result: null };
  'agents.schedule.runNow': { params: { agentId: string; id: string }; result: null };

  /**
   * "When…" routines from the phone (a Mac that lists these methods): the
   * desk's `agents_watch_*` commands. `options` is what the composer may
   * offer for this agent: the apps a check could read through and the
   * folders on the Mac it may pick from (a phone can't type a path; one off
   * that list is refused). Pause and Cancel are `agents.schedule.pause|cancel`.
   * Adding one leaves a line in the agent's chat, as on the desk; the
   * 12-per-agent cap and every rule of the check are the Mac's.
   */
  'agents.watch.options': { params: { agentId: string }; result: WatchOptions };
  'agents.watch.create': {
    params: { agentId: string; source: WatchSource; everyMinutes: number; note: string };
    result: CheckIn;
  };
  'agents.watch.update': {
    params: {
      agentId: string;
      id: string;
      source: WatchSource;
      everyMinutes: number;
      note: string;
    };
    result: CheckIn;
  };
  /** Check now: the agent is woken only if something's new. */
  'agents.watch.checkNow': { params: { agentId: string; id: string }; result: WatchCheckOutcome };

  /** The import over the connector, as the phone follows it. */
  'agents.import.status': { params: Record<string, never>; result: PhoneImportStatus };
  /** Start: one import may begin (it still asks on a card in the Chief's chat). */
  'agents.import.start': { params: Record<string, never>; result: PhoneImportStatus };
  'agents.import.stop': { params: Record<string, never>; result: PhoneImportStatus };
  /**
   * Import from a review card: the agents with these keys, each as a new agent
   * (a taken name comes in as a copy). Replace stays on the Mac. `notes`: also
   * add what the other assistant told the Chief (by area); a Mac before it ignores it.
   */
  'agents.import.review': {
    params: { agentId: string; requestId: string; keys: string[]; notes?: boolean };
    result: ImportApplied;
  };
  /**
   * "Setting up your team" (a Mac whose welcome lists these methods): the
   * checklist, or `null` when there's none to show. `any` brings back one
   * the user put away. Re-read on `agents.registry`: the Mac fires one
   * whenever the checklist may read differently.
   */
  'agents.teamSetup': { params: { any?: boolean }; result: TeamSetupView | null };
  /** Mark a step done or skipped, or open it again. */
  'agents.teamSetup.step': {
    params: { step: TeamSetupStepId; state: TeamSetupStepState };
    result: null;
  };
  /** Switch one of an imported agent's routines on or off. */
  'agents.teamSetup.routine': {
    params: { agentId: string; checkInId: string; on: boolean };
    result: null;
  };
  /**
   * "Say hi": the user's hello to one imported agent, which wakes it. Refused
   * (`expected`) while another is still replying to its hello.
   */
  'agents.teamSetup.hello': { params: { agentId: string }; result: AgentMessage };
  /** Everything the agents said they're missing, to the Chief in one message (the user's). */
  'agents.teamSetup.missing': { params: Record<string, never>; result: AgentMessage };
  /** Put it away; `agents.teamSetup` with `any` brings it back. */
  'agents.teamSetup.dismiss': { params: Record<string, never>; result: null };
  /**
   * A row nothing on the Mac reached: `connect` raises one sign-in card and
   * starts its best way in on the Mac; `not_needed` puts it away.
   */
  'agents.teamSetup.later': {
    params: { key: string; action: 'connect' | 'not_needed'; onPhone?: boolean };
    result: { agentId: string; requestId: string } | null;
  };
  /** Check again what the team can already reach (progress arrives on the checklist). */
  'agents.teamSetup.check': { params: Record<string, never>; result: number };
  /**
   * Import without Remote access (a Mac with `import.export`): the message to
   * send the old assistant, what its pasted reply holds and what's still
   * missing, and the review card in the Chief's chat. Read on the Mac by
   * plain code; nothing is created until Import on the card.
   */
  'agents.import.exportPrompt': { params: Record<string, never>; result: string };
  'agents.import.exportPreview': { params: { text: string }; result: ExportImportPreview };
  'agents.import.exportReview': { params: { text: string }; result: ExportImportPosted };

  // ---- Rooms (a Mac whose welcome.features has `rooms`) --------------------
  'rooms.list': { params: Record<string, never>; result: RoomView[] };
  /** A page of the room's thread, oldest first; `before` for scrollback. */
  'rooms.messages': {
    params: { roomId: string; limit?: number; before?: string };
    result: { messages: AgentMessage[]; asOf: Cursor; more: boolean };
  };
  /**
   * Say something in a room: to the members in `mentions` (agent ids), to
   * everyone, or else to the room's lead. With no mention and no lead it is
   * refused (`validation`, nothing recorded): ask who should answer first.
   * Same text rules and `clientId` retry as `agents.send`.
   */
  'rooms.send': {
    params: {
      roomId: string;
      text: string;
      clientId: string;
      mentions?: string[];
      everyone?: boolean;
    };
    result: { message: AgentMessage; asked: AgentRef[] };
  };
  /** The room on screen (or `null`), like `agents.focus`: its lines aren't unread meanwhile. */
  'rooms.focus': { params: { roomId: string | null }; result: null };

  // ---- Projects and their sessions (Remote Access's handlers) -------------
  'projects.list': { params: Record<string, never>; result: ProjectSummary[] };
  'sessions.read': { params: { sessionId: string }; result: SessionScreen };
  /**
   * Type into an agent tab: the same handler and refusals as Remote Access's
   * `message_agent` (agent tabs only, never shells). Returns once delivered;
   * progress arrives as `projects.changed` events.
   */
  'sessions.send': {
    params: { project: string; sessionId?: string; text: string; clientId: string };
    result: { sessionId: string };
  };
  /** Answer a menu: `press_key`'s rules (a digit only while a question shows). */
  'sessions.key': { params: { sessionId: string; key: string }; result: null };
  /** Remote Access's `start_agent`: a new agent tab that opens on `prompt`. Idempotent by `clientId`. */
  'sessions.start': {
    params: { project: string; prompt: string; clientId: string };
    result: { sessionId: string };
  };
  /** The project's live preview, captured for this phone alone as a private blob. */
  'preview.screenshot': {
    params: { project: string; device: 'desktop' | 'phone' };
    result: BlobRef;
  };

  // ---- Dictation (`MAC_FEATURES.dictation`) --------------------------------
  /**
   * Write a dictation out again on the computer (Whisper, then a pass that
   * knows the team's names), as the desk's own dictation is. `blob` is the
   * session's 16 kHz WAV, uploaded through `/v1/blobs`; the computer reads it
   * once and deletes it. The names are the team's agents and projects; the
   * context is the last few lines of `agentId`'s chat or `roomId`'s thread.
   * `text: null` means keep what you have: no speech model yet (`preparing`:
   * its one-time download has started), too little sound, or it failed.
   * Can take 5–15 s; the computer gives it up to 27 s.
   */
  'dictation.transcribe': {
    params: { blob: string; agentId?: string; roomId?: string };
    result: { text: string | null; raw?: string; tidied?: boolean; preparing?: boolean };
  };
  /**
   * The words dictation should always get right, as the computer keeps them
   * (Settings → Agents → Dictation → Your words): typed ones first, then ones
   * learned from fixes. Read-only here; adding stays on the computer.
   */
  'dictation.words': {
    params: Record<string, never>;
    result: DictationWords;
  };
  /** Take one word off the list; it is never learned again. Answers the list. */
  'dictation.removeWord': {
    params: { word: string };
    result: DictationWords;
  };
}

/** The computer's dictation words (`dictation.words`). */
export interface DictationWords {
  words: DictationWord[];
}

export interface DictationWord {
  word: string;
  /** Learned from your fixes rather than typed in on the computer. */
  learned: boolean;
  /** What dictation wrote before you fixed it to this (learned words). */
  heardAs: string[];
}

/** One path from a reply, as the Mac judged it (`agents::files::PathCheck`). */
export interface PathCheck {
  /** As the reply wrote it. */
  path: string;
  kind: 'image' | 'file' | 'folder' | 'missing' | 'outside';
}

export type MethodName = keyof Methods;
export type Params<M extends MethodName> = Methods[M]['params'];
export type Result<M extends MethodName> = Methods[M]['result'];

/** Methods that only read. Not written to the audit log, as in Remote Access. */
export const READ_ONLY_METHODS = [
  'agents.checkPaths',
  'dictation.words',
  'system.status',
  'devices.self',
  'agents.overview',
  'agents.messages',
  'agents.conversations',
  'agents.page',
  'agents.pageVersion',
  'agents.workSteps',
  'agents.instructions',
  'agents.memory',
  'agents.reach',
  'agents.policy',
  'agents.skills',
  'agents.onItsOwn',
  'agents.onItsOwnTeam',
  'agents.loginsTeam',
  'agents.apps',
  'agents.usage',
  'agents.quota',
  'agents.accounts',
  'agents.usagePlan',
  'agents.quietHours',
  'agents.morningBrief',
  'agents.tasks',
  'agents.endOfDay',
  'agents.missions',
  'agents.import.status',
  'agents.import.exportPrompt',
  'agents.import.exportPreview',
  'agents.teamSetup',
  'agents.templates',
  'agents.files',
  'agents.changeDiff',
  'agents.search',
  'agents.schedule.preview',
  'agents.watch.options',
  'rooms.list',
  'rooms.messages',
  'projects.list',
  'sessions.read',
] as const satisfies readonly MethodName[];
