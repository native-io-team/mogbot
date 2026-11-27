import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { MouseEvent } from 'react';
import { useProseLinks } from './useProseLinks';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ToastContext')>()),
  useOptionalToast: () => ({ showToast }),
}));

const OUTSIDE =
  "/Users/x/audit.html is outside this agent's folder and your projects, so it wasn't opened.";

async function click(href: string) {
  const { result } = renderHook(() => useProseLinks('site'));
  const a = document.createElement('a');
  a.setAttribute('href', href);
  result.current({
    target: a,
    metaKey: false,
    preventDefault: () => undefined,
  } as unknown as MouseEvent<HTMLElement>);
  await act(() => new Promise((r) => setTimeout(r, 0)));
}

afterEach(() => {
  clearMocks();
  showToast.mockClear();
});

describe('issue #86: a link to a local path outside the agent’s folder', () => {
  it('the refusal to open it toasts as expected, never as a bug', async () => {
    mockIPC((cmd) => {
      if (cmd === 'agents_open_path')
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejected command is a plain CommandError object
        return Promise.reject({ type: 'Other', message: OUTSIDE, expected: true });
    });
    await click('/Users/x/audit.html');
    expect(showToast).toHaveBeenCalledWith(OUTSIDE, 'error', undefined, { expected: true });
  });

  it('a real failure to open it is still reported', async () => {
    mockIPC((cmd) => {
      if (cmd === 'agents_open_path')
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejected command is a plain CommandError object
        return Promise.reject({ type: 'Other', message: 'Finder crashed' });
    });
    await click('/Users/x/audit.html');
    expect(showToast).toHaveBeenCalledWith('Finder crashed', 'error', undefined, {
      expected: false,
    });
  });
});
