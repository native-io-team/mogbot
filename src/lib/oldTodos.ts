/**
 * To-dos from before this update (`agents/old_todos.rs`): the old app-kept
 * task list, frozen. Shown once per agent as one bar above the composer; Keep in
 * memory or Clear, and nothing restarts on its own.
 *
 * @module lib/oldTodos
 */

import { invoke } from '@tauri-apps/api/core';

export interface OldTodos {
  count: number;
  /** The open lines' titles, oldest first. */
  titles: string[];
}

export const getOldTodos = (agentId: string) =>
  invoke<OldTodos | null>('agents_old_todos', { agentId });

export const answerOldTodos = (agentId: string, keep: boolean) =>
  invoke<void>('agents_old_todos_answer', { agentId, keep });

/** "3 to-dos from before this update". */
export function oldTodosTitle(count: number): string {
  return count === 1
    ? '1 to-do from before this update'
    : `${count} to-dos from before this update`;
}

export const OLD_TODOS_WORDS = {
  /** The bar's second line. */
  detail: 'Agents keep their own to-do lists now. None of these will start again on its own.',
  keep: 'Keep in memory',
  clear: 'Clear',
  show: 'Show them',
  hide: 'Hide them',
} as const;
