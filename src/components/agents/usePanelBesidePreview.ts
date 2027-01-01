/**
 * A chat's panel while the preview pane is open (`lib/agentColumns`): with
 * no room beside the chat it is tucked behind its button rather than laid
 * over the chat, and stays "open" underneath, so closing the preview (or
 * widening the window) brings it back. Asked for from its button, it shows,
 * and the preview narrows for it.
 *
 * Tucked, the chat is told the panel is closed: its cards and its review bar
 * stay in the chat, where they can be answered.
 */
import { useCallback, useEffect, useMemo } from 'react';
import type { ActivityTarget, useActivityPanel } from './AgentActivity';
import { usePanelRoom } from './AgentPreviewContext';

type Panel = ReturnType<typeof useActivityPanel>;

export function usePanelBesidePreview(panel: Panel): Panel {
  const room = usePanelRoom();
  const tight = room?.tight ?? false;
  const asked = room?.asked ?? false;
  const setAsked = room?.setAsked;
  const open = panel.target !== null;
  const tucked = tight && !asked && open;
  // Closed again: the next preview finds no standing ask.
  useEffect(() => {
    if (asked && !open) setAsked?.(false);
  }, [asked, open, setAsked]);
  // Another chat's panel is its own question.
  useEffect(() => () => setAsked?.(false), [setAsked]);
  const { toggle, show } = panel.api;
  const ask = useCallback(
    (next: ActivityTarget) => {
      setAsked?.(true);
      // Tucked, it is open already: the button shows it, never closes it unseen.
      if (tucked) show(next);
      else toggle(next);
    },
    [setAsked, tucked, show, toggle]
  );
  const reveal = useCallback(
    (next: ActivityTarget) => {
      setAsked?.(true);
      show(next);
    },
    [setAsked, show]
  );
  const api = useMemo(
    () => ({ target: tucked ? null : panel.api.target, toggle: ask, show: reveal }),
    [tucked, panel.api.target, ask, reveal]
  );
  if (!tight) return panel;
  return { api, target: tucked ? null : panel.target, close: panel.close };
}
