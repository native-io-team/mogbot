/**
 * The Chrome all the agents used to share (`agent_browser::leftover`): the
 * sites it may still be signed in to, and deleting it. Agents work in the
 * user's own Chrome now, so what's left is the user's to clear.
 *
 * @module lib/sharedBrowser
 */

import { invoke } from '@tauri-apps/api/core';

export interface SharedBrowser {
  exists: boolean;
  /** Null: this computer couldn't list them. */
  sites: string[] | null;
  /** A confirmed delete left part of it on disk; the same button finishes it. */
  unfinished?: boolean;
}

/** There is something of it here to show and delete. */
export const sharedBrowserHere = (b: SharedBrowser | null | undefined): b is SharedBrowser =>
  !!b && (b.exists || !!b.unfinished);

export const getSharedBrowser = () => invoke<SharedBrowser>('agents_shared_browser');

/** Deletes what the confirm showed: a browser, or a site in it, new since then stops it. */
export const clearSharedBrowser = (shown: SharedBrowser) =>
  invoke<SharedBrowser>('agents_shared_browser_clear', {
    existed: shown.exists,
    seen: shown.sites,
  });

export const SHARED_BROWSER_TITLE = 'Shared agents’ browser';

/** What it is, and what's in it, in a line or two. */
export function sharedBrowserLine(b: SharedBrowser): string {
  if (!b.exists)
    return 'Deleting it didn’t finish: part of it is still on this computer, maybe with sign-ins in it.';
  const what =
    'A Chrome all your agents shared. They use your own Chrome now, but this one is kept';
  if (b.sites === null)
    return `${what}, with any sign-ins still in it. Its sites couldn’t be listed.`;
  if (b.sites.length === 0) return `${what}. No sites were found in it.`;
  return `${what}, and may still be signed in to:`;
}

/** Beside a newer profile, what an earlier delete left. Null when there's none. */
export const alsoLeftLine = (b: SharedBrowser): string | null =>
  b.exists && b.unfinished
    ? 'An earlier delete didn’t finish, and what it left may still hold sign-ins. Deleting it now takes that too.'
    : null;

/** On deleting an agent: what that doesn't sign out of. Null when there's nothing to say. */
export function staysSignedInLine(b: SharedBrowser | null | undefined): string | null {
  if (b && !b.exists && b.unfinished)
    return 'Deleting the browser your agents shared didn’t finish, so it may still hold sign-ins.';
  if (!b?.exists || b.sites?.length === 0) return null;
  const n = b.sites?.length;
  const where = n == null ? 'any sites it was signed in to' : n === 1 ? b.sites![0] : `${n} sites`;
  return `The browser your agents shared may stay signed in to ${where}. Deleting one agent doesn’t change that.`;
}
