/**
 * What goes over the WebSocket (`GET /v1/ws`): JSON text frames, one object each.
 *
 * Order on connect: the phone sends `challenge` (no token); the Mac answers
 * `identity`, signed, naming the hosts it serves on. Only if that is signed by
 * the key pinned at pairing, for the Mac it paired with, and the host the
 * phone reached is among them does the phone send `hello` with its token.
 * The Mac answers `welcome` (or `refused` and closes); then replayed or
 * snapshot events, `sync.caughtUp`, and live traffic. Responses and events share the socket, so an event caused
 * by a request is never overtaken by that request's response.
 */

import type { CompanionEvent } from './events';
import type { MethodName, Params, Result } from './methods';
import type { MacIdentity } from './pairing';
import type { ProtocolRange } from './version';

/**
 * A position in the Mac's event journal. `epoch` changes whenever the journal
 * starts over (the app restarted), so a cursor from before can't be mistaken
 * for one from now.
 */
export interface Cursor {
  epoch: string;
  seq: number;
}

// ---- Errors -----------------------------------------------------------------

/** `src-tauri/src/errors.rs::CommandError`, as src/lib/errors.ts mirrors it. */
export type CommandError =
  | { type: 'Timeout'; cmd: string; secs: number }
  | { type: 'Process'; cmd: string; exit_code: number; stderr: string }
  | { type: 'Validation'; field: string; reason: string }
  | { type: 'NotAuthenticated'; service: string }
  | { type: 'Io'; message: string }
  | { type: 'MergeConflict'; pr_number: number; stderr: string }
  | { type: 'Other'; message: string; expected?: boolean };

/** Failures of the companion itself, before or around a command. */
export interface ProtocolError {
  type: 'Protocol';
  code:
    | 'unknown_method'
    | 'bad_params'
    | 'rate_limited'
    | 'too_large'
    /** Remote Access's text rules said no; `message` says why, for the user. */
    | 'refused'
    | 'not_connected';
  message: string;
}

export type WireError = CommandError | ProtocolError;

// ---- Phone → Mac ------------------------------------------------------------

/**
 * The first frame on every socket, before anything secret: a challenge for
 * the Mac to sign (`IdentityFrame`). A Mac older than protocol 2 doesn't know
 * it and closes the socket without a word (see `HTTP.identity`).
 */
export interface ChallengeFrame {
  t: 'challenge';
  protocol: ProtocolRange;
  /** 32 random bytes, base64url, fresh for this connection. */
  challenge: string;
}

export interface HelloFrame {
  t: 'hello';
  protocol: ProtocolRange;
  /** The device token from pairing. Sent here, never in the URL, so no log ever holds it. */
  token: string;
  app: {
    version: string;
    /** expo-updates update id, when running an OTA update. */
    updateId?: string;
    /** The native binary's `runtimeVersion`: which OTA updates it can take. */
    runtimeVersion: string;
  };
  /** The last cursor the phone fully applied. Absent on a first connect. */
  resume?: Cursor;
  /** The phone is in the foreground (only then does it count as "showing" an agent). */
  foreground: boolean;
  /**
   * What this app can show beyond the protocol version, so the Mac sends it
   * only what it will use. An older app sends none. See `FEATURES`.
   */
  features?: Feature[];
  /**
   * Why the link ended the last few times, as the phone saw it (closed with
   * a code, silent, a probe unanswered, a try timed out), oldest first. The
   * Mac only logs it: it's how a drop gets explained after the fact.
   */
  trail?: { at: number; what: string }[];
}

/** Optional things an app can say it shows (`hello.features`). */
export const FEATURES = {
  /** The steps of a turn still running, on `agents.status` (`status.work`). */
  liveWork: 'work.live',
  /** Rooms: `rooms.changed` events and room-only lines (an empty `agentId`). */
  rooms: 'rooms',
  /**
   * This app posts the Mac's `alert` events (an approval's with its card's
   * own words and buttons), so the Mac sends them. Without it the Mac sends
   * none, and the app posts approval cards it hears by itself.
   */
  alerts: 'alerts',
  /**
   * This app understands `refused.reason: 'other_account'` (Tailscale on
   * the phone signed in as someone else) and keeps trying. Without it the
   * Mac says `unauthorized`, as before.
   */
  otherAccount: 'refused.otherAccount',
} as const;
export type Feature = (typeof FEATURES)[keyof typeof FEATURES];

export interface RequestFrame<M extends MethodName = MethodName> {
  t: 'req';
  /** Unique per connection; echoed on the response. */
  id: number;
  method: M;
  params: Params<M>;
}

/** The app moved between foreground and background. */
export interface PresenceFrame {
  t: 'presence';
  foreground: boolean;
}

export interface PingFrame {
  t: 'ping';
}

export type ClientFrame = ChallengeFrame | HelloFrame | RequestFrame | PresenceFrame | PingFrame;

// ---- Mac → phone ------------------------------------------------------------

/**
 * The answer to `challenge`: who this Mac is, signed
 * (`macProofMessage(challenge, serverId, hosts)`).
 */
export interface IdentityFrame extends MacIdentity {
  t: 'identity';
  /** The version both sides speak, from `negotiate`. */
  protocol: number;
}

export interface WelcomeFrame {
  t: 'welcome';
  /** The version both sides speak, from `negotiate`. */
  protocol: number;
  server: { id: string; name: string; appVersion: string };
  deviceId: string;
  /**
   * `replay`: the events after `hello.resume` follow, then `sync.caughtUp`.
   * `snapshot`: the cursor was unknown or too old; a `sync.snapshot` event
   * follows, then `sync.caughtUp`. Cached messages must be re-fetched.
   */
  resume: 'replay' | 'snapshot';
  /** Methods this Mac supports, so a newer app can hide what an older Mac lacks. */
  methods: MethodName[];
  /**
   * The Mac's IANA zone ("America/New_York"): routine times are its wall
   * clock, so the phone shows them in it. Absent from older Macs and when
   * the Mac can't say. A Mac that sends it keeps a check-in's schedule when
   * `agents.schedule.update` has an empty `when` (a note-only edit).
   */
  timeZone?: string;
  /** What this Mac does beyond its methods (`MAC_FEATURES`). Older Macs send none. */
  features?: MacFeature[];
}

/** Optional things a Mac can say it does (`welcome.features`). */
export const MAC_FEATURES = {
  /** `agents.send` takes `revises`: a result card's "Ask for changes". */
  reviseResults: 'results.revise',
  /** `agents.send` takes `replyTo` and messages carry `replyTo`: reply to a message. */
  replyToMessage: 'messages.reply',
  /** Agents carry their "When…" routines as `watches`, shown read-only. */
  whenRoutines: 'routines.when',
  /** Rooms: the `rooms.*` methods and `rooms.changed`. */
  rooms: 'rooms',
  /** Login cards (`approval.login`) and the `agents.login*` / `agents.reach` methods. */
  logins: 'logins',
  /**
   * Signing in on the phone itself: `agents.loginPhoneBegin|loginPhoneFinish`
   * (a provider's sign-in sheet, the code relayed to the Mac) and `onPhone`
   * on `agents.loginStart|loginsConnect` (claude.ai on the phone, GitHub's
   * device code).
   */
  loginsPhone: 'logins.phone',
  /**
   * Agents carry `avatar` (a shape and a face, from before keys), and
   * `agents.create` / `agents.update` take `avatar` (and `agents.update` `color`).
   */
  looks: 'agents.looks',
  /**
   * Kept for phones from before keys, which open their look sheet only on a
   * Mac that lists this. The shape, face and finish they send are accepted
   * and ignored: agents are keys now (`agentKeys`).
   */
  keycaps: 'agents.keycaps',
  /**
   * Agents carry their key (`colorway`, `icon`, `boundKey`; agentKeys.ts), and
   * `agents.create` / `agents.update` take them. A bound key someone else has
   * is refused, naming whose it is.
   */
  agentKeys: 'agents.keys',
  /**
   * Signing in to a site in the Mac's own Chrome from the phone: the
   * `agents.signin*` methods, one tab shown live here and driven from here.
   */
  signinPhone: 'signin.phone',
  signinConnect: 'signin.connect',
  /**
   * `agents.watchLive` takes `link`: Watch live on a dev server an agent's
   * reply linked to (`localLinks` on the message), not only on a card.
   */
  watchLinks: 'watch.links',
  /**
   * `agents.update` takes `engine` and `model`: switch an agent between Claude
   * Code and Codex, or change its model, from the phone. A new engine starts a
   * new session that carries the conversation over as a recap.
   */
  engine: 'agents.engine',
  /**
   * `agents.update` takes `effort` (`low` / `medium` / `high`, '' for the
   * engine's default) and agents carry theirs: how hard its conversation
   * turns think, from its next message.
   */
  effort: 'agents.effort',
  /**
   * `agents.draft` ("Describe the agent you want") and `agents.create` taking
   * `instructions` and `routines`.
   */
  draft: 'agents.draft',
  /**
   * Routines in steps: `agents.schedule.create|update` take `then`, routines
   * carry `then` and `waiting`, and "OK to go on?" cards carry `gate`.
   */
  steps: 'routines.steps',
  /**
   * Import without Remote access: `agents.import.exportPrompt|exportPreview|exportReview`.
   */
  importExport: 'import.export',
  /**
   * The Mac sends `alert` to apps that list `FEATURES.alerts`, having decided
   * mute, quiet hours, "on screen" and "at the desk" itself. The app then
   * posts only what it is told; with an older Mac it posts approval cards
   * it hears on its own, as before.
   */
  alerts: 'alerts',
  /**
   * `dictation.transcribe`: the phone's dictation written out again on the
   * computer (Whisper, then the names pass), so every dictation keeps its
   * audio until that answers.
   */
  dictation: 'dictation.transcribe',
  /** `devices.setPush` takes `off`: notifications switched off on the phone, its token kept. */
  pushOff: 'push.off',
} as const;
export type MacFeature = (typeof MAC_FEATURES)[keyof typeof MAC_FEATURES];

export interface RefusedFrame {
  t: 'refused';
  reason:
    | 'unauthorized'
    | 'revoked'
    /** The phone is older than the Mac supports: update the app. */
    | 'update_app'
    /** The Mac is older than the phone supports: update Ship Studio. */
    | 'update_mac'
    | 'too_many_connections'
    /** The Mac can't read its identity key right now (Keychain locked): try again later. */
    | 'unavailable'
    /**
     * The token is right, but Tailscale on this phone is signed in as a
     * different tailnet user from the one that paired it. Sent only to apps
     * that list `FEATURES.otherAccount` (older ones get `unauthorized`):
     * switching Tailscale back fixes it, so the phone keeps trying.
     */
    | 'other_account'
    /**
     * Never sent by a Mac: the phone's own, when the server couldn't prove
     * it's the Mac this phone pinned (wrong key, or a host it doesn't serve).
     */
    | 'not_your_mac'
    /**
     * Never sent by a Mac: the phone's own, when the Mac this phone pinned
     * now answers with a new id and key (its key was lost and it started
     * over, revoking every phone). Pair again.
     */
    | 'mac_reset'
    /**
     * Never sent by a Mac: the phone's own, for a pairing it can't use (made
     * before identity keys, so it pins nothing). Pair again.
     */
    | 'pair_again';
  message: string;
}

export type ResponseFrame<M extends MethodName = MethodName> =
  | { t: 'res'; id: number; ok: true; result: Result<M> }
  | { t: 'res'; id: number; ok: false; error: WireError };

/**
 * One event. `seq` is present on journaled events: the phone stores
 * `{epoch, seq}` as its cursor once the event is applied. Ephemeral events
 * (drafts, alerts) have none and are never replayed.
 */
export interface EventFrame {
  t: 'evt';
  seq?: number;
  event: CompanionEvent;
}

/**
 * The answer to a `ping`, and also the Mac's heartbeat: sent unprompted every
 * `HEARTBEAT_MS` (alongside a WebSocket-level ping, which JS can't see), so
 * an idle link still hears from the Mac.
 */
export interface PongFrame {
  t: 'pong';
}

/**
 * The Mac is about to go quiet, and why: its app is closing, or it's going to
 * sleep. A frame as well as a close code, since a close over the relay arrives
 * without the Mac's own code. An older phone ignores it.
 */
export interface ByeFrame {
  t: 'bye';
  why: 'closing' | 'sleep';
}

export type ServerFrame =
  | IdentityFrame
  | WelcomeFrame
  | RefusedFrame
  | ResponseFrame
  | EventFrame
  | PongFrame
  | ByeFrame;

/** The Mac sends a heartbeat `pong` every 15 s; no frame for this long means the link is dead. */
export const HEARTBEAT_MS = 15_000;
export const DEAD_AFTER_MS = 40_000;

/**
 * The WebSocket close code the Mac sends every phone as its app closes (a
 * quit, or an update's restart): RFC 6455's "going away". The phone keeps
 * trying every few seconds and says it's waiting, not that it can't reach it.
 */
export const CLOSE_MAC_CLOSING = 1001;
