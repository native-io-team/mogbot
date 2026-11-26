/**
 * Settings → Appearance → Advanced → "Suggest what to say next": whether Claude
 * Code guesses your next message and the composer offers it (lib/composerSuggestion).
 * Off by default. The Mac holds the choice (`get/set_composer_suggestions`) and
 * only asks Claude Code for a guess while it is on; a window follows the change
 * at once, and turning it off clears every guess already shown.
 *
 * @module lib/composerSuggestionSetting
 */

import { useEffect, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { clearComposerSuggestions } from './composerSuggestion';

let enabled = false;
let loaded = false;
const listeners = new Set<() => void>();

function apply(next: boolean) {
  if (next === enabled) return;
  enabled = next;
  if (!next) clearComposerSuggestions();
  for (const listener of listeners) listener();
}

export function composerSuggestionsEnabled(): boolean {
  return enabled;
}

/** Read the saved choice once. */
export function loadComposerSuggestionsSetting() {
  if (loaded) return;
  loaded = true;
  void invoke<boolean>('get_composer_suggestions')
    .then((saved) => apply(saved === true))
    .catch(() => {
      /* unreadable: off */
    });
}

/** Choose: applies at once, then saves; puts the old choice back if saving fails. */
export async function setComposerSuggestionsEnabled(next: boolean): Promise<void> {
  const before = enabled;
  apply(next);
  try {
    await invoke('set_composer_suggestions', { enabled: next });
  } catch (error) {
    apply(before);
    throw error;
  }
}

export function useComposerSuggestionsEnabled(): boolean {
  useEffect(loadComposerSuggestionsSetting, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    composerSuggestionsEnabled,
    composerSuggestionsEnabled
  );
}

/** Test-only: forget module state. */
export function __resetComposerSuggestionsSettingForTests() {
  enabled = false;
  loaded = false;
  listeners.clear();
}
