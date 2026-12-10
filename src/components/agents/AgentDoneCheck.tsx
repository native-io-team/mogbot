import type { DoneCheck } from '../../lib/agents';
import { doneCheckWord } from '../../lib/doneCheck';

/**
 * One quiet line under a reply: what done means for the ask it answers, and
 * "Claimed" once the turn finished (the agent says so; nothing checked it).
 * Neutral in both themes, never the accent. The tag is bound to the last
 * word, so it never sits on a line of its own.
 */
export function DoneCheckLine({ check }: { check: DoneCheck }) {
  const word = doneCheckWord(check);
  const text = `Done means: ${check.text.trim()}`;
  const cut = text.lastIndexOf(' ');
  const head = word && cut > 0 ? text.slice(0, cut + 1) : text;
  const tail = word && cut > 0 ? text.slice(cut + 1) : '';
  return (
    <p className="agent-done-check" data-state={check.state}>
      {head}
      {word && (
        <span className="agent-done-check__end">
          {tail}
          <span className="agent-done-check__tag">{word}</span>
        </span>
      )}
    </p>
  );
}
