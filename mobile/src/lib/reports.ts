/**
 * The Chief's chat keeps agent traffic out of the way (1.1.3, "Chief is the
 * one voice"): every line between agents since your last message is one
 * centred row, "5 agents reported", that opens to a line per agent, its name
 * and a few words on what it reported. The decisions and the finished work
 * reach you as cards. The desk's rule (src/lib/agents.ts `buildChatItems`
 * with `reports`, `reportLines`, `reportsLabel`, `reportSummary`), so both
 * fold the same lines and say the same words. Pure, so it's tested.
 */

import type { AgentMessage } from '@shipstudio/companion-protocol';

/** A peer id the Mac gives an outside assistant's import lines; never folded. */
const CONNECTOR_PEER = 'connector:';

const isPeerLine = (m: AgentMessage) =>
  (m.kind === 'sent_to_agent' || m.kind === 'from_agent') &&
  !!m.peer &&
  !m.peer.id.startsWith(CONNECTOR_PEER);

/** One "N agents reported" row: the lines between agents it holds, oldest first. */
export interface ReportsFold {
  reports: AgentMessage[];
  /** The first line's time: where the row sits. */
  ts: number;
}

type Peer = NonNullable<AgentMessage['peer']>;

/** One agent on the row: who, and what it reported. */
export interface ReportLine {
  peer: Peer;
  /** Its newest report's summary; for an agent only messaged, what was asked. */
  summary: string;
  /** It sent something back (not only messaged by the Chief). */
  reported: boolean;
}

/**
 * The rows with every line between agents since your last message folded
 * into one row, at the first one's place. Your message, or a new time line
 * (`breaks` says where one falls), starts a new row: traffic from hours ago
 * doesn't take in what just came.
 */
export function foldReports<R extends object>(
  rows: (AgentMessage | R)[],
  tsOf: (row: AgentMessage | R) => number,
  breaks: (ts: number, prevTs: number | undefined) => boolean
): (AgentMessage | R | ReportsFold)[] {
  const out: (AgentMessage | R | ReportsFold)[] = [];
  let open: ReportsFold | null = null;
  let prevTs: number | undefined;
  for (const row of rows) {
    const ts = tsOf(row);
    if (breaks(ts, prevTs)) open = null;
    prevTs = ts;
    const m = 'kind' in row && 'id' in row ? row : null;
    if (m && isPeerLine(m)) {
      if (open) open.reports.push(m);
      else {
        open = { reports: [m], ts: m.ts };
        out.push(open);
      }
      continue;
    }
    if (m?.kind === 'user') open = null;
    out.push(row);
  }
  return out;
}

export const isReportsFold = (row: object): row is ReportsFold => 'reports' in row;

/** Each agent on a reports row, in the order they first appear. */
export function reportLines(messages: AgentMessage[]): ReportLine[] {
  const byPeer = new Map<string, { peer: Peer; from?: AgentMessage; to?: AgentMessage }>();
  for (const m of messages) {
    if (!m.peer) continue;
    const entry = byPeer.get(m.peer.id) ?? { peer: m.peer };
    if (m.kind === 'from_agent') entry.from = m;
    else entry.to = m;
    byPeer.set(m.peer.id, entry);
  }
  return [...byPeer.values()].map(({ peer, from, to }) => ({
    peer,
    reported: !!from,
    summary: from
      ? reportSummary(from)
      : `${to?.answer ? 'Replied' : 'Asked'}: ${reportSummary(to!)}`,
  }));
}

/** "5 agents reported", "Lead Gen reported", or "Messaged 2 agents" when none has yet. */
export function reportsLabel(lines: ReportLine[]): string {
  const reported = lines.filter((l) => l.reported);
  if (reported.length === 1) return `${reported[0].peer.name} reported`;
  if (reported.length > 1) return `${reported.length} agents reported`;
  return lines.length === 1 ? `Messaged ${lines[0].peer.name}` : `Messaged ${lines.length} agents`;
}

/** Longest a summary on a reports row runs before it is cut. */
export const REPORT_SUMMARY_MAX = 40;

/**
 * What a line between agents says, in a few words: the Mac's `summary`, else
 * its first sentence, markdown dropped, cut at a word near 40 characters.
 */
export function reportSummary(m: Pick<AgentMessage, 'text' | 'summary'>): string {
  const given = m.summary?.trim();
  if (given) return given;
  const plain = m.text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#+|[-*>]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .trim();
  const first = (/^[^\n]*?[.!?](?=\s|$)/.exec(plain)?.[0] ?? plain.split('\n')[0]).trim();
  const sentence = first.replace(/[.!]$/, '');
  if (sentence.length <= REPORT_SUMMARY_MAX) return sentence;
  const cut = sentence.slice(0, REPORT_SUMMARY_MAX);
  const space = cut.lastIndexOf(' ');
  return `${(space > REPORT_SUMMARY_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`;
}
