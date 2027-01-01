/**
 * For tests: a chat's worth of the activity panel around a row or a reply,
 * so clicking "View" or "Worked 6 min · 3 steps" opens the panel as it does
 * in `AgentChat` and `RoomChat`.
 *
 * @module components/agents/activityTestChat
 */

import type { ReactElement, ReactNode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { Agent, AgentMessage, TurnWork } from '../../lib/agents';
import { __resetAgentsStore, refreshAgents } from '../../lib/agentsStore';
import { TurnChatterContext, type TurnChatterLines } from './AgentWork';
import { ActivityPanel, ActivityProvider, useActivityPanel } from './AgentActivity';

// jsdom has none; the panel follows its bottom with one (`useFollowBottom`).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function ActivityChat({ children, messages }: { children: ReactNode; messages: AgentMessage[] }) {
  const panel = useActivityPanel('test');
  return (
    <ActivityProvider value={panel.api}>
      {children}
      {panel.target && (
        <ActivityPanel target={panel.target} messages={messages} onClose={panel.close} />
      )}
    </ActivityProvider>
  );
}

/** `render`, inside a chat: `rerender` keeps the chat around what it draws. */
export const renderInChat = (
  ui: ReactElement,
  messages: AgentMessage[] = [],
  /** What it said on the way and how a teammate's chat opens, as the chat provides them. */
  chatter: TurnChatterLines = { byAnchor: new Map(), live: [] }
) =>
  render(ui, {
    wrapper: ({ children }) => (
      <TurnChatterContext.Provider value={chatter}>
        <ActivityChat messages={messages}>{children}</ActivityChat>
      </TurnChatterContext.Provider>
    ),
  });

/**
 * Puts a working agent in the store, as the Mac reports it: the panel reads
 * a live turn from there, never from the row that opened it.
 */
export async function seedWorking(
  agent: Agent,
  work: TurnWork,
  activity: string | null,
  others: unknown[] = []
) {
  mockIPC(
    (cmd) =>
      cmd === 'agents_overview'
        ? {
            agents: [{ ...agent, status: { state: 'working', activity, work } }, ...others],
            engineReady: true,
          }
        : null,
    { shouldMockEvents: true }
  );
  await act(async () => {
    await refreshAgents();
  });
}

/** Before each test: the panel reads the store, which listens for the Mac's events. */
export const enterChat = () => mockIPC(() => null, { shouldMockEvents: true });

/**
 * After each test, in this order: unmounted while the event mocks are still
 * there, so the store stops listening cleanly.
 */
export function leaveChat() {
  cleanup();
  __resetAgentsStore();
  clearMocks();
}
