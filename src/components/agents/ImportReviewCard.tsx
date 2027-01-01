/**
 * The one card an import over the connector ends on (`agents/review.rs`):
 * every agent the other assistant proposed, for the user to check and keep.
 * Nothing exists until Import is pressed, and then only what's ticked.
 *
 * Each agent's instructions are on the card from the start (the first lines,
 * then "Show all"): agents arrive ticked, so what they would run is in view
 * before Import, not behind a row that has to be opened.
 *
 * The rules it shows are the backend's: a name already taken here (or one
 * that only looks like it) comes in as a copy ("Finance (from Grok)") unless
 * the user picks Replace, which lists every consequence first (new
 * instructions as a diff, a fresh conversation, routines paused, project
 * unbound, Always-allow rules and, unless kept, saved logins removed);
 * routines arrive paused; logins become sign-in cards (connect, never a
 * password), set up together in "What your team needs"; no
 * permissions come across; the Chief's own notes are an optional item, off
 * unless ticked. Only this card imports: the phone shows "Review on your Mac".
 *
 * @module components/agents/ImportReviewCard
 */

import { isFocusClick } from '../../lib/firstClick';
import { memo, useEffect, useMemo, useState } from 'react';
import { CheckIcon, DownloadIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { Checkbox } from '../primitives/Checkbox';
import { TextButton } from '../primitives/TextButton';
import { SegmentedControl } from '../primitives/SegmentedControl';
import { useOptionalToast } from '../../contexts/ToastContext';
import { requestAgentsIntent } from '../../commands/useAgentsCommands';
import { useAsyncState } from '../../hooks/useAsyncState';
import { useAgentsList } from '../../lib/agentsStore';
import { asCommandError, formatCommandError } from '../../lib/errors';
import {
  applyImportReview,
  copyName,
  currentImportReview,
  type AgentMessage,
  type ConnectorCard,
  type ImportClash,
  type ImportPicks,
  type ImportProposal,
} from '../../lib/agents';
import { ImportAgentRow, ImportSection, plural } from './ImportParts';
import { AgentCard } from './AgentCard';
import { INDEPENDENCE_LABEL } from '../../lib/agentIndependence';
import { THIS_COMPUTER } from '../../lib/computer';

/** Past this, a line diff isn't drawn: both texts are shown whole instead. */
const MAX_DIFF_CHARS = 40_000;
const MAX_DIFF_CELLS = 1_000_000;

/**
 * Line diff, current → proposed: what Replace would change. `null` when the
 * texts are too big to diff here without freezing the window (the table is
 * lines × lines): the card then shows both in full.
 */
export function lineDiff(
  before: string,
  after: string
): { kind: 'same' | 'del' | 'add'; text: string }[] | null {
  if (before.length + after.length > MAX_DIFF_CHARS) return null;
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) return null;
  // Longest common subsequence over lines.
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { kind: 'same' | 'del' | 'add'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: 'del', text: a[i++] });
    else out.push({ kind: 'add', text: b[j++] });
  }
  while (i < n) out.push({ kind: 'del', text: a[i++] });
  while (j < m) out.push({ kind: 'add', text: b[j++] });
  return out;
}

/** Lines of an agent's instructions shown before "Show all". */
export const PREVIEW_LINES = 6;
/** On a card bringing many agents, fewer lines each, so the list stays scannable. */
export const PREVIEW_LINES_MANY = 3;
/** More agents than this on one card and each one's instructions are shortened. */
export const MANY_AGENTS = 5;
/**
 * Characters shown before "Show all", for instructions written as one long
 * paragraph (common in exports): counting lines alone would show it whole.
 */
export const PREVIEW_CHARS = 480;

/** The opening of `text`, at most `lines` lines and `chars` characters, cut at a word; null when that's all of it. */
export function previewOf(text: string, lines: number, chars: number): string | null {
  let head = text.split('\n').slice(0, lines).join('\n');
  if (head.length > chars) {
    const cut = head.slice(0, chars);
    const space = cut.lastIndexOf(' ');
    head = (space > chars * 0.6 ? cut.slice(0, space) : cut).trimEnd();
  }
  return head.length < text.trimEnd().length ? head : null;
}

/**
 * An agent's instructions, on the card before anything else about it: the
 * first lines inline and the rest one click away, so what an import would
 * run is read before Import, never hidden behind a row that has to be opened.
 */
function Instructions({ name, text, lines }: { name: string; text: string; lines: number }) {
  const [all, setAll] = useState(false);
  const count = text.split('\n').length;
  const head = previewOf(text, lines, PREVIEW_CHARS);
  const long = head !== null;
  return (
    <div className="agent-import-review__instructions">
      {/* Prose, as written: instructions are read, not copied as code. */}
      <p
        className="agent-import-review__text agent-import-review__text--preview"
        data-all={all || undefined}
        // The preview scrolls, so the keyboard has to be able to reach it.
        tabIndex={all ? undefined : 0}
        aria-label={`${name}’s instructions`}
      >
        {/* "…" only where a sentence was cut: "changed.…" reads as a typo. */}
        {all || !long ? text : /[.!?:]$/.test(head) ? head : `${head}…`}
      </p>
      {long && (
        <TextButton onClick={() => setAll((v) => !v)} aria-expanded={all}>
          {all ? 'Show less' : count > 1 ? `Show all ${count} lines` : 'Show all'}
        </TextButton>
      )}
    </div>
  );
}

const lastSegment = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

/** Every consequence of Replace, said plainly, for this agent as it is now. */
function ReplaceConsequences({
  proposal: p,
  clash,
  keepLogins,
  disabled,
  onKeepLogins,
}: {
  proposal: ImportProposal;
  clash: ImportClash;
  keepLogins: boolean;
  disabled: boolean;
  onKeepLogins: (keep: boolean) => void;
}) {
  const yours = clash.name || p.name;
  const diff = lineDiff(clash.instructions, p.instructions);
  const logins = clash.logins ?? [];
  const routines = clash.activeRoutines ?? 0;
  const rules = clash.rules ?? 0;
  return (
    <>
      <ul className="agent-import-review__consequences" aria-label={`Replacing your ${yours}`}>
        <li>Its instructions become these. Its memory is kept.</li>
        {p.role && p.role !== clash.role && (
          <li>
            Its role becomes “{p.role}”{clash.role ? ` (now “${clash.role}”)` : ''}.
          </li>
        )}
        {clash.conversation && <li>It starts a fresh conversation.</li>}
        {routines > 0 && (
          <li>{routines === 1 ? 'Its routine is' : `Its ${routines} routines are`} paused.</li>
        )}
        {clash.project && <li>It’s no longer bound to {lastSegment(clash.project)}.</li>}
        {rules > 0 && (
          <li>
            {rules === 1 ? 'Its “Always allow” rule is' : `Its ${rules} “Always allow” rules are`}{' '}
            removed.
          </li>
        )}
        {logins.length > 0 && (
          <li>
            {keepLogins
              ? `It keeps its saved logins: ${logins.join(', ')}.`
              : `Its saved logins are removed: ${logins.join(', ')}.`}
          </li>
        )}
      </ul>
      {logins.length > 0 && (
        <label className="agent-import-review__keep">
          <Checkbox
            checked={keepLogins}
            disabled={disabled}
            onChange={onKeepLogins}
            label="Keep its saved logins"
          />
          <span aria-hidden>Keep its saved logins</span>
        </label>
      )}
      {diff ? (
        <pre className="agent-import-review__diff" aria-label="What changes">
          {diff.map((l, i) => (
            <span key={i} data-kind={l.kind}>
              {l.kind === 'del' ? '− ' : l.kind === 'add' ? '+ ' : '  '}
              {l.text || ' '}
              {'\n'}
            </span>
          ))}
        </pre>
      ) : (
        <>
          <p className="agent-import-review__muted">
            The instructions differ. Both are too long to compare line by line, so here are both.
          </p>
          <h4>Your {yours}’s now</h4>
          <p className="agent-import-review__text">{clash.instructions}</p>
          <h4>What they become</h4>
          <p className="agent-import-review__text">{p.instructions}</p>
        </>
      )}
    </>
  );
}

type Choice = 'copy' | 'replace';

interface RowProps {
  proposal: ImportProposal;
  source: string;
  kept: boolean;
  choice: Choice;
  keepLogins: boolean;
  disabled: boolean;
  onKeep: (kept: boolean) => void;
  onChoice: (choice: Choice) => void;
  onKeepLogins: (keep: boolean) => void;
  /** Lines of its instructions shown before "Show all". */
  previewLines: number;
}

function ProposalRow({
  proposal: p,
  source,
  kept,
  choice,
  keepLogins,
  disabled,
  onKeep,
  onChoice,
  onKeepLogins,
  previewLines,
}: RowProps) {
  const memory = p.memory.split('\n').filter((l) => l.trim());
  const arrivesAs = p.clash && choice === 'copy' ? copyName(p.name, source) : p.name;
  const yours = p.clash?.name || p.name;
  // "Ѕite" (Cyrillic Ѕ) is matched to your Site, and the card says so.
  const lookalike = !!p.clash?.name && p.clash.name.toLowerCase() !== p.name.toLowerCase();
  const watches = p.watches ?? [];
  const skills = p.skills ?? [];
  const apps = p.apps ?? [];
  const keep = [p.preferences ?? '', p.context ?? '']
    .flatMap((t) => t.split('\n'))
    .map((l) => l.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean);
  const history = p.history?.conversations ?? 0;
  const foreignPaths = p.foreignPaths ?? [];
  const foreignTools = p.foreignTools ?? [];
  const counts = [
    memory.length && `${memory.length} ${memory.length === 1 ? 'memory' : 'memories'}`,
    p.routines.length && `${plural(p.routines.length, 'routine')} (paused)`,
    watches.length && `watches for ${plural(watches.length, 'thing')}`,
    skills.length && plural(skills.length, 'skill'),
    p.logins.length && plural(p.logins.length, 'login'),
    history && plural(history, 'past conversation'),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <ImportAgentRow
      name={arrivesAs}
      avatarName={p.name}
      color="gray"
      look={p.look}
      chip={
        p.clash
          ? choice === 'replace'
            ? { kind: 'replace', label: `Replaces your ${yours}` }
            : { kind: 'taken', label: lookalike ? `Looks like your ${yours}` : 'Name taken here' }
          : { kind: 'new', label: 'New' }
      }
      role={p.role || undefined}
      counts={counts || (!p.instructions ? 'Name and role only' : undefined)}
      select={{ checked: kept, disabled, onChange: onKeep, label: `Import ${p.name}` }}
      inline={
        p.instructions ? (
          <Instructions name={p.name} text={p.instructions} lines={previewLines} />
        ) : undefined
      }
      detail={() => (
        <>
          {p.clash && kept && (
            <div className="agent-import-review__clash">
              <SegmentedControl<Choice>
                aria-label={`What to do with your ${yours}`}
                value={choice}
                onValueChange={onChoice}
                options={[
                  { value: 'copy', label: `Add as ${copyName(p.name, source)}` },
                  { value: 'replace', label: `Replace your ${yours}` },
                ]}
              />
              {choice === 'replace' && (
                <ReplaceConsequences
                  proposal={p}
                  clash={p.clash}
                  keepLogins={keepLogins}
                  disabled={disabled}
                  onKeepLogins={onKeepLogins}
                />
              )}
            </div>
          )}
          {memory.length > 0 && (
            <ImportSection title="Memory">
              <ul className="agents-import-agent__memory">
                {memory.map((line, i) => (
                  <li key={i}>{line.replace(/^\s*[-•]\s*/, '')}</li>
                ))}
              </ul>
            </ImportSection>
          )}
          {p.routines.length > 0 && (
            <ImportSection title="Routines · arrive paused">
              <ul className="agents-import-agent__memory">
                {p.routines.map((r, i) => (
                  <li key={i}>
                    <strong>{r.schedule ?? r.when}</strong> · {r.what}
                    {r.refused && (
                      <span className="agent-import-review__refused">
                        {' '}
                        Won’t be set: {r.refused}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {watches.length > 0 && (
            <ImportSection title="What it watches for · kept in its memory, set up here when you ask">
              <ul className="agents-import-agent__memory">
                {watches.map((w, i) => (
                  <li key={i}>
                    <strong>When {w.when.replace(/^when\s+/i, '')}</strong> · {w.what}
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {skills.length > 0 && (
            <ImportSection title="Skills">
              <ul className="agents-import-agent__memory">
                {skills.map((s) => (
                  <li key={s.slug}>
                    <strong>{s.name}</strong>
                    {s.when ? ` · ${s.when}` : ''}
                    <pre className="agent-skill-card__steps">{s.steps}</pre>
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {keep.length > 0 && (
            <ImportSection title="Preferences and context · added to its memory">
              <ul className="agents-import-agent__memory">
                {keep.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </ImportSection>
          )}
          {apps.length > 0 && (
            <ImportSection
              title={`${p.look ? 'Apps it needs' : `Apps it used with ${source}`} · here it asks before connecting`}
            >
              <ul className="agents-import-agent__memory">
                {apps.map((a) => (
                  <li key={a.name}>
                    {a.name}
                    {a.purpose && ` · ${a.purpose}`}
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {history > 0 && p.history && (
            <ImportSection title="Past conversations · read-only, for it to look back on">
              <p className="agents-import-agent__none">
                {plural(history, 'conversation')}, {plural(p.history.messages, 'message')} arrived
                {p.history.capped ? ' (not all: a limit was reached)' : ''}.
                {p.history.masked
                  ? ` ${plural(p.history.masked, 'thing')} that looked like a password or key ${
                      p.history.masked === 1 ? 'was' : 'were'
                    } removed.`
                  : ''}
              </p>
            </ImportSection>
          )}
          {foreignPaths.length > 0 && (
            <ImportSection
              title={`Paths from ${source} that aren’t on ${THIS_COMPUTER} · marked in its text`}
            >
              <ul className="agents-import-agent__memory">
                {foreignPaths.map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {foreignTools.length > 0 && (
            <ImportSection title={`Tools from ${source} · what it uses here instead`}>
              <ul className="agents-import-agent__memory">
                {foreignTools.map((t) => (
                  <li key={t.name}>
                    <code>{t.name}</code> · {t.here ?? 'not available here'}
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {p.look?.independence && (
            <ImportSection title="Independence">
              <p className="agents-import-agent__none">
                Suggests {INDEPENDENCE_LABEL[p.look.independence]}. Used only if that’s stricter
                than your team’s.
              </p>
            </ImportSection>
          )}
          {p.logins.length > 0 && (
            <ImportSection title="Logins it needs · you connect them on sign-in cards, never a password">
              <ul className="agents-import-agent__memory">
                {p.logins.map((l) => (
                  <li key={l.name}>
                    <code>{l.name}</code>
                    {l.purpose && ` · ${l.purpose}`}
                  </li>
                ))}
              </ul>
            </ImportSection>
          )}
          {!p.clash &&
            memory.length === 0 &&
            !p.routines.length &&
            !p.logins.length &&
            !watches.length &&
            !keep.length &&
            !apps.length &&
            !history && <p className="agents-import-agent__none">Nothing else came with it.</p>}
        </>
      )}
    />
  );
}

interface ImportReviewCardProps {
  message: AgentMessage;
  card: ConnectorCard;
  chiefName: string;
  arrived?: boolean;
  /** Don't import: the chat's own card answer (Deny). */
  onAnswer: (requestId: string, allow: boolean) => Promise<unknown>;
}

/**
 * "Imported Finance (from Grok), Travel" with each name that is an agent here
 * a link to its chat: the import ends with the user talking to them.
 */
function ImportedNames({ line }: { line: string }) {
  const team = useAgentsList();
  const rest = line.startsWith('Imported ') ? line.slice('Imported '.length) : null;
  if (!rest) return <>{line}</>;
  const names = rest.split(', ');
  return (
    <span>
      Imported{' '}
      {names.map((name, i) => {
        const agent = team.find((a) => a.name === name);
        return (
          <span key={`${i}-${name}`}>
            {agent ? (
              <TextButton
                tabIndex={0}
                aria-label={`Open ${name}`}
                onClick={() => requestAgentsIntent({ kind: 'open', agentId: agent.id })}
              >
                {name}
              </TextButton>
            ) : (
              name
            )}
            {i < names.length - 1 ? ', ' : ''}
          </span>
        );
      })}
    </span>
  );
}

export const ImportReviewCard = memo(function ImportReviewCard({
  message,
  card,
  chiefName,
  arrived,
  onAnswer,
}: ImportReviewCardProps) {
  const approval = message.approval!;
  const pending = approval.status === 'pending';
  // The card carries what it was posted with; what's taken here is read
  // again now (a card kept across a restart, an agent edited since), and
  // again after a refused Import.
  const { data: fresh, execute: refresh } = useAsyncState(() =>
    currentImportReview(message.agentId, approval.requestId)
  );
  useEffect(() => {
    if (pending) void refresh();
  }, [pending, refresh]);
  const review = fresh ?? card.review;
  const proposals = useMemo(() => review?.proposals ?? [], [review]);
  const [kept, setKept] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(proposals.map((p) => [p.key, true]))
  );
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [keepLogins, setKeepLogins] = useState<Record<string, boolean>>({});
  // What the other assistant told the Chief, by area, is the point of a
  // thorough import: ticked by default then, still applied only on Import.
  const [notes, setNotes] = useState(() => !!review?.coverage && !!review?.chiefNotes);
  const [busy, setBusy] = useState(false);
  const { showToast } = useOptionalToast();
  const count = proposals.filter((p) => kept[p.key]).length;

  const submit = async (picks: ImportPicks | null) => {
    setBusy(true);
    try {
      if (picks) await applyImportReview(message.agentId, approval.requestId, picks);
      else await onAnswer(approval.requestId, false);
    } catch (e) {
      showToast(formatCommandError(asCommandError(e)), 'error');
      // A Replace refused because the agent changed: show it as it is now.
      void refresh();
    } finally {
      setBusy(false);
    }
  };

  const outcome =
    approval.status === 'allowed'
      ? (approval.choice ?? 'Imported')
      : approval.status === 'denied'
        ? 'Not imported. Nothing was created.'
        : approval.status === 'expired'
          ? 'The import was stopped. Nothing was created.'
          : null;

  return (
    <div
      className="agent-chat__row agent-chat__row--agent agent-chat__row--card"
      data-arrived={arrived || undefined}
      data-message-ids={message.id}
    >
      <AgentCard
        as="section"
        className="agent-import-review"
        data={{ status: approval.status }}
        aria-label={approval.title}
        data-testid="agent-import-review"
        icon={<DownloadIcon size={14} />}
        title={approval.title}
        actions={
          pending ? (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => void submit(null)}>
                Don’t import
              </Button>
              {/* The affirmative answer: neutral, like Allow. */}
              <Button
                variant="strong"
                disabled={busy || (count === 0 && !notes)}
                onClick={(event) =>
                  // Not the click that only brought the window forward.
                  !isFocusClick(event) &&
                  void submit({
                    agents: proposals
                      .filter((p) => kept[p.key])
                      .map((p) => {
                        const replace = !!p.clash && choice[p.key] === 'replace';
                        return replace
                          ? {
                              key: p.key,
                              replace,
                              keepLogins: !!keepLogins[p.key],
                              seen: p.clash,
                            }
                          : { key: p.key, replace };
                      }),
                    chiefNotes: notes,
                  })
                }
              >
                {count === 0 ? 'Import notes only' : `Import ${plural(count, 'agent')}`}
              </Button>
            </>
          ) : undefined
        }
        outcome={
          pending ? undefined : (
            <span className="agent-import-review__outcome" data-status={approval.status}>
              {approval.status === 'allowed' && <CheckIcon size={12} />}
              {approval.status === 'allowed' && outcome ? (
                <ImportedNames line={outcome} />
              ) : (
                outcome
              )}
              {approval.status === 'allowed' && (
                // Every app the imported agents need, one row each, in one place.
                <>
                  <span aria-hidden>·</span>
                  <TextButton tabIndex={0} onClick={() => requestAgentsIntent({ kind: 'logins' })}>
                    Set up logins
                  </TextButton>
                </>
              )}
            </span>
          )
        }
        outcomeTone={approval.status === 'allowed' ? 'done' : undefined}
      >
        {pending && (
          <p className="agent-import-review__lede">
            Read each agent’s instructions before you import. Only what’s ticked is created.
            Routines arrive paused, logins are connected on sign-in cards (never a password), and no
            permissions come across.
          </p>
        )}
        {review?.summary && pending && (
          <p className="agent-import-review__summary-text">“{review.summary}”</p>
        )}
        {pending && proposals.length > MANY_AGENTS && (
          <div className="agent-import-review__tally">
            <span aria-live="polite">
              {count === proposals.length
                ? `All ${proposals.length} ticked`
                : `${count} of ${proposals.length} ticked`}
            </span>
            <TextButton
              disabled={busy}
              onClick={() =>
                setKept(
                  Object.fromEntries(proposals.map((p) => [p.key, count !== proposals.length]))
                )
              }
            >
              {count === proposals.length ? 'Untick all' : 'Tick all'}
            </TextButton>
          </div>
        )}
        {pending && (
          <ul className="agents-import-preview__list">
            {proposals.map((p) => (
              <ProposalRow
                key={p.key}
                proposal={p}
                source={card.source}
                kept={pending ? !!kept[p.key] : false}
                choice={p.clash ? (choice[p.key] ?? 'copy') : 'copy'}
                keepLogins={!!keepLogins[p.key]}
                disabled={!pending || busy}
                onKeep={(v) => setKept((k) => ({ ...k, [p.key]: v }))}
                onChoice={(c) => setChoice((x) => ({ ...x, [p.key]: c }))}
                onKeepLogins={(v) => setKeepLogins((x) => ({ ...x, [p.key]: v }))}
                previewLines={proposals.length > MANY_AGENTS ? PREVIEW_LINES_MANY : PREVIEW_LINES}
              />
            ))}
          </ul>
        )}
        {pending && review?.coverage && (
          <div className="agent-import-review__coverage" data-testid="agent-import-coverage">
            <span className="agent-import-review__notes-title">
              What {card.source} told {chiefName}
            </span>
            <ul className="agent-import-review__coverage-list">
              {review.coverage.areas.map((a) => (
                <li key={a.area} data-gap={a.gap ? true : undefined}>
                  {a.label}:{' '}
                  {a.none
                    ? 'none'
                    : a.gap
                      ? a.facts > 0
                        ? `${plural(a.facts, 'fact')} · ${a.gap}`
                        : a.gap
                      : `${plural(a.facts, 'fact')}`}
                </li>
              ))}
              {!!review.coverage.openMentions?.length && (
                <li data-gap>
                  Mentioned but not followed up: {review.coverage.openMentions.join(', ')}
                </li>
              )}
            </ul>
            {review.coverage.capped && (
              <p className="agent-import-review__muted">
                Stopped at the message limit before everything was covered.
              </p>
            )}
          </div>
        )}
        {pending && review?.chiefNotes && (
          <div className="agent-import-review__notes">
            <Checkbox
              checked={pending && notes}
              disabled={!pending || busy}
              onChange={setNotes}
              label={`Add to ${chiefName}’s notes`}
            />
            <div>
              <span className="agent-import-review__notes-title">
                Add to {chiefName}’s notes{' '}
                <span className="agent-import-review__muted">
                  {review.coverage
                    ? '· by area, as above. Saved only when you import.'
                    : `· what ${card.source}’s managing agent knew. Off unless you tick it.`}
                </span>
              </span>
              <p
                className="agent-import-review__text agent-import-review__text--short"
                tabIndex={0}
              >
                {review.chiefNotes}
              </p>
            </div>
          </div>
        )}
      </AgentCard>
    </div>
  );
});
