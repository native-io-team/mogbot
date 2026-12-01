/**
 * A decision card: the question, then each option as a full-width row, one
 * under the other (label, an optional line on what it means, Recommended on
 * at most one), and "Other" to type your own answer. A row sends its reply
 * as your message; once answered the card shows only what you picked.
 *
 * With `questions` it is several decisions paged in one card
 * (`BlockQuestions`). `OptionRows` is the same rows for a form's choice
 * field, as radios.
 *
 * @module components/agents/blocks/BlockChoices
 */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useOptionalToast } from '../../../contexts/ToastContext';
import { toastFailure } from '../../../lib/toastFailure';
import { CheckIcon } from '@/components/icons';
import { Button } from '../../primitives/Button';
import { TextArea } from '../../primitives/TextField';
import {
  pickedReply,
  type ChoiceOption,
  type ChoicesBlock,
} from '../../../../packages/companion-protocol/src/blocks';
import type { Answering } from './blockReply';
import { BlockQuestions } from './BlockQuestions';
import { BlockChiefChoice } from './BlockChiefChoice';

export function BlockChoices({
  block,
  answering,
  chief,
}: {
  block: ChoicesBlock;
  answering: Answering;
  /** In the Chief's own chat: one question is the Chief's choice card. */
  chief?: boolean;
}) {
  if (block.questions?.length)
    return <BlockQuestions questions={block.questions} answering={answering} />;
  if (chief && !block.bare) return <BlockChiefChoice block={block} answering={answering} />;
  return <OneChoice block={block} answering={answering} />;
}

/** The words under a queued decision: what Not now does, and doesn't. */
export const NOT_NOW_LINE =
  'Not now keeps this open. Nothing is sent, published or spent until you pick.';

function OneChoice({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  const { showToast } = useOptionalToast();
  const [parked, setParked] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const questionId = useId();
  const answer = answering.answer ?? sent;
  const picked = pickedReply(
    block.options.map((o) => o.reply),
    answer
  );
  const off = !answering.reply;

  const choose = (reply: string) => {
    if (!answering.reply || !reply.trim()) return;
    answering.reply(reply.trim());
    if (!answering.staged) setSent(reply.trim());
  };

  // Asked by the Chief for another agent: who gets the answer.
  const forWhom = block.owner && block.ownerName ? `Chief · for ${block.ownerName}` : null;
  const kicker = forWhom && <p className="agent-block-choices__for">{forWhom}</p>;

  if (answer != null) {
    const option = picked >= 0 ? block.options[picked] : null;
    return (
      <div className="agent-block-choices" data-answered>
        {kicker}
        {block.question && <p className="agent-block-choices__question">{block.question}</p>}
        <div className="agent-block-choices__answer">
          <CheckIcon size={14} />
          <span>{option ? option.label : answer}</span>
        </div>
      </div>
    );
  }

  const otherKeys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      choose(other ?? '');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOther(null);
    }
  };

  const notNow = async () => {
    if (!answering.later) return;
    try {
      await answering.later();
      setParked(true);
    } catch (e) {
      toastFailure(showToast, e);
    }
  };

  return (
    <div className="agent-block-choices" data-owner={block.owner || undefined}>
      {kicker}
      {block.question && (
        <p id={questionId} className="agent-block-choices__question">
          {block.question}
        </p>
      )}
      <div
        className="agent-choice-list"
        role="group"
        aria-labelledby={block.question ? questionId : undefined}
        aria-label={block.question ? undefined : 'Options'}
      >
        {block.options.map((o, i) => (
          <OptionRow
            key={i}
            index={i}
            option={o}
            pickWord={block.owner ? 'Chief’s pick' : 'Recommended'}
            disabled={off}
            onPick={() => choose(o.reply)}
          />
        ))}
        {block.bare ? null : other == null ? (
          <button
            type="button"
            className="agent-choice"
            data-other
            disabled={off}
            onClick={() => {
              setOther('');
              requestAnimationFrame(() => otherRef.current?.focus());
            }}
          >
            <span className="agent-choice__mark" aria-hidden>
              {block.options.length + 1}
            </span>
            <span className="agent-choice__text">
              <span className="agent-choice__label">Other</span>
              <span className="agent-choice__description">Type your own answer</span>
            </span>
          </button>
        ) : (
          <div className="agent-choice agent-choice--typing">
            <TextArea
              ref={otherRef}
              rows={2}
              value={other}
              placeholder="Your answer"
              aria-label="Your answer"
              onChange={(e) => setOther(e.target.value)}
              onKeyDown={otherKeys}
            />
            <div className="agent-choice__actions">
              <Button variant="ghost" onClick={() => setOther(null)}>
                Cancel
              </Button>
              <Button variant="strong" disabled={!other.trim()} onClick={() => choose(other)}>
                {answering.staged ? 'Add to message' : 'Send'}
              </Button>
            </div>
          </div>
        )}
      </div>
      {off && <p className="agent-block-choices__off">Answer this in the agent's own chat.</p>}
      {block.decision && !off && (
        <div className="agent-block-choices__later">
          <p className="agent-block-choices__off">{NOT_NOW_LINE}</p>
          {parked ? (
            <span className="agent-block-choices__parked">Parked</span>
          ) : (
            <Button variant="ghost" onClick={() => void notNow()}>
              Not now
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function OptionRow({
  index,
  option,
  pickWord,
  disabled,
  onPick,
}: {
  index: number;
  option: ChoiceOption;
  pickWord: string;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className="agent-choice"
      data-recommended={option.recommended || undefined}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="agent-choice__mark" aria-hidden>
        {index + 1}
      </span>
      <span className="agent-choice__text">
        <span className="agent-choice__label">
          {option.label}
          {option.recommended && <span className="agent-choice__badge">{pickWord}</span>}
        </span>
        {option.description && (
          <span className="agent-choice__description">{option.description}</span>
        )}
        {option.why && <span className="agent-choice__description">Why: {option.why}</span>}
      </span>
    </button>
  );
}

/** A form's choice field: the same rows, as radios; picking again clears it. */
export function OptionRows({
  options,
  value,
  disabled,
  labelledBy,
  onChange,
}: {
  options: string[];
  value: string | undefined;
  disabled: boolean;
  labelledBy: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="agent-choice-list" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((o) => {
        const on = value === o;
        return (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={on}
            className="agent-choice"
            data-picked={on || undefined}
            disabled={disabled}
            onClick={() => onChange(on ? '' : o)}
          >
            <span className="agent-choice__radio" aria-hidden>
              {on && <CheckIcon size={12} />}
            </span>
            <span className="agent-choice__text">
              <span className="agent-choice__label">{o}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
