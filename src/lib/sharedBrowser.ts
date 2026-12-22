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
}

export const getSharedBrowser = () => invoke<SharedBrowser>('agents_shared_browser');

/** Deletes it. `seen`: the sites the confirm listed; a new one since stops it. */
export const clearSharedBrowser = (seen: string[] | null) =>
  invoke<SharedBrowser>('agents_shared_browser_clear', { seen });

export const SHARED_BROWSER_TITLE = 'Shared agents’ browser';

/** What it is, and what's in it, in a line or two. */
export function sharedBrowserLine(b: SharedBrowser): string {
  const what =
    'A Chrome all your agents shared. They use your own Chrome now, but this one is kept';
  if (b.sites === null)
    return `${what}, with any sign-ins still in it. Its sites couldn’t be listed.`;
  if (b.sites.length === 0) return `${what}. No sites were found in it.`;
  return `${what}, and may still be signed in to:`;
}

/** On deleting an agent: what that doesn't sign out of. Null when there's nothing to say. */
export function staysSignedInLine(b: SharedBrowser | null | undefined): string | null {
  if (!b?.exists || b.sites?.length === 0) return null;
  const n = b.sites?.length;
  const where = n == null ? 'any sites it was signed in to' : n === 1 ? b.sites![0] : `${n} sites`;
  return `The browser your agents shared may stay signed in to ${where}. Deleting one agent doesn’t change that.`;
}
