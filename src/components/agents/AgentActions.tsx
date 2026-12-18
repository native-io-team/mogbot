/**
 * What you can do to an agent, actions only: Edit, What it does on its own, Schedule, Files;
 * Pin, Mark as unread, Mute, Hide; Start fresh; then Delete, last. One
 * list, rendered as a row's right-click menu or as the conversation header's
 * … menu, so the two never drift apart.
 *
 * @module components/agents/AgentActions
 */

import type { ReactNode } from 'react';
import {
  BellIcon,
  BellOffIcon,
  CommentIcon,
  EditIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  RoutineIcon,
  PaperclipIcon,
  PinIcon,
  PlusIcon,
  ShieldCheckIcon,
  TrashIcon,
  HistoryIcon,
} from '@/components/icons';
import { ContextMenuItem, ContextMenuSeparator } from '../primitives/ContextMenu';
import { DropdownDivider, DropdownItem } from '../primitives/Dropdown';
import { contextPercent, type Agent, type MuteFor } from '../../lib/agents';
import { ON_ITS_OWN_MENU } from '../../lib/agentOnItsOwn';

export interface AgentActions {
  onTogglePin: (agent: Agent) => void;
  onToggleHidden: (agent: Agent) => void;
  onMute: (agent: Agent, mute: MuteFor) => void;
  onMarkUnread: (agent: Agent) => void;
  onEdit: (agent: Agent) => void;
  /** The editor open on its memory (the ⌄ panel's "Instructions and memory"). */
  onEditMemory?: (agent: Agent) => void;
  onDelete: (agent: Agent) => void;
  /** A new conversation, memory kept (asks first). */
  onStartFresh: (agent: Agent) => void;
  /** "What can it do on its own?": its level and every standing rule. */
  onOnItsOwn?: (agent: Agent) => void;
  /** "What it was told": the briefing its newest turn was given, read-only. Desk only. */
  onWhatItWasTold?: (agent: Agent) => void;
}

/** The header's way back from a wrong turn: ⌘K's words, so the two are one thing. */
export const GO_BACK_MENU = 'Go back to an earlier message…';

interface Item {
  label: string;
  icon: ReactNode;
  run: () => void;
  danger?: boolean;
  divider?: boolean;
  disabled?: boolean;
}

export function AgentActionItems({
  agent,
  kind,
  onTogglePin,
  onToggleHidden,
  onMute,
  onMarkUnread,
  onEdit,
  onDelete,
  onStartFresh,
  onOnItsOwn,
  onWhatItWasTold,
  onSchedule,
  onFiles,
  onGoBack,
}: {
  agent: Agent;
  kind: 'context' | 'dropdown';
  /** Only where the schedule popover is at hand (the conversation header). */
  onSchedule?: () => void;
  /** Same: only where the Files list can open. */
  onFiles?: () => void;
  /**
   * "Go back to an earlier message…" (Edit, Fork, Rewind), only in the
   * conversation header and only when there is one of yours to go back to:
   * a wrong turn is looked for here, not on a hover of your own message.
   */
  onGoBack?: () => void;
} & AgentActions) {
  // Actions only, in three short groups, Delete last on its own: what you do
  // with it, where it sits in the list, then the conversation itself. Its
  // model and effort are settings, not actions: the header's Model menu and
  // Edit agent → Advanced hold them.
  const items: Item[] = [
    { label: 'Edit agent…', icon: <EditIcon size={12} />, run: () => onEdit(agent) },
    ...(onOnItsOwn
      ? [
          {
            label: ON_ITS_OWN_MENU,
            icon: <ShieldCheckIcon size={12} />,
            run: () => onOnItsOwn(agent),
          },
        ]
      : []),
    ...(onSchedule
      ? [{ label: 'Schedule a routine…', icon: <RoutineIcon size={12} />, run: onSchedule }]
      : []),
    ...(onFiles ? [{ label: 'Files', icon: <PaperclipIcon size={12} />, run: onFiles }] : []),
    ...(onWhatItWasTold
      ? [
          {
            label: 'What it was told…',
            icon: <FileTextIcon size={12} />,
            run: () => onWhatItWasTold(agent),
          },
        ]
      : []),
    {
      label: agent.pinned ? 'Unpin' : 'Pin',
      icon: <PinIcon size={12} />,
      run: () => onTogglePin(agent),
      divider: true,
    },
    { label: 'Mark as unread', icon: <CommentIcon size={12} />, run: () => onMarkUnread(agent) },
    ...muteItems(agent, onMute),
    {
      label: agent.hidden ? 'Show in sidebar' : 'Hide from sidebar',
      icon: agent.hidden ? <EyeIcon size={12} /> : <EyeOffIcon size={12} />,
      run: () => onToggleHidden(agent),
    },
    ...withDivider([
      ...(onGoBack
        ? [{ label: GO_BACK_MENU, icon: <HistoryIcon size={12} />, run: onGoBack }]
        : []),
      {
        // How full this one is, only when its engine said. Never waits on a
        // turn: the turn stays in its own conversation.
        label: freshLabel(agent),
        icon: <PlusIcon size={12} />,
        run: () => onStartFresh(agent),
      },
    ]),
  ];
  if (!agent.isMain) {
    items.push({
      label: 'Delete…',
      icon: <TrashIcon size={12} />,
      run: () => onDelete(agent),
      danger: true,
      divider: true,
    });
  }

  return (
    <>
      {items.map((item) => [
        item.divider &&
          (kind === 'context' ? (
            <ContextMenuSeparator key={`${item.label}-divider`} />
          ) : (
            <DropdownDivider key={`${item.label}-divider`} />
          )),
        kind === 'context' ? (
          <ContextMenuItem
            key={item.label}
            variant={item.danger ? 'destructive' : 'default'}
            disabled={item.disabled}
            onSelect={item.run}
          >
            {item.icon} {item.label}
          </ContextMenuItem>
        ) : (
          <DropdownItem
            key={item.label}
            icon={item.icon}
            variant={item.danger ? 'danger' : 'default'}
            disabled={item.disabled}
            onSelect={item.run}
          >
            {item.label}
          </DropdownItem>
        ),
      ])}
    </>
  );
}

/** A group, set off by a divider above its first item (none when it's empty). */
/** Muted now: open-ended, or a timed mute that hasn't run out. */
export function isMutedNow(agent: Agent): boolean {
  return agent.muted || (agent.mutedUntil ?? 0) > Date.now();
}

/**
 * The mute entries: three ways to mute while it is on, and one unmute while
 * it is off (naming when a timed mute ends).
 */
function muteItems(agent: Agent, onMute: (a: Agent, mute: MuteFor) => void): Item[] {
  if (isMutedNow(agent)) {
    const until =
      !agent.muted && agent.mutedUntil
        ? ` · until ${new Date(agent.mutedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        : '';
    return [
      {
        label: `Unmute notifications${until}`,
        icon: <BellIcon size={12} />,
        run: () => onMute(agent, 'off'),
      },
    ];
  }
  return [
    { label: 'Mute for 8 hours', icon: <BellOffIcon size={12} />, run: () => onMute(agent, '8h') },
    {
      label: 'Mute for 24 hours',
      icon: <BellOffIcon size={12} />,
      run: () => onMute(agent, '24h'),
    },
    {
      label: 'Mute until I unmute',
      icon: <BellOffIcon size={12} />,
      run: () => onMute(agent, 'always'),
    },
  ];
}

function withDivider(group: Item[]): Item[] {
  return group.map((item, i) => (i === 0 ? { ...item, divider: true } : item));
}

function freshLabel(agent: Agent): string {
  const percent = contextPercent(agent);
  return percent === null
    ? 'New conversation'
    : `New conversation (this one ${percent < 1 ? '<1' : percent}% full)`;
}
