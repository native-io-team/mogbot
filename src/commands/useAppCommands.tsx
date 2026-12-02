import { PAIR_YOUR_PHONE } from '../../packages/companion-protocol/src/pairWords';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { projectShortcutOrder } from '../hooks/useProjectNumberShortcuts';
import { useCommands } from './useCommands';
import { useMigrationCommands } from './useMigrationCommands';
import { useIssueReportCommands } from './useIssueReportCommands';
import { useThemeCommands } from './useThemeCommands';
import { useSettingsPageCommands } from './useSettingsPageCommands';
import { useAccountCommands } from './useAccountCommands';
import type { PaletteCtx } from './types';
import { useModal, useOpenModal } from '../contexts/ModalContext';
import { getDashboardProjects, type DashboardProject, type Project } from '../lib/project';
import { sessionRegistry } from '../lib/sessionRegistry';
import { UPDATES_ENABLED } from '../lib/updater';
import { checkForUpdatesNow, updateCheckMessage } from '../lib/updateStore';
import { HAS_CHANGELOG } from '../components/dashboard/Changelog';
import { requestQuit } from '../lib/agentsDesktop';
import { checkIdeAvailability, openInIde, openInFinder } from '../lib/ide';
import { logger } from '../lib/logger';
import { kbd } from '../lib/shortcuts';
import { basename } from '../lib/paths';
import { requestPairOnOpen } from '../lib/companion';
import { COMPANION_INSTALL_ENABLED, requestInstallOnOpen } from '../lib/companionInstall';
import { fileManagerName } from '../lib/setup';
import { BRAND } from '../lib/brand';
import { requestSettingsSectionOnOpen, requestSettingsTabOnOpen } from '../lib/settings';
import { checkSlackNow } from '../lib/slack';
import { requestAccountsOnOpen, requestSwitcher } from '../lib/agentAccounts';
import {
  CodeIcon,
  CloseIcon,
  CursorIcon,
  FolderOpenIcon,
  GlobeIcon,
  MobileIcon,
  HomeIcon,
  PanelLeftIcon,
  PlusIcon,
  ResetIcon,
  SharedLibraryIcon,
  SettingsIcon,
} from '@/components/icons';

/**
 * End-to-end smoke-test commands — wired to the real AppContents handlers.
 *
 * This hook is called once from `AppContents` and fans out into multiple
 * `useCommands` contributions. In the long-term shape each feature hook
 * (`useDevServer`, `useBranchManagement`, …) should contribute its own
 * `useXxxCommands.tsx` companion; this file is the bootstrap and doubles
 * as the canonical example to copy.
 */
export interface UseAppCommandsParams {
  currentProject: Project | null;
  /** Pinned project paths in sidebar order (for the "Projects" tab). */
  pinnedPaths: readonly string[];
  /** Opens a project (wired to the same handler the sidebar uses). */
  handleSelectProject: (project: Project) => void | Promise<void>;
  handleBackToProjects: () => void;
  handleCreateProject: () => void;
  /** New Project, opened on its From a URL tab. */
  handleCreateProjectFromUrl: () => void;
  handleImportProject: () => void;
  handleImportLocalFolder: () => void | Promise<void>;
  handleGitHubConnect: () => void | Promise<void>;
  handleRestartDevServer: () => Promise<void> | void;
  /** Start the dev server on demand (used when it isn't running). */
  handleStartDevServer: () => Promise<void> | void;
  /** Stop the current project's dev server. */
  handleStopDevServer: (projectPath: string) => Promise<void> | void;
  /** Predicate: is a dev server currently tracked for the given project? */
  isDevServerRunning: (projectPath: string) => boolean;
  /** Current education-mode state, so the command can read "Enter" vs "Exit". */
  isEducationMode: boolean;
  setIsEducationMode: (mode: boolean) => void;
  compactWorkspaceToolbarEnabled: boolean;
  setCompactWorkspaceToolbarEnabled: (enabled: boolean) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export function useAppCommands({
  currentProject,
  pinnedPaths,
  handleSelectProject,
  handleBackToProjects,
  handleCreateProject,
  handleCreateProjectFromUrl,
  handleImportProject,
  handleImportLocalFolder,
  handleGitHubConnect,
  handleRestartDevServer,
  handleStartDevServer,
  handleStopDevServer,
  isDevServerRunning,
  isEducationMode,
  setIsEducationMode,
  compactWorkspaceToolbarEnabled,
  setCompactWorkspaceToolbarEnabled,
  showToast,
}: UseAppCommandsParams) {
  const openModal = useOpenModal();

  useMigrationCommands({ openCreateFromUrl: handleCreateProjectFromUrl });
  useIssueReportCommands();
  useThemeCommands();
  useSettingsPageCommands();
  useAccountCommands();

  // IDE availability — fetched once so we can hide commands for tools the
  // user doesn't have installed. A silent failure leaves both enabled
  // (palette will surface the "not installed" error as a toast on run).
  const [ide, setIde] = useState<{ vscode: boolean; cursor: boolean }>({
    vscode: true,
    cursor: true,
  });
  useEffect(() => {
    let cancelled = false;
    checkIdeAvailability()
      .then((r) => {
        if (!cancelled) setIde(r);
      })
      .catch((err) =>
        logger.warn('[useAppCommands] checkIdeAvailability failed', { error: String(err) })
      );
    return () => {
      cancelled = true;
    };
  }, []);

  const runIde = useCallback(
    (which: 'vscode' | 'cursor') => async () => {
      if (!currentProject) return;
      try {
        await openInIde(currentProject.path, which);
      } catch (err) {
        showToast(`Could not open in ${which === 'vscode' ? 'VS Code' : 'Cursor'}`, 'error');
        logger.warn('[useAppCommands] openInIde failed', { ide: which, error: String(err) });
      }
    },
    [currentProject, showToast]
  );

  const runFinder = useCallback(async () => {
    if (!currentProject) return;
    try {
      await openInFinder(currentProject.path);
    } catch (err) {
      showToast(`Could not reveal in ${fileManagerName()}`, 'error');
      logger.warn('[useAppCommands] openInFinder failed', { error: String(err) });
    }
  }, [currentProject, showToast]);

  const runCheckUpdates = useCallback(async () => {
    const outcome = await checkForUpdatesNow({ manual: true });
    const message = updateCheckMessage(outcome);
    if (outcome.kind === 'failed') {
      logger.warn('[useAppCommands] update check failed', { error: outcome.message });
    }
    showToast(message.text, message.tone);
  }, [showToast]);

  // Wrappers to keep `run` type Promise<void> | void clean for the registry.
  // When nothing is running, "restart" degrades to a plain start — same
  // behavior as selecting the Preview tab while stopped.
  const restart = useCallback(() => {
    if (!currentProject) return;
    if (!isDevServerRunning(currentProject.path)) {
      void handleStartDevServer();
      return;
    }
    void handleRestartDevServer();
  }, [currentProject, isDevServerRunning, handleStartDevServer, handleRestartDevServer]);

  // Subscribe to the session registry so the project list updates when live
  // sessions come and go. The returned key is a newline-joined, sorted list
  // of active paths — it changes iff the set of active paths changes, which
  // is exactly when we need to re-register project commands.
  const activePathsKey = useSyncExternalStore(sessionRegistry.subscribeSimple, () =>
    sessionRegistry
      .snapshotAll()
      .map((s) => s.projectPath)
      .sort()
      .join('\n')
  );

  // Full ~/ShipStudio project listing, sorted by last_opened (desc) by the
  // backend. Refetched when pinnedPaths changes (proxy for pin/create/import)
  // and each time the palette opens: a first fetch that failed or ran before
  // the projects were there left every unpinned project unfindable (#28).
  const paletteOpen = useModal('commandPalette').isOpen;
  const [allProjects, setAllProjects] = useState<DashboardProject[]>([]);
  useEffect(() => {
    let cancelled = false;
    getDashboardProjects()
      .then((list) => {
        if (!cancelled) setAllProjects(list);
      })
      .catch((err) =>
        logger.warn('[useAppCommands] getDashboardProjects failed', { error: String(err) })
      );
    return () => {
      cancelled = true;
    };
  }, [pinnedPaths.length, paletteOpen]);

  // ── Project switch commands — visible in both Home and Project contexts.
  // Order:
  //   1. Pinned (sidebar order)
  //   2. The rest of ~/ShipStudio, sorted by last_opened (desc)
  //   3. Any live external session not seen above
  // Each carries the ⌘1…⌘9 key it is on, if any (`projectShortcutOrder`).
  useCommands(() => {
    const pinSet = new Set(pinnedPaths);
    const seen = new Set(pinnedPaths);

    // Defensive sort by last_opened desc (nulls last) in case the
    // backend's ordering drifts. Untouched projects fall through to path
    // order so the list is stable across renders.
    const recent = allProjects
      .filter((p) => !pinSet.has(p.path))
      .sort((a, b) => {
        const at = a.last_opened ?? 0;
        const bt = b.last_opened ?? 0;
        if (bt !== at) return bt - at;
        return a.path.localeCompare(b.path);
      });
    for (const p of recent) seen.add(p.path);

    const activePaths = activePathsKey ? activePathsKey.split('\n').filter(Boolean) : [];
    const externalActive = activePaths.filter((p) => !seen.has(p)).sort();

    const currentPath = currentProject?.path ?? null;

    // The key each project is on: the same order ⌘1…⌘9 use (pinned, then
    // active sessions), so the palette never names a key that opens another.
    const keyed = projectShortcutOrder(pinnedPaths).slice(0, 9);
    const shortcutFor = (path: string) => {
      const i = keyed.indexOf(path);
      return i >= 0 ? kbd('mod', String(i + 1)) : undefined;
    };
    const pinnedEntries = pinnedPaths.map((path) => ({
      path,
      name: basename(path),
      shortcut: shortcutFor(path),
    }));
    const recentEntries = recent.map((p) => ({
      path: p.path,
      name: p.name,
      shortcut: shortcutFor(p.path),
    }));
    const externalEntries = externalActive.map((path) => ({
      path,
      name: basename(path),
      shortcut: shortcutFor(path),
    }));

    return [...pinnedEntries, ...recentEntries, ...externalEntries]
      .filter(({ path }) => path !== currentPath)
      .map(({ path, name, shortcut }) => ({
        id: `project.goto.${path}`,
        title: name,
        subtitle: path,
        icon: <FolderOpenIcon size={14} />,
        category: 'project' as const,
        keywords: [path],
        shortcut,
        run: () => void handleSelectProject({ name, path, thumbnail: null }),
      }));
  }, [pinnedPaths, activePathsKey, allProjects, currentProject?.path, handleSelectProject]);

  // Home-context commands
  useCommands(
    () => [
      {
        id: 'project.create',
        title: 'Create new project',
        icon: <PlusIcon size={14} />,
        category: 'action',
        when: 'home',
        keywords: ['new'],
        run: handleCreateProject,
      },
      {
        id: 'project.import.github',
        title: 'Import from GitHub',
        icon: <CodeIcon size={14} />,
        category: 'action',
        when: 'home',
        keywords: ['clone', 'repo'],
        run: handleImportProject,
      },
      {
        id: 'project.import.local',
        title: 'Import local folder',
        icon: <FolderOpenIcon size={14} />,
        category: 'action',
        when: 'home',
        keywords: ['import', 'folder', 'local', 'existing'],
        run: () => void handleImportLocalFolder(),
      },
      {
        id: 'github.connect',
        title: 'Connect GitHub account',
        icon: <CodeIcon size={14} />,
        category: 'action',
        when: 'home',
        keywords: ['auth', 'login', 'sign in'],
        run: () => void handleGitHubConnect(),
      },
      {
        id: 'settings.compactWorkspaceToolbar',
        title: compactWorkspaceToolbarEnabled
          ? 'Use classic workspace toolbar'
          : 'Use compact workspace toolbar',
        icon: <PanelLeftIcon size={14} />,
        category: 'settings',
        keywords: ['compact', 'toolbar', 'topbar', 'layout', 'single row'],
        run: () => setCompactWorkspaceToolbarEnabled(!compactWorkspaceToolbarEnabled),
      },
      {
        id: 'settings.accentColor',
        title: 'Accent color…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['accent', 'colour', 'color', 'theme', 'appearance', 'chief of staff'],
        run: () => {
          requestSettingsTabOnOpen('appearance');
          openModal('settings');
        },
      },
      {
        id: 'settings.changelog',
        title: 'What’s new',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['changelog', 'release'],
        when: () => HAS_CHANGELOG,
        run: () => openModal('changelog'),
      },
      {
        id: 'settings.checkUpdates',
        title: 'Check for updates',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        when: () => UPDATES_ENABLED,
        keywords: ['version', 'upgrade'],
        run: () => void runCheckUpdates(),
      },
      {
        id: 'agents.desktopSettings',
        title: 'Menu bar icon and quick message shortcut…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'agents',
          'tray',
          'menu bar',
          'hotkey',
          'shortcut',
          'quick entry',
          'option space',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          openModal('settings');
        },
      },
      {
        id: 'agents.ownBrowser',
        // Agents sign in to sites only in the user's own Chrome now; the
        // agents' own browser and its phone sign-in are gone (#68, #69).
        title: 'Signing in to sites for your agents…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['agents', 'browser', 'chrome', 'sign in', 'log in', 'google', 'signed in'],
        run: () => {
          requestSettingsTabOnOpen('chrome');
          openModal('settings');
        },
      },
      {
        id: 'agents.userChrome',
        title: 'Let agents use your Chrome (Claude Code or Codex)…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'agents',
          'browser',
          'chrome',
          'extension',
          'codex',
          'signed in',
          'your chrome',
          'native',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-user-chrome');
          openModal('settings');
        },
      },
      {
        id: 'agents.slack',
        title: 'Talk to your agents from Slack…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['slack', 'message', 'thread', 'dm', 'channel', 'connect', 'reply', 'trigger'],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-slack');
          openModal('settings');
        },
      },
      {
        id: 'agents.deskStatus',
        title: 'Status: at my desk or away…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['at my desk', 'away', 'presence', 'idle', 'screen', 'windows', 'focus', 'auto'],
        run: () => {
          requestSettingsTabOnOpen('status');
          openModal('settings');
        },
      },
      {
        id: 'agents.quietHours',
        title: 'Quiet hours…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['quiet', 'do not disturb', 'night', 'sleep', 'notifications', 'mute', 'hold'],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-quiet');
          openModal('settings');
        },
      },
      {
        id: 'agents.morningBrief',
        title: 'Morning brief…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['brief', 'briefing', 'morning', 'daily', 'summary', 'digest', 'today'],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-brief');
          openModal('settings');
        },
      },
      {
        id: 'agents.lowPower',
        title: 'Slow down on battery…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['battery', 'power', 'energy', 'low power', 'polling', 'laptop'],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-low-power');
          openModal('settings');
        },
      },
      {
        id: 'agents.slackCheckNow',
        title: 'Check Slack for new asks now',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['slack', 'check', 'poll', 'refresh'],
        run: async () => {
          try {
            const s = await checkSlackNow();
            if (!s.connected)
              showToast('Slack isn’t connected. Connect it in Settings → Agents.', 'info');
            else if (s.lastError) showToast(s.lastError, 'error');
            else showToast('Checked Slack', 'success');
          } catch (e) {
            showToast(e instanceof Error ? e.message : String(e), 'error');
          }
        },
      },
      {
        id: 'agents.independence',
        title: 'Independence…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'independence',
          'autonomy',
          'trust',
          'ask',
          'permission',
          'careful',
          'steady',
          'bold',
          'unleashed',
          'slider',
          // The levels' old names, still what some people type.
          'go hard',
          'full send',
          'on their own',
          'how independent',
          'what it does on its own',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-independence');
          openModal('settings');
        },
      },
      {
        id: 'agents.policyDefaults',
        title: 'What agents can reach…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'access',
          'policy',
          'permissions',
          'presets',
          'trust my agents',
          'balanced',
          'locked down',
          'reset everyone',
          'projects',
          'folders',
          'browser',
          'rules',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-policy');
          openModal('settings');
        },
      },
      {
        id: 'agents.onItsOwnTeam',
        title: 'Each agent’s independence…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'without asking',
          'permissions',
          'always allow',
          'rules',
          'remembered',
          'plan',
          'grants',
          'what can',
          'on its own',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-on-its-own');
          openModal('settings');
        },
      },
      {
        id: 'agents.admins',
        title: 'Admins: who manages and approves for your team…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'admin',
          'delegate',
          'handle requests',
          'approve for',
          'team requests',
          'recently deleted',
          'restore agent',
          'admin activity',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-admins');
          openModal('settings');
        },
      },
      {
        id: 'agents.newAgentDefaults',
        title: 'What new agents run on, and their model…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'agents',
          'default',
          'engine',
          'model',
          'claude code',
          'codex',
          'new agent',
          'opus',
          'sonnet',
          'haiku',
        ],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-defaults');
          openModal('settings');
        },
      },
      // (A third row, "Usage accounts…", ran exactly what "Switch account…"
      // runs; one idea, one row: its words are that row's keywords now.)
      {
        id: 'agents.usage',
        title: 'Usage and accounts…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'usage',
          'limits',
          'reset',
          'forecast',
          'save my limits',
          'use it all',
          'spare capacity',
          'backlog',
          'opencode',
          'ollama',
          'accounts',
          'where did my usage go',
          'stacking',
        ],
        // The Usage view when Agents shows it; else Settings → Accounts & usage.
        run: () => {
          if (requestSwitcher('open')) return;
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-usage');
          openModal('settings');
        },
      },
      {
        id: 'agents.disk',
        title: 'Disk space used by agents…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['disk', 'storage', 'space', 'free up', 'node_modules', 'clean up', 'full'],
        run: () => {
          requestSettingsTabOnOpen('agents');
          requestSettingsSectionOnOpen('agent-disk');
          openModal('settings');
        },
      },
      {
        id: 'agents.switchAccount',
        title: 'Switch account…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'account',
          'use this account',
          'accounts',
          'usage accounts',
          'swap',
          'change account',
          'usage limit',
          'subscription',
          'claude',
          'codex',
          'chatgpt',
        ],
        // The Usage view when Agents shows it; else Settings.
        run: () => {
          if (requestSwitcher('open')) return;
          requestAccountsOnOpen('show');
          requestSettingsTabOnOpen('agents');
          openModal('settings');
        },
      },
      {
        id: 'agents.addAccount',
        title: 'Add an account…',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: [
          'account',
          'second account',
          'another account',
          'usage limit',
          'subscription',
          'sign in',
          'claude',
          'codex',
          'chatgpt',
        ],
        run: () => {
          if (requestSwitcher('add')) return;
          requestAccountsOnOpen('show');
          requestSettingsTabOnOpen('agents');
          openModal('settings');
        },
      },
      {
        id: 'app.quit',
        title: `Quit ${BRAND.name}…`,
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        keywords: ['exit', 'close', 'shut down'],
        // The same confirmation as ⌘Q, guarded while agents work.
        run: requestQuit,
      },
      {
        id: 'modal.attachedLibraries',
        title: 'Shared libraries',
        icon: <SharedLibraryIcon size={14} />,
        category: 'settings',
        keywords: [
          'library',
          'attached',
          'workspace',
          'skills',
          'add-dir',
          'vault',
          'reference',
          'cross-project',
        ],
        run: () => openModal('attachedLibraries'),
      },
      {
        id: 'modal.remoteAccess',
        title: 'Remote access',
        icon: <GlobeIcon size={14} />,
        category: 'settings',
        keywords: ['phone', 'grok', 'mobile', 'away', 'ssh', 'tailscale', 'control', 'connector'],
        run: () => openModal('remoteAccess'),
      },
      {
        id: 'companion.pair',
        title: PAIR_YOUR_PHONE,
        icon: <MobileIcon size={14} />,
        category: 'settings',
        keywords: [
          'phone',
          'mobile',
          'iphone',
          'android',
          'qr',
          'code',
          'scan',
          'companion',
          'pair a phone',
        ],
        run: () => {
          requestPairOnOpen();
          openModal('phone');
        },
      },
      {
        id: 'companion.install',
        title: 'Get the phone app…',
        icon: <MobileIcon size={14} />,
        category: 'settings',
        when: () => COMPANION_INSTALL_ENABLED,
        keywords: [
          'phone',
          'mobile',
          'iphone',
          'android',
          'install',
          'testflight',
          'apk',
          'companion',
          'xcode',
        ],
        run: () => {
          requestInstallOnOpen();
          openModal('phone');
        },
      },
      {
        id: 'companion.devices',
        title: 'Paired phones',
        icon: <MobileIcon size={14} />,
        category: 'settings',
        keywords: ['phone', 'mobile', 'devices', 'revoke', 'remove', 'companion'],
        run: () => openModal('phone'),
      },
    ],
    [
      handleCreateProject,
      handleImportProject,
      handleImportLocalFolder,
      handleGitHubConnect,
      compactWorkspaceToolbarEnabled,
      setCompactWorkspaceToolbarEnabled,
      openModal,
      runCheckUpdates,
      showToast,
    ]
  );

  // Project-context commands
  useCommands(() => {
    if (!currentProject) return [];
    const cmds = [
      {
        id: 'nav.home',
        title: 'All projects',
        keywords: ['home', 'dashboard', 'back', 'projects'],
        icon: <HomeIcon size={14} />,
        category: 'navigation' as const,
        when: 'project' as const,
        run: handleBackToProjects,
      },
      // Start vs Restart are two commands rather than one with a computed
      // title: `title` is a static string baked in at registration time, and
      // `isDevServerRunning` is ref-backed, so a single entry would keep
      // whichever label was true when the bucket was last registered. `when`
      // predicates *are* re-evaluated every time the palette opens, so gating
      // on them is what keeps the label honest.
      {
        id: 'devserver.start',
        title: 'Start dev server',
        icon: <ResetIcon size={14} />,
        category: 'action' as const,
        when: ({ kind }: PaletteCtx) =>
          kind === 'project' && !!currentProject && !isDevServerRunning(currentProject.path),
        keywords: ['dev', 'server', 'vite', 'next', 'start', 'restart', 'run'],
        run: restart,
      },
      {
        id: 'devserver.restart',
        title: 'Restart dev server',
        icon: <ResetIcon size={14} />,
        category: 'action' as const,
        when: ({ kind }: PaletteCtx) =>
          kind === 'project' && !!currentProject && isDevServerRunning(currentProject.path),
        keywords: ['dev', 'server', 'vite', 'next', 'start', 'restart', 'reload'],
        run: restart,
      },
      {
        id: 'devserver.stop',
        title: 'Stop dev server',
        icon: <CloseIcon size={14} />,
        category: 'action' as const,
        when: ({ kind }: PaletteCtx) =>
          kind === 'project' && !!currentProject && isDevServerRunning(currentProject.path),
        keywords: ['dev', 'server', 'stop', 'kill', 'halt'],
        run: () => {
          if (currentProject) void handleStopDevServer(currentProject.path);
        },
      },
      {
        id: 'ide.finder',
        title: `Reveal in ${fileManagerName()}`,
        icon: <FolderOpenIcon size={14} />,
        category: 'action' as const,
        when: 'project' as const,
        // Keep 'finder'/'explorer'/'files' all searchable regardless of platform.
        keywords: ['finder', 'explorer', 'files', 'show', 'open folder', 'reveal'],
        run: () => void runFinder(),
      },
      {
        id: 'mode.education.toggle',
        title: isEducationMode ? 'Exit learn mode' : 'Enter learn mode',
        icon: <SettingsIcon size={14} />,
        category: 'action' as const,
        when: 'project' as const,
        keywords: ['tutorial', 'walkthrough', 'learn', 'education'],
        run: () => setIsEducationMode(!isEducationMode),
      },
    ];
    if (ide.vscode) {
      cmds.push({
        id: 'ide.vscode',
        title: 'Open in VS Code',
        icon: <CodeIcon size={14} />,
        category: 'action' as const,
        when: 'project' as const,
        keywords: ['editor', 'code'],
        run: () => void runIde('vscode')(),
      });
    }
    if (ide.cursor) {
      cmds.push({
        id: 'ide.cursor',
        title: 'Open in Cursor',
        icon: <CursorIcon size={14} />,
        category: 'action' as const,
        when: 'project' as const,
        keywords: ['editor'],
        run: () => void runIde('cursor')(),
      });
    }
    return cmds;
  }, [
    currentProject,
    handleBackToProjects,
    restart,
    handleStopDevServer,
    isDevServerRunning,
    runFinder,
    runIde,
    ide,
    isEducationMode,
    setIsEducationMode,
  ]);

  // Modal-opener commands (project context)
  useCommands(
    () => [
      {
        id: 'modal.envEditor',
        title: 'Environment variables',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        when: 'project',
        keywords: ['.env', 'dotenv'],
        run: () => openModal('envEditor'),
      },
      {
        id: 'modal.i18n',
        title: 'Languages (multilingual site)',
        icon: <GlobeIcon size={14} />,
        category: 'settings',
        when: 'project',
        keywords: ['i18n', 'translate', 'locale', 'language', 'international', 'multilingual'],
        run: () => openModal('i18n'),
      },
      {
        id: 'modal.backups',
        title: 'Backups',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        when: 'project',
        keywords: ['restore'],
        run: () => openModal('backups'),
      },
      {
        id: 'modal.skills',
        title: 'Skills',
        icon: <SettingsIcon size={14} />,
        category: 'extension',
        when: 'project',
        keywords: ['claude', 'extensions'],
        run: () => openModal('skills'),
      },
      {
        id: 'modal.mcp',
        title: 'MCP servers',
        icon: <SettingsIcon size={14} />,
        category: 'extension',
        when: 'project',
        keywords: ['extensions'],
        run: () => openModal('mcp'),
      },
      {
        id: 'modal.projectSettings',
        title: 'Project settings',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        when: 'project',
        keywords: ['port', 'localhost', '3000', 'configure'],
        run: () => openModal('projectSettings'),
      },
      {
        id: 'modal.devCommand',
        title: 'Configure dev command',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        when: 'project',
        keywords: ['server', 'script', 'command'],
        run: () => openModal('devCommand'),
      },
      {
        id: 'modal.help',
        title: 'Help & keyboard shortcuts',
        icon: <SettingsIcon size={14} />,
        category: 'settings',
        shortcut: kbd('mod', '/'),
        run: () => openModal('help'),
      },
    ],
    [openModal]
  );
}
