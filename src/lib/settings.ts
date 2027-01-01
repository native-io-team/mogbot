/**
 * UI Settings
 *
 * Persisted user preferences for dashboard and workspace UI elements.
 *
 * @module lib/settings
 */

import { invoke } from '@tauri-apps/api/core';
import type { SettingsPage } from './settingsPages';

/** Event fired after a dashboard visibility preference is persisted. */
export const DASHBOARD_VISIBILITY_CHANGED_EVENT = 'shipstudio:dashboard-visibility-changed';
/** Event fired after the workspace toolbar layout preference is persisted. */
export const COMPACT_WORKSPACE_TOOLBAR_CHANGED_EVENT =
  'shipstudio:compact-workspace-toolbar-changed';
/** Event fired after the "Pinned projects" preference is persisted. */
export const PINNED_PROJECTS_ENABLED_CHANGED_EVENT = 'shipstudio:pinned-projects-enabled-changed';
/**
 * What "Pinned projects" is before the Mac answers (and if it can't): the
 * same as Rust's `commands::settings::PINNED_PROJECTS_DEFAULT`.
 */
export const PINNED_PROJECTS_DEFAULT = false;
/** Event fired after the element breadcrumb visibility preference is persisted. */
export const ELEMENT_BREADCRUMB_ENABLED_CHANGED_EVENT =
  'shipstudio:element-breadcrumb-enabled-changed';
/** Event fired after the Spotify widget opt-in preference is persisted. The
 *  sidebar (which renders the widget) isn't a child of the Settings modal
 *  (which owns the toggle), so this is how the toggle reaches it live. */
export const SPOTIFY_WIDGET_ENABLED_CHANGED_EVENT = 'shipstudio:spotify-widget-enabled-changed';
/** Tauri event broadcast whenever the app-wide dev-server setting changes. */
export const KEEP_DEV_SERVERS_RUNNING_CHANGED_EVENT = 'keep-dev-servers-running-changed';
/** Window-local event for keeping separate Settings surfaces in sync. */
export const KEEP_DEV_SERVERS_RUNNING_LOCAL_CHANGED_EVENT =
  'shipstudio:keep-dev-servers-running-changed';

/** Dashboard visibility preference changed by a settings control or inline action. */
export interface DashboardVisibilityChangedDetail {
  key: 'slackCta';
  hidden: boolean;
}

function notifyDashboardVisibilityChanged(detail: DashboardVisibilityChangedDetail): void {
  window.dispatchEvent(
    new CustomEvent<DashboardVisibilityChangedDetail>(DASHBOARD_VISIBILITY_CHANGED_EVENT, {
      detail,
    })
  );
}

/**
 * Check if the Slack community CTA is hidden on the dashboard.
 */
export async function getSlackCtaHidden(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_slack_cta_hidden');
  } catch {
    return false;
  }
}

/**
 * Set whether the Slack community CTA is hidden (persisted across sessions).
 */
export async function setSlackCtaHidden(hidden: boolean): Promise<void> {
  try {
    await invoke('set_slack_cta_hidden', { hidden });
    notifyDashboardVisibilityChanged({ key: 'slackCta', hidden });
  } catch {
    // Silently fail
  }
}

/**
 * Check whether the terminal uses WebGL (GPU-accelerated) rendering. Defaults to true.
 * Users on macOS beta builds or certain GPU drivers may see corrupted glyphs with WebGL
 * and should disable this.
 */
export async function getTerminalGpuEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_terminal_gpu_enabled');
  } catch {
    return true;
  }
}

/**
 * Set whether the terminal uses WebGL rendering (persisted across sessions).
 * Takes effect for newly opened terminals.
 */
export async function setTerminalGpuEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_terminal_gpu_enabled', { enabled });
  } catch {
    // Silently fail
  }
}

// ============ Workspace toolbar layout ============

/** Whether workspace controls are consolidated into the window titlebar. */
export async function getCompactWorkspaceToolbarEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_compact_workspace_toolbar_enabled');
  } catch {
    return false;
  }
}

/** Persist the workspace toolbar layout and notify the active window immediately. */
export async function setCompactWorkspaceToolbarEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_compact_workspace_toolbar_enabled', { enabled });
    window.dispatchEvent(
      new CustomEvent<boolean>(COMPACT_WORKSPACE_TOOLBAR_CHANGED_EVENT, { detail: enabled })
    );
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Pinned projects ============

/** Whether the Projects sidebar has a Pinned group (and pin/unpin, pinned ⌘1…⌘9). */
export async function getPinnedProjectsEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_pinned_projects_enabled');
  } catch {
    return PINNED_PROJECTS_DEFAULT;
  }
}

/** Persist "Pinned projects" and tell this window at once. The saved pins are kept. */
export async function setPinnedProjectsEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_pinned_projects_enabled', { enabled });
    window.dispatchEvent(
      new CustomEvent<boolean>(PINNED_PROJECTS_ENABLED_CHANGED_EVENT, { detail: enabled })
    );
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Commit attribution ============

/**
 * Whether commits Ship Studio makes carry the `Made-With` attribution trailer.
 *
 * A trailer, never the subject line, so `git log --oneline` reads exactly as it
 * did before. Defaults to on — and to on when the read fails, matching the
 * backend, so a momentary failure never silently changes what goes into
 * somebody's history.
 */
export async function getCommitAttributionEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_commit_attribution_enabled');
  } catch {
    return true;
  }
}

/** Turn the `Made-With` commit trailer on or off. */
export async function setCommitAttributionEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_commit_attribution_enabled', { enabled });
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Written commit messages ============

/**
 * Whether pushing from Ship Studio asks an agent to write the commit message.
 *
 * Defaults to on, and to on when the read fails, matching the backend. A feed
 * of bare subject lines is the GitHub half forever, which is the state this
 * feature exists to improve on.
 */
export async function getTeamSharingEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_team_sharing_enabled');
  } catch {
    return true;
  }
}

/** Turn written commit messages on or off. */
export async function setTeamSharingEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_team_sharing_enabled', { enabled });
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Element breadcrumb ============

/** Whether the selected element's DOM breadcrumb is shown in the preview. */
export async function getElementBreadcrumbEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_element_breadcrumb_enabled');
  } catch {
    return true;
  }
}

/** Persist the element breadcrumb visibility preference and notify open previews. */
export async function setElementBreadcrumbEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_element_breadcrumb_enabled', { enabled });
    window.dispatchEvent(
      new CustomEvent<boolean>(ELEMENT_BREADCRUMB_ENABLED_CHANGED_EVENT, { detail: enabled })
    );
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Spotify widget (macOS-only, opt-in) ============

/** Whether the Spotify "now playing" sidebar widget is enabled. Defaults to false — opt-in. */
export async function getSpotifyWidgetEnabled(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_spotify_widget_enabled');
  } catch {
    return false;
  }
}

/** Persist the Spotify widget opt-in and notify the active window immediately. */
export async function setSpotifyWidgetEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_spotify_widget_enabled', { enabled });
    window.dispatchEvent(
      new CustomEvent<boolean>(SPOTIFY_WIDGET_ENABLED_CHANGED_EVENT, { detail: enabled })
    );
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

/** Whether dev servers stay alive while their project or Preview is hidden. */
export async function getKeepDevServersRunning(): Promise<boolean> {
  try {
    return await invoke<boolean>('get_keep_dev_servers_running');
  } catch {
    return true;
  }
}

/** Persist the opt-in and notify Settings surfaces in this window. */
export async function setKeepDevServersRunning(enabled: boolean): Promise<void> {
  try {
    await invoke('set_keep_dev_servers_running', { enabled });
    window.dispatchEvent(
      new CustomEvent<boolean>(KEEP_DEV_SERVERS_RUNNING_LOCAL_CHANGED_EVENT, { detail: enabled })
    );
  } catch {
    // Silently fail, matching the other non-critical UI preferences.
  }
}

// ============ Project thumbnails (auto-capture consent) ============

/**
 * Consent state for automatic project-thumbnail capture.
 * `null` = the user has never been asked (the in-app explainer is shown before
 * the first auto-capture), `true` = allowed, `false` = opted out or a capture
 * failed because macOS Screen Recording permission was denied.
 */
export type ThumbnailConsent = boolean | null;

/**
 * Get the project-thumbnail auto-capture consent. Falls back to `null`
 * (undecided) on error so auto-capture stays deferred rather than triggering
 * the macOS screen-recording prompt without context.
 */
export async function getThumbnailsEnabled(): Promise<ThumbnailConsent> {
  try {
    return await invoke<boolean | null>('get_thumbnails_enabled');
  } catch {
    return null;
  }
}

/** Set the project-thumbnail auto-capture consent (persisted across sessions). */
export async function setThumbnailsEnabled(enabled: boolean): Promise<void> {
  try {
    await invoke('set_thumbnails_enabled', { enabled });
  } catch {
    // Silently fail
  }
}

// ============ Projects root directory ============

/**
 * Get the projects root directory (absolute path). This is where Ship Studio
 * lists and creates projects. Falls back to the default `~/ShipStudio` when no
 * custom folder is configured.
 */
export async function getProjectsRoot(): Promise<string> {
  return invoke<string>('get_projects_root');
}

/**
 * Open a native folder picker for the projects folder. Returns the selected
 * absolute path, or `null` if the user cancelled. Does not persist — pass the
 * result to {@link setProjectsRoot}.
 */
export async function pickProjectsRoot(): Promise<string | null> {
  return invoke<string | null>('pick_projects_root');
}

/** Whether a custom (non-default) projects folder is currently configured. */
export async function isCustomProjectsRoot(): Promise<boolean> {
  try {
    return await invoke<boolean>('is_custom_projects_root');
  } catch {
    return false;
  }
}

/**
 * Set (or clear) the projects folder. Pass an empty string to reset to the
 * default `~/ShipStudio`. Throws (with a user-facing message) if the chosen path
 * isn't an existing, writable directory.
 */
export async function setProjectsRoot(path: string): Promise<void> {
  await invoke('set_projects_root', { path });
}

/** A project folder's eligibility for moving into a new projects folder. */
export interface MovableProjects {
  /** Projects that can be moved cleanly. */
  movable: string[];
  /** Projects whose name already exists in the destination. */
  collisions: string[];
  /** Projects currently open in a window or running a hot session. */
  open: string[];
}

/** One project skipped during a move, with a human-readable reason. */
export interface SkippedProject {
  name: string;
  reason: string;
}

/** Outcome of moving projects between folders. */
export interface MoveReport {
  moved: string[];
  skipped: SkippedProject[];
}

/** Preview which projects in `from` can be moved into `to`. */
export async function listMovableProjects(from: string, to: string): Promise<MovableProjects> {
  return invoke<MovableProjects>('list_movable_projects', { from, to });
}

/** Move project folders from one projects folder into another. */
export async function moveProjectsToRoot(from: string, to: string): Promise<MoveReport> {
  return invoke<MoveReport>('move_projects_to_root', { from, to });
}

/**
 * A Settings page a command asked to land on, consumed when Settings opens
 * (`lib/settingsPages.ts`). `general` and `experimental` are the old tabs'
 * names, both on Advanced now.
 */
export type SettingsTabRequest = SettingsPage | 'general' | 'experimental';
let settingsTabOnOpen: SettingsTabRequest | null = null;

/** Ask the next Settings open to show `tab` (e.g. ⌘K → "Accent color…"). */
export function requestSettingsTabOnOpen(tab: SettingsTabRequest) {
  settingsTabOnOpen = tab;
}

/** The requested tab, if any. Read on open; cleared on close (so a StrictMode
 *  double-run of the open effect still sees it). */
export function peekSettingsTabOnOpen(): SettingsTabRequest | null {
  return settingsTabOnOpen;
}

export function clearSettingsTabOnOpen() {
  settingsTabOnOpen = null;
}

/**
 * A part of a Settings tab a command asked to show, scrolled into view once
 * it renders (⌘K → "What new agents run on, and their model…" lands below the fold).
 * Taken once by the section itself.
 */
export type SettingsSectionRequest =
  | 'agent-defaults'
  | 'agent-usage'
  | 'agent-independence'
  | 'agent-admins'
  | 'agent-policy'
  | 'agent-on-its-own'
  | 'agent-disk'
  | 'agent-user-chrome'
  | 'agent-quiet'
  | 'agent-brief'
  | 'agent-low-power';
let settingsSectionOnOpen: SettingsSectionRequest | null = null;

export function requestSettingsSectionOnOpen(section: SettingsSectionRequest) {
  settingsSectionOnOpen = section;
}

/** The part asked for, without taking it: Settings opens on its page. */
export function peekSettingsSectionOnOpen(): SettingsSectionRequest | null {
  return settingsSectionOnOpen;
}

export function clearSettingsSectionOnOpen() {
  settingsSectionOnOpen = null;
}

/** Whether `section` was asked for; asking again is needed to see it twice. */
export function takeSettingsSectionRequest(section: SettingsSectionRequest): boolean {
  if (settingsSectionOnOpen !== section) return false;
  settingsSectionOnOpen = null;
  return true;
}
