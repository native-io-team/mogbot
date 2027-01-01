/**
 * The agent menu (spec-agent-menu-and-tasks.md §2): one plain ⋯ at the
 * header's right edge. Three groups in the spec's order — what it has going
 * (Tasks, Usage, Routines, Conversations, Files), what it is (Instructions
 * and memory, Apps and logins, Model, Independence), and taking it over or
 * deleting it, Delete last. Pin, Mute and Hide are on the
 * sidebar row's right-click; What it was told is at the foot of Instructions
 * and memory; going back is Rewind on each message. Rows open the existing
 * popovers and pages; the menu adds only Tasks.
 *
 * Pause (Resume once paused) sits above Delete: it stops what the
 * agent is doing and switches its routines off; messages still reach it.
 *
 * @module components/agents/AgentMenu
 */

import type { ReactNode } from 'react';
import {
  ActivityIcon,
  CheckIcon,
  CommentIcon,
  FileTextIcon,
  PaperclipIcon,
  MoreHorizontalIcon,
  PauseOutlineIcon,
  PlayOutlineIcon,
  PlugIcon,
  RoutineIcon,
  SettingsSlidersIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '@/components/icons';
import { Dropdown, DropdownDivider, DropdownItem } from '../primitives/Dropdown';
import { IconButton } from '../primitives/IconButton';
import type { Agent, AgentIndependence, TaskCounts } from '../../lib/agents';
import { ENGINE_LABEL } from '../../lib/agents';
import { INDEPENDENCE_LABEL } from '../../../packages/companion-protocol/src/independence';
import { toDoLine } from './AgentTasksPanel';
import type { AgentActions } from './AgentActions';

export const MENU_COPY = {
  tasks: 'Tasks',
  usage: 'Usage',
  routines: 'Routines',
  conversations: 'Conversations',
  files: 'Files',
  instructions: 'Instructions and memory',
  apps: 'Apps and logins',
  model: 'Model',
  independence: 'Independence',
  pause: 'Pause',
  resume: 'Resume',
  delete: 'Delete this agent',
} as const;

/** "1 waits · 5 to do" for the Tasks row. */
export function tasksValue(tasks: TaskCounts | undefined): string | undefined {
  if (!tasks) return undefined;
  return tasks.waits > 0 ? `${tasks.waits} waits · ${toDoLine(tasks.toDo)}` : toDoLine(tasks.toDo);
}

function Row({
  icon,
  label,
  value,
  onSelect,
  danger,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  onSelect: () => void;
  danger?: boolean;
}) {
  return (
    <DropdownItem icon={icon} onSelect={onSelect} variant={danger ? 'danger' : 'default'}>
      <span className="agent-menu__label">{label}</span>
      {value && <span className="agent-menu__value">{value}</span>}
    </DropdownItem>
  );
}

export function AgentMenu({
  agent,
  engineReady,
  teamIndependence,
  onTasks,
  onUsage,
  onRoutines,
  onConversations,
  onModel,
  onApps,
  actions,
  onPause,
  onFiles,
}: {
  agent: Agent;
  engineReady: boolean;
  /** The team's level, shown when the agent has none of its own. */
  teamIndependence?: AgentIndependence | null;
  onTasks: () => void;
  onUsage: () => void;
  onRoutines: () => void;
  /** Opens the header's conversation list. Absent before its first conversation. */
  onConversations?: () => void;
  /** Model and effort live in the full editor. */
  onModel: () => void;
  /** "What it can reach" in the editor. Absent where there is no editor. */
  onApps?: () => void;
  /** Instructions (Edit), Independence (on its own), Delete. */
  actions: AgentActions;
  /** Pause (or resume) this agent. Absent where the Mac can't (older build). */
  onPause?: (agent: Agent, paused: boolean) => void;
  /** Its Files list. */
  onFiles: () => void;
}) {
  const value = tasksValue(agent.tasks);
  const level = agent.independence ?? teamIndependence ?? undefined;
  return (
    <Dropdown
      align="right"
      portal
      menuClassName="agent-menu"
      className="agent-chat__menu"
      trigger={(p) => (
        <IconButton
          {...p}
          tabIndex={0}
          variant="ghost"
          className="agent-chat__more"
          icon={<MoreHorizontalIcon size={16} />}
          title="Agent menu"
          aria-label={`Menu for ${agent.name}`}
        />
      )}
    >
      <Row
        icon={<CheckIcon size={12} />}
        label={MENU_COPY.tasks}
        value={value}
        onSelect={onTasks}
      />
      {engineReady && (
        <>
          <Row icon={<ActivityIcon size={12} />} label={MENU_COPY.usage} onSelect={onUsage} />
          <Row icon={<RoutineIcon size={12} />} label={MENU_COPY.routines} onSelect={onRoutines} />
        </>
      )}
      {onConversations && (
        <Row
          icon={<CommentIcon size={12} />}
          label={MENU_COPY.conversations}
          onSelect={onConversations}
        />
      )}
      <Row icon={<PaperclipIcon size={12} />} label={MENU_COPY.files} onSelect={onFiles} />
      <DropdownDivider />
      <Row
        icon={<FileTextIcon size={12} />}
        label={MENU_COPY.instructions}
        onSelect={() => actions.onEdit(agent)}
      />
      {onApps && <Row icon={<PlugIcon size={12} />} label={MENU_COPY.apps} onSelect={onApps} />}
      {engineReady && (
        <Row
          icon={<SettingsSlidersIcon size={12} />}
          label={MENU_COPY.model}
          value={ENGINE_LABEL[agent.engine]}
          onSelect={onModel}
        />
      )}
      {actions.onOnItsOwn && (
        <Row
          icon={<ShieldCheckIcon size={12} />}
          label={MENU_COPY.independence}
          value={level ? INDEPENDENCE_LABEL[level] : undefined}
          onSelect={() => actions.onOnItsOwn?.(agent)}
        />
      )}
      {!agent.isMain && <DropdownDivider />}
      {!agent.isMain && onPause && (
        <Row
          icon={agent.paused ? <PlayOutlineIcon size={12} /> : <PauseOutlineIcon size={12} />}
          label={agent.paused ? MENU_COPY.resume : MENU_COPY.pause}
          value={agent.paused ? 'Paused' : undefined}
          onSelect={() => onPause(agent, !agent.paused)}
        />
      )}
      {!agent.isMain && (
        <Row
          icon={<TrashIcon size={12} />}
          label={MENU_COPY.delete}
          onSelect={() => actions.onDelete(agent)}
          danger
        />
      )}
    </Dropdown>
  );
}
