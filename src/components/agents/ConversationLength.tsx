/**
 * The conversation's size, by the composer ("120k of 400k"), and the one
 * choice behind it: summarise at 400k (the default) or use the model's whole
 * window (`agents/length.rs`). The same choice for every agent, also in
 * Settings → Agents, and offered again on the chat's tidy line.
 *
 * Shown only from a real reading of the engine's, never a guess.
 *
 * @module components/agents/ConversationLength
 */
import { useState } from 'react';
import { Dropdown } from '../primitives/Dropdown';
import { TextButton } from '../primitives/TextButton';
import { SegmentedControl } from '../primitives/SegmentedControl';
import { Row } from './AgentSettingsRows';
import { useOptionalToast } from '../../contexts/ToastContext';
import { asCommandError, formatCommandError } from '../../lib/errors';
import type { Agent } from '../../lib/agents';
import {
  LENGTH_DETAIL,
  LENGTH_TITLE,
  STANDARD_WINDOW,
  TIDY_TOKENS,
  lengthLimit,
  lengthMatters,
  setConversationLength,
  tokens,
  useConversationLength,
  type ConversationLength,
} from '../../lib/conversationLength';

function useChoose() {
  const { showToast } = useOptionalToast();
  return (length: ConversationLength) =>
    setConversationLength(length).catch((e: unknown) =>
      showToast(formatCommandError(asCommandError(e)), 'error')
    );
}

/** The size chip and its popover. Nothing until the engine has reported. */
export function ConversationLengthChip({
  agent,
  onStartFresh,
}: {
  agent: Agent;
  onStartFresh?: () => void;
}) {
  const length = useConversationLength();
  const [open, setOpen] = useState(false);
  const choose = useChoose();
  const fill = agent.context;
  if (!fill || fill.window <= 0 || !length) return null;
  const limit = lengthLimit(length, fill);
  const share = Math.min(1, fill.used / limit);
  const label = `${tokens(fill.used)} of ${tokens(limit)}`;
  const matters = lengthMatters(fill);
  const freshAllowed = onStartFresh && agent.status.state === 'idle' && !agent.takeover;

  return (
    <Dropdown
      align="right"
      side="top"
      portal
      presentation="popover"
      ariaLabel="Conversation length"
      open={open}
      onOpenChange={setOpen}
      menuClassName="conversation-length"
      trigger={(p) => (
        <button
          {...p}
          type="button"
          tabIndex={0}
          className="conversation-length__chip"
          data-full={length === 'full' || undefined}
          aria-label={`This conversation: ${label} tokens. Change when it's summarised`}
          title="How long this conversation is, and when it's summarised"
        >
          <span
            className="conversation-length__ring"
            style={{ ['--p' as string]: `${Math.round(share * 100)}` }}
            aria-hidden
          />
          {label}
          {length === 'full' && matters && <span className="conversation-length__tag">1M</span>}
        </button>
      )}
    >
      <div className="conversation-length__body">
        <div className="conversation-length__head">
          <span>This conversation</span>
          <span className="conversation-length__size">{label}</span>
        </div>
        <div className="conversation-length__meter" aria-hidden>
          <i style={{ width: `${share * 100}%` }} />
        </div>
        {matters ? (
          <div role="radiogroup" aria-label="When to summarise">
            <Option
              on={length === 'standard'}
              title={`Summarise at ${tokens(STANDARD_WINDOW)}`}
              tag="Recommended"
              detail={`Tidied between messages from ${tokens(TIDY_TOKENS)}, never past ${tokens(STANDARD_WINDOW)}. Nothing is lost: memory is kept.`}
              onPick={() => void choose('standard')}
            />
            <Option
              on={length === 'full'}
              title={`Use the full ${tokens(fill.window)}`}
              detail="Each message re-reads the whole chat, so in a long one it can cost up to 2.5× more."
              onPick={() => void choose('full')}
            />
          </div>
        ) : (
          <p className="conversation-length__note">
            This model holds {tokens(fill.window)}. It’s tidied between messages from{' '}
            {tokens(Math.round(fill.window * 0.7))}, and nothing is lost: memory is kept.
          </p>
        )}
        <div className="conversation-length__foot">
          <span>For all agents · also in Settings</span>
          {freshAllowed && (
            <TextButton
              tabIndex={0}
              className="conversation-length__fresh"
              onClick={() => {
                setOpen(false);
                onStartFresh();
              }}
            >
              Start fresh
            </TextButton>
          )}
        </div>
      </div>
    </Dropdown>
  );
}

function Option({
  on,
  title,
  tag,
  detail,
  onPick,
}: {
  on: boolean;
  title: string;
  tag?: string;
  detail: string;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      tabIndex={0}
      className="conversation-length__option"
      data-on={on || undefined}
      onClick={onPick}
    >
      <span className="conversation-length__radio" aria-hidden />
      <span className="conversation-length__words">
        <span className="conversation-length__title">
          {title}
          {tag && <span className="conversation-length__rec">{tag}</span>}
        </span>
        <span className="conversation-length__detail">{detail}</span>
      </span>
    </button>
  );
}

/** Settings → Agents: the same choice as the chip. */
export function ConversationLengthSetting() {
  const length = useConversationLength();
  const choose = useChoose();
  if (!length) return null;
  return (
    <Row label={LENGTH_TITLE} description={LENGTH_DETAIL}>
      <SegmentedControl<ConversationLength>
        aria-label={LENGTH_TITLE}
        value={length}
        onValueChange={(v) => void choose(v)}
        options={[
          { value: 'standard', label: '400k', title: 'Summarise at 400k (recommended)' },
          { value: 'full', label: 'Full 1M', title: "Use the model's whole window" },
        ]}
      />
    </Row>
  );
}
