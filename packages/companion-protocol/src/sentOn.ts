/**
 * An answer on the Chief's question for another agent (desktop
 * `agents/chief_decisions.rs`): the Mac sends the words to that agent and
 * puts one quiet line in the Chief's chat, "Sent to <agent>: “…”". That line
 * is the answer as shown; the user's own bubble above it would say the same
 * words twice, so it is left out (desk and phone alike). Only when that very
 * line follows: an answer that wasn't sent on keeps its bubble.
 */

interface Line {
  id: string;
  kind: string;
  text: string;
  answers?: string;
  peer?: { id: string; name: string };
}

/** The Mac's words for it (`chief_decisions::sent_line`). */
export function sentLine(owner: string, said: string): string {
  const words = said.trim();
  const short = Array.from(words).slice(0, 200).join('');
  return `Sent to ${owner}: “${short}${short.length < words.length ? '…' : ''}”`;
}

/** How far after the answer its "Sent to" line may be. */
const LOOK_AHEAD = 4;

/** The ids of the user's answers that a "Sent to" line already shows. */
export function sentOnAnswers(messages: readonly Line[]): Set<string> {
  const out = new Set<string>();
  messages.forEach((m, i) => {
    if (m.kind !== 'user' || !m.answers) return;
    for (const next of messages.slice(i + 1, i + 1 + LOOK_AHEAD)) {
      if (next.kind === 'user') return;
      if (next.kind === 'note' && next.peer && next.text === sentLine(next.peer.name, m.text)) {
        out.add(m.id);
        return;
      }
    }
  });
  return out;
}
