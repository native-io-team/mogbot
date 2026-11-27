/**
 * Rewind, fork and edit on the desk (`agents/rewind.rs`; the words are
 * shared with the phone, `companion-protocol/src/rewind.ts`):
 *
 * - the "Go back" menu in a user message's hover actions,
 * - the confirm for Rewind to here and Fork from here,
 * - the composer's "Editing your message" bar, and
 * - the fold that holds what a rewind passed over ("Rewound · 4 messages").
 *
 * @module components/agents/AgentGoBack
 */

import {
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  BranchIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  ReplyIcon,
  HistoryIcon,
} from '@/components/icons';
import { useAsyncState } from '../../hooks/useAsyncState';
import { useCopyToClipboard } from '../../hooks/useCopyToClipboard';
import { codeOffer as askCodeOffer } from '../../lib/agentConversations';
import { formatAgo } from '../../lib/formatAgo';
import { Button } from '../primitives/Button';
import { Checkbox } from '../primitives/Checkbox';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '../primitives/ContextMenu';
import { Dropdown, DropdownItem } from '../primitives/Dropdown';
import { IconButton } from '../primitives/IconButton';
import { MenuButton } from '../primitives/MenuButton';
import { ModalFrame } from '../primitives/ModalFrame';
import { Spinner } from '../primitives/Spinner';
import { TextButton } from '../primitives/TextButton';
import {
  EDITING_LINE,
  GO_BACK_LABELS,
  foldRewound,
  forkConfirm,
  goBackBlocked,
  goBackQuote,
  rewindConfirm,
  rewoundSummary,
  REWOUND_END,
  UNDO_CODE_LABEL,
  undoCodeLine,
  type CodeOffer,
  type GoBackAction,
} from '../../../packages/companion-protocol/src/rewind';

export type { GoBackAction };

export const GO_BACK_ICONS: Record<GoBackAction, ReactNode> = {
  edit: <PencilIcon size={14} />,
  fork: <BranchIcon size={14} />,
  rewind: <HistoryIcon size={14} />,
};

export const GO_BACK_ORDER: GoBackAction[] = ['edit', 'fork', 'rewind'];
const ICONS = GO_BACK_ICONS;
const ORDER = GO_BACK_ORDER;

export interface GoBackState {
  agentName: string;
  /** A turn is running (or waiting for a slot). */
  working: boolean;
  /** The user is driving its session (take over). */
  driven: boolean;
}

/**
 * The menu on one of the user's own messages. Edit and Rewind wait for the
 * turn in progress (the reason is in the menu); Fork never does.
 */
export function GoBackMenu({
  state,
  onPick,
  onReply,
}: {
  state: GoBackState;
  onPick: (action: GoBackAction) => void;
  /** Reply to this message: first in the menu. */
  onReply?: () => void;
}) {
  const reason = goBackBlocked('rewind', state);
  return (
    <Dropdown
      align="right"
      portal
      // Your message's "…" can sit at the chat's left edge (a long message
      // fills the column): the menu stays in the chat, never over the sidebar.
      boundary=".agent-chat"
      menuClassName="agent-go-back__menu"
      trigger={(p) => (
        <MenuButton
          {...p}
          tabIndex={-1}
          variant="ghost"
          size="compact"
          expanded={p['aria-expanded']}
          aria-label="Go back to here"
          title="Edit, fork or rewind"
        >
          <MoreHorizontalIcon size={12} />
        </MenuButton>
      )}
    >
      {onReply && (
        <DropdownItem icon={<ReplyIcon size={12} />} onSelect={onReply}>
          Reply
        </DropdownItem>
      )}
      {ORDER.map((action) => (
        <DropdownItem
          key={action}
          icon={ICONS[action]}
          disabled={goBackBlocked(action, state) !== null}
          onSelect={() => onPick(action)}
        >
          {GO_BACK_LABELS[action]}
        </DropdownItem>
      ))}
      {reason && <p className="agent-go-back__reason">{reason}</p>}
    </Dropdown>
  );
}

/**
 * The same three, on a right-click of one of your messages, with Copy (and
 * Remember this) first since the menu stands in for the webview's own. The
 * hover "…" is easy to miss; a right-click is where people look.
 */
export function GoBackContextMenu({
  state,
  text,
  onPick,
  onRemember,
  onReply,
  children,
}: {
  /** Edit and resend, Fork and Rewind, where the chat can go back (not in a room). */
  state?: GoBackState;
  text: string;
  onPick?: (action: GoBackAction) => void;
  onRemember?: () => void;
  /** Reply to this message: first in the menu. */
  onReply?: () => void;
  children: ReactElement;
}) {
  const { copy } = useCopyToClipboard();
  const reason = state ? goBackBlocked('rewind', state) : null;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent aria-label="Message actions" className="agent-go-back__context">
        {onReply && (
          <ContextMenuItem onSelect={onReply}>
            <ReplyIcon size={12} /> Reply
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={() => void copy(text)}>
          <CopyIcon size={12} /> Copy
        </ContextMenuItem>
        {onRemember && (
          <ContextMenuItem onSelect={onRemember}>
            <PinIcon size={12} /> Remember this
          </ContextMenuItem>
        )}
        {state && onPick && (
          <>
            <ContextMenuSeparator />
            {ORDER.map((action) => (
              <ContextMenuItem
                key={action}
                disabled={goBackBlocked(action, state) !== null}
                onSelect={() => onPick(action)}
              >
                {GO_BACK_ICONS_SM[action]} {GO_BACK_LABELS[action]}
              </ContextMenuItem>
            ))}
          </>
        )}
        {reason && <ContextMenuLabel className="agent-go-back__reason">{reason}</ContextMenuLabel>}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export const GO_BACK_ICONS_SM: Record<GoBackAction, ReactNode> = {
  edit: <PencilIcon size={12} />,
  fork: <BranchIcon size={12} />,
  rewind: <HistoryIcon size={12} />,
};

/** How many of your messages ⌘K's "Go back to an earlier message…" offers. */
export const GO_BACK_PICK_MAX = 12;

/**
 * ⌘K's "Go back to an earlier message…": your recent messages in this
 * conversation, newest first, each with Edit and resend, Fork from here and
 * Rewind to here. The per-message commands only reach your last message.
 */
export function GoBackPicker({
  open,
  messages,
  state,
  onPick,
  onClose,
}: {
  open: boolean;
  /** Your messages that can be gone back to, newest first. */
  messages: readonly { id: string; text: string; ts: number }[];
  state: GoBackState;
  onPick: (action: GoBackAction, messageId: string) => void;
  onClose: () => void;
}) {
  const reason = goBackBlocked('rewind', state);
  return (
    <ModalFrame
      isOpen={open}
      onClose={onClose}
      title="Go back to an earlier message"
      className="agent-go-back__picker"
    >
      <ol className="agent-go-back__picks" aria-label="Your messages">
        {messages.map((m) => (
          <li key={m.id} className="agent-go-back__pick">
            <span className="agent-go-back__pick-text">
              “{goBackQuote(m.text) || 'Your message'}”
              <span className="agent-go-back__pick-when">{formatAgo(m.ts)}</span>
            </span>
            <span className="agent-go-back__pick-actions">
              {ORDER.map((action) => (
                <Button
                  key={action}
                  variant="ghost"
                  size="compact"
                  leftIcon={GO_BACK_ICONS_SM[action]}
                  disabled={goBackBlocked(action, state) !== null}
                  onClick={() => onPick(action, m.id)}
                  aria-label={`${GO_BACK_LABELS[action]}: “${goBackQuote(m.text)}”`}
                >
                  {GO_BACK_SHORT[action]}
                </Button>
              ))}
            </span>
          </li>
        ))}
      </ol>
      {reason && <p className="agent-go-back__picker-reason">{reason}</p>}
    </ModalFrame>
  );
}

/** A row's buttons, short: the row already says which message. */
const GO_BACK_SHORT: Record<GoBackAction, string> = {
  edit: 'Edit',
  fork: 'Fork',
  rewind: 'Rewind',
};

/** What a confirm is about: Fork or Rewind on one message. */
export interface GoBackAsk {
  action: 'fork' | 'rewind';
  messageId: string;
  text: string;
}

/**
 * "Also undo the code changes since then", for one message being gone back
 * to: what the Mac offers (`rewind_code::offer`, asked each time the message
 * changes; an answer for another message is never shown) and whether the
 * user picked it. Off until they do, and off again for every new message.
 */
export interface UndoCode {
  offer: CodeOffer | null;
  undo: boolean;
  setUndo: (undo: boolean) => void;
}

export function useUndoCode(
  agentId: string,
  conversation: string,
  messageId: string | null
): UndoCode {
  const { data, execute } = useAsyncState(async (id: string) => ({
    id,
    offer: await askCodeOffer(agentId, conversation, id),
  }));
  // Picked for one message only: another message starts unpicked.
  const [pickedFor, setPickedFor] = useState<string | null>(null);
  useEffect(() => {
    if (messageId) void execute(messageId);
  }, [messageId, agentId, conversation, execute]);
  const offer = messageId && data?.id === messageId ? data.offer : null;
  return {
    offer,
    undo: offer !== null && pickedFor === messageId,
    setUndo: (undo) => setPickedFor(undo ? messageId : null),
  };
}

/** The option itself: a checkbox, and under it what it does. */
function UndoCodeOption({ code, disabled }: { code: UndoCode; disabled?: boolean }) {
  if (!code.offer) return null;
  return (
    <label className="agent-go-back__code">
      <Checkbox
        checked={code.undo}
        disabled={disabled}
        onChange={code.setUndo}
        label={UNDO_CODE_LABEL}
      />
      <span className="agent-go-back__code-text">
        <span aria-hidden>{UNDO_CODE_LABEL}</span>
        <span className="agent-go-back__code-line">{undoCodeLine(code.offer)}</span>
      </span>
    </label>
  );
}

/** Rewind to here? / Fork from here?: what happens, and what isn't undone. */
export function GoBackConfirm({
  ask,
  agentName,
  project,
  page,
  code,
  busy,
  onCancel,
  onConfirm,
}: {
  ask: GoBackAsk | null;
  agentName: string;
  /** A project-bound agent's project, for what its copy keeps. */
  project?: string | null;
  /** The conversation's living page's title, if it has one. */
  page?: string | null;
  /** Rewind only: undoing the code in its copy too, when the Mac offers it. */
  code?: UndoCode;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  if (!ask) return null;
  const undoing = ask.action === 'rewind' && code?.undo === true;
  const words =
    ask.action === 'fork'
      ? forkConfirm(agentName, ask.text, project)
      : rewindConfirm(agentName, ask.text, project, page, undoing);
  return (
    <ModalFrame
      isOpen
      onClose={onCancel}
      dismissable={!busy}
      title={words.title}
      showCloseButton={false}
      className="agent-go-back__confirm"
      initialFocusRef={confirmRef}
    >
      <p className="agent-go-back__body">{words.body}</p>
      {ask.action === 'rewind' && code && <UndoCodeOption code={code} disabled={busy} />}
      <div className="agent-go-back__actions">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          ref={confirmRef}
          variant="strong"
          onClick={onConfirm}
          disabled={busy}
          leftIcon={busy ? <Spinner size="sm" /> : ICONS[ask.action]}
        >
          {words.confirm}
        </Button>
      </div>
    </ModalFrame>
  );
}

/** Over the composer while a sent message is being edited. */
export function ComposerEditing({
  text,
  code,
  onCancel,
}: {
  text: string | null;
  /** Undoing the code in its copy too, when the Mac offers it. */
  code?: UndoCode;
  onCancel: () => void;
}) {
  if (text === null) return null;
  return (
    <div className="agent-composer__revising agent-go-back__editing">
      <span className="agent-quote-chip">
        <PencilIcon size={12} />
        <span className="agent-quote-chip__text">
          {EDITING_LINE}
          {goBackQuote(text) && <> “{goBackQuote(text)}”</>}
        </span>
        <IconButton
          variant="ghost"
          size="compact"
          className="agent-quote-chip__remove"
          icon={<CloseIcon size={12} />}
          onClick={onCancel}
          aria-label="Stop editing"
          title="Stop editing"
        />
      </span>
      {code && <UndoCodeOption code={code} />}
    </div>
  );
}

/**
 * The chat's rows with what a rewind passed over folded: each run starts
 * with "Rewound · N messages", and its rows are drawn only once it is
 * opened. Row count and order are unchanged (the working line and the setup
 * card are placed by index), and an opened row is still a direct child of
 * the chat, so its own styles hold.
 *
 * Opened, the run reads as past: the summary line heads it, "End of what
 * was rewound" closes it, and the rows between are muted behind a rule on
 * the left. That is drawn by sibling selectors between the two lines
 * (agents-chat.css), which is why only one run is open at a time
 * (`openOneFold`).
 */
export function foldRows<T>(
  rows: (ReactElement | null)[],
  items: readonly T[],
  rewound: Map<string, string>,
  idsOf: (item: T) => readonly string[],
  open: ReadonlySet<string>,
  onToggle: (rewindId: string) => void
): (ReactElement | null)[] {
  if (rewound.size === 0) return rows;
  const indexed = items.map((item, i) => ({ item, i }));
  const groups = foldRewound(indexed, rewound, (x) => idsOf(x.item));
  const out = [...rows];
  for (const group of groups) {
    if (group.kind !== 'rewound') continue;
    const count = group.items.reduce((n, x) => n + Math.max(1, idsOf(x.item).length), 0);
    const isOpen = open.has(group.rewindId);
    const last = group.items.length - 1;
    group.items.forEach(({ i }, at) => {
      const row = rows[i];
      const key = isValidElement(row) && row.key != null ? String(row.key) : `rewound-${i}`;
      const shown = isOpen ? row : null;
      const head =
        at === 0 ? (
          <div
            className="agent-note agent-go-back__summary"
            data-rewound={group.rewindId}
            data-open={isOpen || undefined}
          >
            <TextButton
              tabIndex={0}
              aria-expanded={isOpen}
              leftIcon={<HistoryIcon size={12} />}
              rightIcon={<ChevronRightIcon size={12} className="agent-go-back__chevron" />}
              onClick={() => onToggle(group.rewindId)}
            >
              {rewoundSummary(count)}
            </TextButton>
          </div>
        ) : null;
      const tail =
        isOpen && at === last ? (
          <div className="agent-note agent-go-back__end" data-rewound-end={group.rewindId}>
            {REWOUND_END}
          </div>
        ) : null;
      if (!head && !tail) {
        out[i] = shown;
        return;
      }
      out[i] = (
        <Fragment key={key}>
          {head}
          {shown}
          {tail}
        </Fragment>
      );
    });
  }
  return out;
}

/** Opening a fold closes any other (see `foldRows`); toggling it again closes it. */
export function openOneFold(open: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return open.has(id) ? new Set() : new Set([id]);
}
