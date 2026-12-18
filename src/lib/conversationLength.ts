/**
 * How long a conversation may grow before it's summarised, for every agent
 * (`agents/length.rs`): 400k by default, or the model's whole window. Read
 * once and shared by every chip, tidy line and the Settings row; read again
 * whenever it changes, from here or anywhere else.
 *
 * @module lib/conversationLength
 */
import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { ContextFill } from './agents';

export type ConversationLength = 'standard' | 'full';

/** Mirrors `length::EVENT`. */
export const LENGTH_EVENT = 'agents-conversation-length-changed';

/** Mirrors `length::STANDARD_WINDOW`. */
export const STANDARD_WINDOW = 400_000;

/** Mirrors `tidy::TIDY_TOKENS`: on 400k, the app tidies between turns from here. */
export const TIDY_TOKENS = 200_000;

export const LENGTH_TITLE = 'Conversation length';
export const LENGTH_DETAIL =
  'When a long chat is summarised, for every agent. Each message re-reads the whole conversation, so the full 1M can cost up to 2.5× more per message.';

let current: ConversationLength | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: ConversationLength) {
  current = next;
  for (const l of listeners) l();
}

function load() {
  loading ??= invoke<ConversationLength>('agents_conversation_length')
    .then(publish)
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

let unlisten: Promise<() => void> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  unlisten ??= listen(LENGTH_EVENT, () => void load()).catch(() => () => {});
  return () => listeners.delete(listener);
}

/** The choice, or null until the app has said. */
export function useConversationLength(): ConversationLength | null {
  const value = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (current === null) void load();
  }, []);
  return value;
}

/** Saves the choice: shown at once, put back if the app refuses it. */
export async function setConversationLength(length: ConversationLength): Promise<void> {
  const before = current;
  publish(length);
  try {
    publish(await invoke<ConversationLength>('agents_set_conversation_length', { length }));
  } catch (e) {
    if (before) publish(before);
    throw e;
  }
}

/** Where this conversation is summarised: 400k, or less on a smaller model. */
export function lengthLimit(length: ConversationLength, fill: Pick<ContextFill, 'window'>): number {
  return length === 'standard' ? Math.min(STANDARD_WINDOW, fill.window) : fill.window;
}

/** Whether the choice changes anything on this model (a 1M one, not 200k). */
export function lengthMatters(fill: Pick<ContextFill, 'window'>): boolean {
  return fill.window > STANDARD_WINDOW;
}

/** "400k", "1M", "120k", "8.4k": the chip's sizes. */
export function tokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** For tests: forget what was read. */
export function resetConversationLength() {
  current = null;
  loading = null;
}
