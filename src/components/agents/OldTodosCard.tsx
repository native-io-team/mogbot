/**
 * One bar above an agent's composer: its open lines from the old task list
 * (`lib/oldTodos`). Keep in memory puts one line naming them in its memory;
 * Clear just puts the bar away. Either way the old file is kept, renamed,
 * and nothing restarts on its own.
 *
 * @module components/agents/OldTodosCard
 */

import { useEffect, useState } from 'react';
import { ListIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { TextButton } from '../primitives/TextButton';
import { ConversationBar } from './AgentCard';
import { useAsyncState } from '../../hooks/useAsyncState';
import { useOptionalToast } from '../../contexts/ToastContext';
import { asCommandError, formatCommandError } from '../../lib/errors';
import {
  answerOldTodos,
  getOldTodos,
  OLD_TODOS_WORDS,
  oldTodosTitle,
  type OldTodos,
} from '../../lib/oldTodos';

export function OldTodosCard({ agentId }: { agentId: string }) {
  const { data, execute } = useAsyncState<OldTodos | null, [string]>(getOldTodos);
  const { showToast } = useOptionalToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);

  // Keyed by agent where it is drawn, so its state starts fresh per agent.
  useEffect(() => {
    execute(agentId).catch(() => undefined);
  }, [agentId, execute]);

  if (gone || !data || data.count === 0) return null;

  const answer = (keep: boolean) => {
    setBusy(true);
    answerOldTodos(agentId, keep)
      .then(() => setGone(true))
      .catch((e: unknown) => showToast(formatCommandError(asCommandError(e)), 'error'))
      .finally(() => setBusy(false));
  };

  // A one-time notice, so a Bar above the composer (the conversation's state
  // until it's answered), not a card in the history: one line and its two
  // answers, with the lines themselves behind Show them.
  return (
    <ConversationBar
      data-testid="old-todos"
      icon={<ListIcon size={12} />}
      title={oldTodosTitle(data.count)}
      detail={OLD_TODOS_WORDS.detail}
      actions={
        <>
          <TextButton onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? OLD_TODOS_WORDS.hide : OLD_TODOS_WORDS.show}
          </TextButton>
          <TextButton disabled={busy} onClick={() => answer(false)}>
            {OLD_TODOS_WORDS.clear}
          </TextButton>
          <Button variant="secondary" size="compact" disabled={busy} onClick={() => answer(true)}>
            {OLD_TODOS_WORDS.keep}
          </Button>
        </>
      }
    >
      {open && (
        <ul className="agent-old-todos__list">
          {data.titles.map((t, i) => (
            <li key={`${i}-${t}`}>{t}</li>
          ))}
        </ul>
      )}
    </ConversationBar>
  );
}
