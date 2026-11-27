/**
 * ⌘K → signing in to sites (#68, #69): agents sign in only in the user's own
 * Chrome now, so the entry that once opened the agents' own browser and the
 * phone's sign-in says so and lands on Settings → Chrome.
 */

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { useAppCommands } from './useAppCommands';
import { _reset, getSnapshot } from './registry';
import { clearSettingsTabOnOpen, peekSettingsTabOnOpen } from '../lib/settings';

const openModal = vi.hoisted(() => vi.fn());
vi.mock('../contexts/ModalContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ModalContext')>()),
  useOpenModal: () => openModal,
  useModal: () => ({ isOpen: false, open: () => {}, close: () => {}, toggle: () => {} }),
}));

const noop = () => {};

function mount() {
  renderHook(() =>
    useAppCommands({
      currentProject: null,
      pinnedPaths: [],
      handleSelectProject: noop,
      handleBackToProjects: noop,
      handleCreateProject: noop,
      handleCreateProjectFromUrl: noop,
      handleImportProject: noop,
      handleImportLocalFolder: noop,
      handleGitHubConnect: noop,
      handleRestartDevServer: noop,
      handleStartDevServer: noop,
      handleStopDevServer: noop,
      isDevServerRunning: () => false,
      isEducationMode: false,
      setIsEducationMode: noop,
      compactWorkspaceToolbarEnabled: false,
      setCompactWorkspaceToolbarEnabled: noop,
      showToast: noop,
    })
  );
}

beforeEach(() => {
  _reset();
  clearSettingsTabOnOpen();
  openModal.mockClear();
  mockIPC(() => null, { shouldMockEvents: true });
});
afterEach(() => {
  cleanup();
  clearMocks();
});

describe('⌘K: signing in to sites for your agents', () => {
  it('names what it opens now, never the agents’ browser or the phone', () => {
    mount();
    const command = getSnapshot().find((c) => c.id === 'agents.ownBrowser');
    expect(command?.title).toBe('Signing in to sites for your agents…');
    const words = [command?.title, ...(command?.keywords ?? [])].join(' ').toLowerCase();
    expect(words).not.toContain('agents’ browser');
    expect(words).not.toContain('phone');
    expect(words).toContain('sign in');
  });

  it('opens Settings on the Chrome page', () => {
    mount();
    const command = getSnapshot().find((c) => c.id === 'agents.ownBrowser');
    void command?.run();
    expect(peekSettingsTabOnOpen()).toBe('chrome');
    expect(openModal).toHaveBeenCalledWith('settings');
  });
});
