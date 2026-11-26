/**
 * A refusal the app means to show is shown as an error but never filed as a
 * bug, however the call site passes it on: as formatted words (approval
 * answers, #99; a project's conversation, #98), through `useAsyncState`'s
 * Error (Slack settings, #97), or through the attachment picker's string
 * callback (#105). A real failure is still filed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../lib/errorReporting', () => ({ reportError: vi.fn() }));
vi.mock('../lib/agents', async (real) => ({
  ...(await real<typeof import('../lib/agents')>()),
  inspectFiles: vi.fn(),
}));

import { reportError } from '../lib/errorReporting';
import { inspectFiles } from '../lib/agents';
import { asCommandError, formatCommandError, type CommandError } from '../lib/errors';
import { useToasts } from './useToasts';
import { useAsyncState } from './useAsyncState';
import { useComposerAttachments } from '../components/agents/useComposerAttachments';

const refusal = (message: string): CommandError => ({ type: 'Other', message, expected: true });
const failure = (message: string): CommandError => ({ type: 'Other', message });

function toasts() {
  return renderHook(() => useToasts()).result;
}

describe('expected refusals in error toasts', () => {
  beforeEach(() => {
    vi.mocked(reportError).mockClear();
    vi.mocked(inspectFiles).mockReset().mockResolvedValue([]);
  });

  it('an approval answer the Mac refused is shown and not filed (#99, #98)', () => {
    const t = toasts();
    act(() => {
      // What AgentChat, AgentRequests, AgentAdmin, AgentsTeamView, RoomChat,
      // TeamSetupCard and SessionAgentChat do with a caught error.
      t.current.showToast(
        formatCommandError(asCommandError(refusal('That import has already ended.'))),
        'error'
      );
      t.current.showToast(
        formatCommandError(asCommandError(refusal("That project isn't in your projects."))),
        'error'
      );
    });
    expect(t.current.toasts.map((x) => [x.message, x.type])).toEqual([
      ['That import has already ended.', 'error'],
      ["That project isn't in your projects.", 'error'],
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a Slack token the Mac refused is shown and not filed (#97)', async () => {
    const t = toasts();
    const words =
      "That isn't the token this needs. Copy the User OAuth Token: it starts with xoxp-.";
    const { result } = renderHook(() =>
      // invoke() rejects with the tagged object itself, not an Error.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      useAsyncState(() => Promise.reject(refusal(words)), {
        onError: (e: Error) => t.current.showToast(e.message, 'error'),
      })
    );
    await act(() => result.current.execute().catch(() => undefined));
    expect(t.current.toasts[0]).toMatchObject({ message: words, type: 'error' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("the attachment picker's refusals are shown and not filed (#105)", async () => {
    const t = toasts();
    vi.mocked(inspectFiles).mockRejectedValueOnce(
      refusal('Fichiers is a folder. Attach the files inside it instead.')
    );
    const { result } = renderHook(() =>
      useComposerAttachments((message: string) => t.current.showToast(message, 'error'))
    );
    await act(() => result.current.addPaths(['/x/Fichiers']));
    await act(() => result.current.addPaths(Array.from({ length: 40 }, (_, i) => `/x/${i}`)));
    expect(t.current.toasts.map((x) => x.message)).toEqual([
      'Fichiers is a folder. Attach the files inside it instead.',
      expect.stringMatching(/^You can attach up to \d+ files at a time\.$/),
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a real failure is still filed, by any of those paths', async () => {
    const t = toasts();
    act(() =>
      t.current.showToast(formatCommandError(asCommandError(failure('disk full'))), 'error')
    );
    vi.mocked(inspectFiles).mockRejectedValueOnce(failure('permission denied'));
    const { result } = renderHook(() =>
      useComposerAttachments((message: string) => t.current.showToast(message, 'error'))
    );
    await act(() => result.current.addPaths(['/x/a']));
    expect(vi.mocked(reportError).mock.calls.map(([r]) => r.message)).toEqual([
      'disk full',
      'permission denied',
    ]);
  });
});
