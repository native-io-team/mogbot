/**
 * "Done means" under the reply (`agents/done_status.rs`), desk and phone
 * alike: the Mac writes what done means for an ask on the user's message;
 * the chat draws it under the last plain reply after that message, before
 * the user's next one.
 */

/** What done means for an ask. Running while its turn runs; Claimed once it finished. */
export interface DoneCheck {
  text: string;
  state: 'running' | 'claimed';
}

/** The fields of a message the placement reads. */
export interface DoneCheckLine {
  id: string;
  kind: string;
  text: string;
  result?: unknown;
  decide?: readonly unknown[];
  doneCheck?: DoneCheck;
}

/** The word on the tag. Nothing says Verified until a checker passes its eval. */
export function doneCheckWord(check: DoneCheck): string | null {
  return check.state === 'claimed' ? 'Claimed' : null;
}

/** A plain reply a done-check line can hang under (not a card or a result). */
function plainReply(m: DoneCheckLine): boolean {
  return m.kind === 'agent' && !m.result && !m.decide?.length && m.text.trim() !== '';
}

/**
 * Which reply shows which done-check, by reply id: a user message's check
 * goes under the last plain reply after it, before the next user message;
 * with no reply yet, nowhere. Pure.
 */
export function doneCheckReplies(messages: readonly DoneCheckLine[]): Map<string, DoneCheck> {
  const out = new Map<string, DoneCheck>();
  let open: DoneCheck | undefined;
  let last: string | undefined;
  const settle = () => {
    if (open && last) out.set(last, open);
  };
  for (const m of messages) {
    if (m.kind === 'user') {
      settle();
      open = m.doneCheck;
      last = undefined;
    } else if (open && plainReply(m)) {
      last = m.id;
    }
  }
  settle();
  return out;
}
