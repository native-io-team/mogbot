import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useComposerAttachments } from './useComposerAttachments';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

const inspectFiles = vi.hoisted(() => vi.fn());
vi.mock('../../lib/agents', async (orig) => ({
  ...(await orig<typeof import('../../lib/agents')>()),
  inspectFiles,
}));

describe('the composer’s attachment refusals', () => {
  // Issue #105: "… is a folder" is a refusal by design; it reached telemetry as a bug.
  it('says a folder was refused on purpose', async () => {
    inspectFiles.mockRejectedValue({
      type: 'Other',
      message: 'Files is a folder. Attach the files inside it instead.',
      expected: true,
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useComposerAttachments(onError));
    await act(async () => {
      await result.current.addPaths(['/Users/x/Files']);
    });
    expect(onError).toHaveBeenCalledWith(
      'Files is a folder. Attach the files inside it instead.',
      true
    );
  });

  it('does not say so for a real failure', async () => {
    inspectFiles.mockRejectedValue({ type: 'Other', message: 'Disk error' });
    const onError = vi.fn();
    const { result } = renderHook(() => useComposerAttachments(onError));
    await act(async () => {
      await result.current.addPaths(['/Users/x/a.txt']);
    });
    expect(onError).toHaveBeenCalledWith('Disk error', false);
  });
});
