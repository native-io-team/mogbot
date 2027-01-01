/**
 * The workspace sidebar as it appears on the home-level screens (Projects,
 * Agents), where there is no active project and no terminal tabs.
 *
 * Extracted so the home screens share one configuration of `WorkspaceSidebar`
 * instead of each repeating its twenty inert props.
 *
 * @module components/workspace/HomeSidebar
 */

import type { ReactNode } from 'react';
import { WorkspaceSidebar, type ToggleProjectPinHandler } from './WorkspaceSidebar';
import type { PinnedProjectRow } from '../../hooks/usePinnedProjects';

const EMPTY_TAB_TITLES = new Map<number, string>();
const EMPTY_ATTENTION_TABS = new Set<number>();
const noop = () => {};

interface HomeSidebarProps {
  /** Which home destination is showing, so the nav row can mark it current. */
  activeNav: 'home' | 'agents';
  /** Agents mode shows its agent list in place of the projects. */
  listContent?: ReactNode;
  /** Agents mode's line at the sidebar's foot. */
  footerContent?: ReactNode;
  /** Agents mode's create actions, pinned under the list (never scrolled away). */
  listActions?: ReactNode;
  /** Agents mode's page row (Routines), sharing the foot's last row with Settings. */
  footerLead?: ReactNode;
  /** Agents mode's pages behind the foot's gear (Routines, Pair your phone). */
  settingsMenuItems?: ReactNode;
  onGoHome: () => void;
  /** The Projects | Agents toggle: back to wherever you were on each side. */
  onGoProjects: () => void;
  onGoAgents: () => void;
  /** Agents mode's own nav (What's in flight) in place of Home. */
  navContent?: ReactNode;
  /** Agents mode's conversation search, in the palette trigger's place. */
  searchContent?: ReactNode;
  /** Agents mode's Needs you, under the search panel, never scrolled away. */
  pinnedContent?: ReactNode;
  isSidebarHidden: boolean;
  onToggleSidebar: () => void;
  onOpenProjectPicker: () => void;
  projects: PinnedProjectRow[];
  onSelectProject: (projectPath: string) => void;
  onCloseProject: (projectPath: string) => void;
  /** Settings' "Pinned projects": off, the sidebar has no Pinned group. */
  showPinnedProjects?: boolean;
  onUnpinProject?: (projectPath: string) => void;
  onReorderProjects?: (orderedPaths: string[]) => Promise<void> | void;
  onRenameProject?: (projectPath: string, newName: string) => Promise<void>;
  onTogglePinProject?: ToggleProjectPinHandler;
  onSelectProjectTab: (projectPath: string, tabSessionId: string) => void;
  isProjectDevServerRunning: (projectPath: string) => boolean;
  onStopDevServer?: (projectPath: string) => void | Promise<void>;
  onSwitchAccount: () => void;
}

export function HomeSidebar({
  activeNav,
  onGoHome,
  onGoProjects,
  onGoAgents,
  searchContent,
  pinnedContent,
  navContent,
  listContent,
  footerContent,
  listActions,
  footerLead,
  settingsMenuItems,
  isSidebarHidden,
  onToggleSidebar,
  onOpenProjectPicker,
  projects,
  onSelectProject,
  onCloseProject,
  showPinnedProjects,
  onUnpinProject,
  onReorderProjects,
  onRenameProject,
  onTogglePinProject,
  onSelectProjectTab,
  isProjectDevServerRunning,
  onStopDevServer,
  onSwitchAccount,
}: HomeSidebarProps) {
  return (
    <WorkspaceSidebar
      key="sidebar-home"
      isHomeActive={activeNav === 'home'}
      activeNav={activeNav}
      onGoHome={onGoHome}
      onGoProjects={onGoProjects}
      onGoAgents={onGoAgents}
      searchContent={searchContent}
      pinnedContent={pinnedContent}
      navContent={navContent}
      listContent={listContent}
      footerContent={footerContent}
      listActions={listActions}
      footerLead={footerLead}
      settingsMenuItems={settingsMenuItems}
      onOpenProjectPicker={onOpenProjectPicker}
      isSidebarHidden={isSidebarHidden}
      onToggleSidebar={onToggleSidebar}
      showNavigationControls
      projects={projects}
      currentProjectPath={null}
      currentProjectName={null}
      onSelectProject={onSelectProject}
      onCloseProject={onCloseProject}
      showPinnedProjects={showPinnedProjects}
      onUnpinProject={onUnpinProject}
      onReorderProjects={onReorderProjects}
      onRenameProject={onRenameProject}
      onTogglePinProject={onTogglePinProject}
      onSelectProjectTab={onSelectProjectTab}
      terminalTabs={[]}
      activeTerminalTab={0}
      tabTitles={EMPTY_TAB_TITLES}
      attentionTabs={EMPTY_ATTENTION_TABS}
      maxTabs={5}
      onSelectTab={noop}
      onAddTab={noop}
      onCloseTab={noop}
      hasDevServer={false}
      isRestartingDevServer={false}
      devServerRunning={false}
      isProjectDevServerRunning={isProjectDevServerRunning}
      onStopDevServer={onStopDevServer}
      onSwitchAccount={onSwitchAccount}
    />
  );
}
