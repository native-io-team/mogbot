/**
 * The Chief's choice card: one question, the Chief's pick first and already
 * selected, each option a radio row with an "Example: …" line under it, and
 * "Other" as a field of its own, always last. Choose sends what's selected
 * as your message; Not now parks a queued decision (nothing picked, sent,
 * published or spent).
 *
 * Only in the Chief's own chat, for a single question; anywhere else, and
 * for several questions, a choices block is the usual card.
 *
 * @module components/agents/blocks/BlockChiefChoice
 */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { CheckIcon } from '@/components/icons';
import { useOptionalToast } from '../../../contexts/ToastContext';
import { toastFailure } from '../../../lib/toastFailure';
import { Button } from '../../primitives/Button';
import {
  pickedReply,
  type ChoiceOption,
  type ChoicesBlock,
} from '../../../../packages/companion-protocol/src/blocks';
import type { Answering } from './blockReply';

export const CHIEF_CHOICE_EYEBROW = 'Chief needs a choice';

/** The Chief's pick first, the rest in the order given (the Mac sorts too; an older one may not). */
export function pickFirst(options: readonly ChoiceOption[]): ChoiceOption[] {
  const pick = options.findIndex((o) => o.recommended);
  if (pick <= 0) return [...options];
  return [options[pick], ...options.slice(0, pick), ...options.slice(pick + 1)];
}

/** The line under an option: its example, else its description as written. */
export function exampleLine(option: ChoiceOption): string | null {
  const example = option.example?.trim();
  if (example) return `Example: ${example}`;
  return option.description?.trim() || null;
}

const OTHER = -1;

export function BlockChiefChoice({
  block,
  answering,
}: {
  block: ChoicesBlock;
  answering: Answering;
}) {
  const { showToast } = useOptionalToast();
  const options = pickFirst(block.options);
  const hasPick = options[0]?.recommended === true;
  const [selected, setSelected] = useState<number | null>(hasPick ? 0 : null);
  const [other, setOther] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [parked, setParked] = useState(false);
  const otherRef = useRef<HTMLInputElement>(null);
  const questionId = useId();
  const name = useId();
  const answer = answering.answer ?? sent;
  const off = !answering.reply;

  const eyebrow = block.ownerName
    ? `${CHIEF_CHOICE_EYEBROW} · for ${block.ownerName}`
    : CHIEF_CHOICE_EYEBROW;
  const head = (
    <>
      <p className="agent-chief-choice__eyebrow">{eyebrow}</p>
      {block.question && (
        <p id={questionId} className="agent-chief-choice__question">
          {block.question}
        </p>
      )}
    </>
  );

  if (answer != null) {
    const picked = pickedReply(
      options.map((o) => o.reply),
      answer
    );
    return (
      <div className="agent-chief-choice" data-answered data-owner={block.owner || undefined}>
        {head}
        <div className="agent-block-choices__answer">
          <CheckIcon size={14} />
          <span>{picked >= 0 ? options[picked].label : answer}</span>
        </div>
      </div>
    );
  }

  const reply =
    selected === OTHER ? other.trim() : selected != null ? options[selected]?.reply.trim() : '';
  const choose = () => {
    if (!answering.reply || !reply) return;
    answering.reply(reply);
    if (!answering.staged) setSent(reply);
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
  const otherKeys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      choose();
    }
  };

  return (
    <div className="agent-chief-choice" data-owner={block.owner || undefined}>
      {head}
      <p className="agent-chief-choice__hint">
        {hasPick ? 'Pick one. Chief’s pick is first.' : 'Pick one.'}
      </p>
      <div
        className="agent-chief-choice__options"
        role="radiogroup"
        aria-labelledby={block.question ? questionId : undefined}
        aria-label={block.question ? undefined : 'Options'}
      >
        {options.map((o, i) => {
          const line = exampleLine(o);
          return (
            <label
              key={i}
              className="agent-chief-choice__option"
              data-selected={selected === i || undefined}
            >
              <input
                type="radio"
                className="agent-chief-choice__radio"
                name={name}
                checked={selected === i}
                disabled={off}
                onChange={() => setSelected(i)}
              />
              <span className="agent-chief-choice__text">
                <span className="agent-chief-choice__label">
                  {o.label}
                  {o.recommended && i === 0 && (
                    <span className="agent-chief-choice__pick">Chief’s pick</span>
                  )}
                </span>
                {line && <span className="agent-chief-choice__example">{line}</span>}
                {o.why && <span className="agent-chief-choice__example">Why: {o.why}</span>}
              </span>
            </label>
          );
        })}
        <label
          className="agent-chief-choice__option"
          data-other
          data-selected={selected === OTHER || undefined}
        >
          <input
            type="radio"
            className="agent-chief-choice__radio"
            name={name}
            aria-label="Other"
            checked={selected === OTHER}
            disabled={off}
            onChange={() => {
              setSelected(OTHER);
              otherRef.current?.focus();
            }}
          />
          <input
            ref={otherRef}
            type="text"
            className="agent-chief-choice__other"
            placeholder="Other: type your own answer"
            aria-label="Other: your own answer"
            value={other}
            disabled={off}
            onFocus={() => setSelected(OTHER)}
            onChange={(e) => {
              setOther(e.target.value);
              setSelected(OTHER);
            }}
            onKeyDown={otherKeys}
          />
        </label>
      </div>
      {off ? (
        <p className="agent-block-choices__off">Answer this in the agent's own chat.</p>
      ) : (
        <div className="agent-chief-choice__actions">
          {block.decision &&
            (parked ? (
              <span className="agent-block-choices__parked">Parked</span>
            ) : (
              <Button variant="ghost" onClick={() => void notNow()}>
                Not now
              </Button>
            ))}
          <Button variant="strong" disabled={!reply} onClick={choose}>
            {answering.staged ? 'Add to message' : 'Choose'}
          </Button>
        </div>
      )}
    </div>
  );
}
