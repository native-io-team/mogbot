import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { ModalProvider } from '../../contexts/ModalContext';
import { remoteStatus } from '../../harness/scenarios/remote';
import { RemoteAccessSettingsPanel } from './RemoteAccessModal';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ToastContext')>()),
  useOptionalToast: () => ({ showToast }),
}));

const CANCELLED = 'Cancelled — nothing was changed.';
// Live, on battery with the lid mode off: "Keep running with the lid closed" is offered.
const LIVE = remoteStatus({
  enabled: true,
  serverRunning: true,
  tailscale: { state: 'connected', dnsName: 'studio-mac.tail1234.ts.net' },
  funnelOn: true,
  linkMasked: 'https://studio-mac.tail1234.ts.net/x/mcp/3f9c••••',
  reachability: { state: 'reachable' },
  keepAwake: true,
  everConnected: true,
  pushPin: 'set',
});

async function lidFails(error: unknown) {
  mockIPC((cmd) => {
    if (cmd === 'get_remote_access_status') return LIVE;
    if (cmd === 'get_remote_audit') return [];
    if (cmd === 'get_dashboard_projects') return [];
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejected command is a plain CommandError object
    if (cmd === 'set_lid_closed_mode') return Promise.reject(error);
    return null;
  });
  showToast.mockClear();
  render(
    <ModalProvider>
      <RemoteAccessSettingsPanel />
    </ModalProvider>
  );
  await act(() => new Promise((r) => setTimeout(r, 0)));
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'Keep running with the lid closed' })[0]);
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

afterEach(() => clearMocks());

describe('issue #71: Remote access actions', () => {
  it('a cancelled admin prompt (lid closed) toasts as expected, never as a bug', async () => {
    await lidFails({ type: 'Other', message: CANCELLED, expected: true });
    expect(showToast).toHaveBeenCalledWith(CANCELLED, 'error', undefined, { expected: true });
  });

  it('a real failure is still reported', async () => {
    await lidFails({ type: 'Other', message: 'pmset failed' });
    expect(showToast).toHaveBeenCalledWith('pmset failed', 'error', undefined, {
      expected: false,
    });
  });
});
