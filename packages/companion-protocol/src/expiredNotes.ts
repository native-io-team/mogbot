/**
 * Expired requests, one line not sixty: a sweep writes ONE note per
 * conversation (`expiry::expired_notes` on the Mac), "N requests expired
 * unanswered…" with the list under it, and the chat folds it behind Show.
 * Older logs hold one "Expired unanswered: X…" line per card; consecutive
 * ones are folded into the same single note on display. Nothing in the log
 * changes. Desk and phone alike.
 */

const ONE = /^Expired unanswered: ([\s\S]*)\. Ask again if you still want it\.$/;
const MANY = /^\d+ requests? expired unanswered\./;

/** What an expired-requests note lists, or null for any other line. */
export function expiredItems(text: string): string[] | null {
  const one = ONE.exec(text);
  if (one) return [one[1]];
  const [head, ...rows] = text.split('\n');
  if (!MANY.test(head)) return null;
  return rows.map((r) => r.replace(/^- /, '')).filter((r) => r.length > 0);
}

/** "3 requests expired unanswered": the folded line's words. */
export function expiredHead(count: number): string {
  return `${count} ${count === 1 ? 'request' : 'requests'} expired unanswered`;
}

/** The note several expired requests are, in the Mac's own form. */
export function expiredText(items: string[]): string {
  return [
    `${items.length} requests expired unanswered. Ask again if you still want any.`,
    ...items.map((i) => `- ${i}`),
  ].join('\n');
}

type Line = { kind: string; text: string; conversation?: string | null };

const items = (m: Line) => (m.kind === 'note' ? expiredItems(m.text) : null);

/**
 * Consecutive expired-request notes (in the same conversation) as one: the
 * first one's message, listing them all. Everything else passes as it is.
 */
export function foldExpiredNotes<T extends Line>(messages: T[]): T[] {
  let out: T[] | null = null;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const first = items(m);
    let j = i + 1;
    const all = first ? [...first] : [];
    while (
      first &&
      j < messages.length &&
      (messages[j].conversation ?? null) === (m.conversation ?? null)
    ) {
      const more = items(messages[j]);
      if (!more) break;
      all.push(...more);
      j++;
    }
    if (j - i < 2) {
      out?.push(m);
      continue;
    }
    out ??= messages.slice(0, i);
    out.push({ ...m, text: expiredText(all) });
    i = j - 1;
  }
  return out ?? messages;
}
