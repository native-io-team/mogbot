/**
 * An agent line with nothing to draw: no words (or only the no-reply marker,
 * "[nothing new]") and nothing else (a card, files, blocks, a result,
 * changes, links). The Mac no longer writes one (`runner::empty_bubble`), but
 * older chats hold them: 177 "[nothing new]" bubbles and 254 blank ones (an
 * admin's copy of another agent's card, whose words were the card) in three
 * weeks on one Mac. Desk and phone hide the bubble; a card it carries is
 * still drawn, and so is a timeline hanging under it.
 */

/** The fields the check reads; desk's and phone's messages both have them. */
export interface LineLike {
  kind: string;
  text: string;
  approval?: unknown;
  attachments?: readonly unknown[];
  failure?: unknown;
  changes?: unknown;
  session?: unknown;
  result?: unknown;
  revises?: unknown;
  decide?: readonly unknown[];
  blocks?: unknown;
  checkIn?: unknown;
  localLinks?: readonly unknown[];
  work?: unknown;
}

/** Whether the words alone say nothing: blank, or the marker alone. */
export function wordsSayNothing(text: string): boolean {
  const t = text
    .trim()
    .replace(/^[.`"\s]+|[.`"\s]+$/g, '')
    .toLowerCase();
  return t === '' || t === '[nothing new]' || t === 'nothing new';
}

/** Whether an agent line has nothing to draw at all (see above). */
export function isEmptyAgentLine(m: LineLike): boolean {
  return (
    m.kind === 'agent' &&
    wordsSayNothing(m.text ?? '') &&
    !m.approval &&
    !m.attachments?.length &&
    !m.failure &&
    !m.changes &&
    !m.session &&
    !m.result &&
    !m.revises &&
    !m.decide?.length &&
    !m.blocks &&
    !m.checkIn &&
    !m.localLinks?.length &&
    !m.work
  );
}
