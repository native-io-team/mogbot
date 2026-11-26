import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockIPC } from '@tauri-apps/api/mocks';

const logged = vi.hoisted(() => vi.fn());
vi.mock('./logger', () => ({
  logger: { error: logged, warn: vi.fn(), info: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}));

import { __resetAgentsStore, refreshAgents } from './agentsStore';

// Issue #63: a failed command is a plain object; String() of it is "[object Object]".
describe('a failed read says what failed', () => {
  afterEach(() => __resetAgentsStore());

  it('logs the overview’s real error, not "[object Object]"', async () => {
    mockIPC((cmd) => {
      if (cmd === 'agents_overview') {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejected command is a plain CommandError object
        throw { type: 'Other', message: 'The agents file is unreadable' };
      }
      return undefined;
    });
    await refreshAgents();
    const call = logged.mock.calls.find(([m]) => m === '[Agents] overview failed') as
      | [string, unknown]
      | undefined;
    expect(call?.[1]).toEqual({ error: 'The agents file is unreadable' });
  });
});
