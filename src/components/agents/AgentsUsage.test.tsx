import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { useUsageInventory } from './AgentsUsage';
import type { UsageInventory } from '../../lib/agentsUsage';
import { FULL_INVENTORY } from '../../harness/scenarios/agentsUsage';

afterEach(() => {
  cleanup();
  clearMocks();
});

function serve(inventory: unknown, calls: { cmd: string; args: unknown }[] = []) {
  mockIPC(
    (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'agents_usage_overview') return inventory as UsageInventory;
      return null;
    },
    { shouldMockEvents: true }
  );
  return calls;
}

function Probe() {
  const { inventory } = useUsageInventory();
  return <p>{inventory ? `${inventory.accounts.length} accounts` : 'loading'}</p>;
}

describe('the usage inventory', () => {
  it('reads the inventory once on mount', async () => {
    const calls = serve(FULL_INVENTORY);
    render(<Probe />);
    await screen.findByText(/accounts$/);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.filter((c) => c.cmd === 'agents_usage_overview')).toHaveLength(1);
  });
});
