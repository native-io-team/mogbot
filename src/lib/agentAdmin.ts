/**
 * Recently deleted agents (`agents::admin`, what is left of admins: removed
 * 17 Dec 2026). A deleted agent is kept 30 days, restorable.
 *
 * @module lib/agentAdmin
 */

import { invoke } from '@tauri-apps/api/core';
import type { Agent, AgentRef } from './agents';

/** Mirrors `admin::DeletedView`. */
export interface DeletedAgent {
  id: string;
  name: string;
  role: string;
  color: string;
  deletedAt: number;
  restorableUntil: number;
  deletedBy?: AgentRef;
}

export const recentlyDeleted = () => invoke<DeletedAgent[]>('agents_recently_deleted');

export const restoreAgent = (agentId: string) => invoke<Agent>('agents_restore', { agentId });

/** "Restorable for 12 more days", "Restorable until tomorrow". */
export function restorableLine(until: number, now = Date.now()): string {
  const days = Math.ceil((until - now) / 86_400_000);
  if (days <= 0) return 'Removed for good soon';
  if (days === 1) return 'Restorable until tomorrow';
  return `Restorable for ${days} more days`;
}
