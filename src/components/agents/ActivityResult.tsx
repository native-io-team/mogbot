/**
 * A finished result, open as the card under "Needs you" in the panel beside
 * a chat (`ActivityNeeds.tsx`). Two states of one card:
 *
 *   Sremski GTA · Mobile controls                 the glance
 *   The joystick and buttons now fit a phone…
 *   ┌───────────────────────────────── +2 ┐
 *   │            first picture            │
 *   └─────────────────────────────────────┘
 *   Says it checked 2 · (?) 1 not verified
 *   1 of 1                  Open O   Looks good A
 *
 *   ← Back                          Open in chat   the details
 *   Sremski GTA · Mobile controls
 *   the whole summary, every picture, file and link with its open action,
 *   "It says it checked" and "Not verified" in full
 *   1 of 1         Ask for changes   Looks good A
 *
 * The glance is `lib/resultGlance.ts`: only what the result carries, and no
 * strip when it has nothing to show. The details are the chat card's own
 * body (`ResultBody`), so pictures, files and links open exactly as they do
 * there. Open (the button, the card itself, O) shows the details in place;
 * Back, O again or Esc returns. Looks good is `agents_result_reviewed`; Ask
 * for changes is the chat card's own field, sent with the chat's own command
 * (`agents_send`, revising this result) to the agent that made it.
 *
 * @module components/agents/ActivityResult
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftIcon, CommentIcon, ExternalLinkIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { TextButton } from '../primitives/TextButton';
import { sendAgentMessage, type Agent, type AgentMessage, type ResultCard } from '../../lib/agents';
import { upsertMessage } from '../../lib/agentsStore';
import { readResultCard } from '../../lib/cardShapes';
import { glanceSummary, resultGlance } from '../../lib/resultGlance';
import { AskComposer, PreviewPanel, ResultBody } from './AgentResult';
import { Fold, PreviewLinks, ResultStrip, TrustLine } from './ActivityResultParts';
import { useAgentPreview } from './AgentPreviewContext';

interface ActivityResultProps {
  agent: Agent;
  message: AgentMessage;
  card: ResultCard;
  /** "1 of 5": its place among what waits; empty when it is the only one. */
  place: string;
  /** Opens its conversation at the result's own card. */
  onOpenChat?: () => void;
  onLooksGood: () => void;
  /** Changes were asked for: it is being redone, and stops waiting. */
  onAsked: () => void;
  onError: (error: unknown) => void;
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && Boolean(el.closest('input, textarea, select, [contenteditable]'));

export function ActivityResult({
  agent,
  message,
  card: given,
  place,
  onOpenChat,
  onLooksGood,
  onAsked,
  onError,
}: ActivityResultProps) {
  // Read field by field, as the chat's card is: an odd part is left out.
  const card = useMemo(() => readResultCard(given), [given]);
  const strip = useMemo(() => resultGlance(card), [card]);
  const summary = glanceSummary(card.summary);
  const [details, setDetails] = useState(false);
  const [asking, setAsking] = useState(false);
  // A site to look at, where the preview pane is (Agents mode): both ways in.
  const pane = useAgentPreview();
  const site =
    card.project && pane
      ? {
          project: card.project,
          onOpen: () => pane.open(message.agentId, message.id),
          onBrowser: () => pane.open(message.agentId, message.id, { inBrowser: true }),
        }
      : null;
  const root = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const expand = useCallback(() => setDetails(true), []);
  const collapse = useCallback(() => {
    setDetails(false);
    setAsking(false);
  }, []);

  // Focus follows the card: into the details when they open, back to Open
  // when they close. Not on arrival: a card that just became the open one
  // never takes focus from where the user is.
  const was = useRef(details);
  useEffect(() => {
    if (was.current === details) return;
    was.current = details;
    (details ? backRef : openRef).current?.focus({ preventScroll: true });
  }, [details]);

  // Esc closes the details before it closes the panel. Heard on the panel
  // itself, ahead of the panel's own key handling, so it works wherever in
  // the panel focus is; a field being typed in keeps its own Esc.
  useEffect(() => {
    const panel = root.current?.closest<HTMLElement>('.agent-activity');
    if (!details || !panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || typing(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      collapse();
    };
    panel.addEventListener('keydown', onKey, true);
    return () => panel.removeEventListener('keydown', onKey, true);
  }, [details, collapse]);

  const send = async (text: string) => {
    try {
      const sent = await sendAgentMessage(
        agent.id,
        text,
        [],
        [],
        card.id,
        message.conversation,
        Date.now()
      );
      if (sent) upsertMessage(sent);
      onAsked();
    } catch (error) {
      onError(error);
    }
  };

  return (
    <div className="activity-result" ref={root} data-details={details || undefined}>
      <Fold open={details}>
        <div className="activity-result__bar">
          <TextButton
            ref={backRef}
            tabIndex={0}
            leftIcon={<ArrowLeftIcon size={12} />}
            // O closes what O opened (the panel sends the key to `data-open`).
            data-open={details || undefined}
            data-collapse
            aria-expanded
            onClick={collapse}
          >
            Back
          </TextButton>
          {onOpenChat && (
            <TextButton
              tabIndex={0}
              rightIcon={<ExternalLinkIcon size={12} />}
              onClick={onOpenChat}
            >
              Open in chat
            </TextButton>
          )}
        </div>
      </Fold>
      {/* The glance opens from anywhere on it, for a pointer; the keyboard's
          way in is Open (and O), so nothing here needs a role of its own. */}
      <div
        className="activity-result__glance"
        data-opens={!details || undefined}
        onClick={details ? undefined : expand}
      >
        <p className="activity-card__ask">{card.title}</p>
        <Fold open={!details}>
          {summary && <p className="activity-card__line activity-result__summary">{summary}</p>}
          {strip && <ResultStrip agent={agent} strip={strip} />}
        </Fold>
      </div>
      <Fold open={!details}>
        {site && <PreviewLinks onOpen={site.onOpen} onBrowser={site.onBrowser} />}
        <TrustLine card={card} onOpen={expand} />
      </Fold>
      <Fold open={details} lazy>
        <div
          className="activity-result__details"
          aria-label={`${card.title}: details`}
          role="group"
        >
          <ResultBody agent={agent} card={card} preview={site && <PreviewPanel {...site} />} />
        </div>
        {asking && (
          <AskComposer
            card={card}
            onSend={(text) => void send(text)}
            onClose={() => setAsking(false)}
          />
        )}
      </Fold>
      <div className="activity-card__foot">
        <span className="activity-card__at">{place}</span>
        <span className="activity-card__actions">
          {details ? (
            !asking && (
              <Button
                tabIndex={0}
                variant="secondary"
                leftIcon={<CommentIcon size={12} />}
                onClick={() => setAsking(true)}
              >
                Ask for changes
              </Button>
            )
          ) : (
            <Button
              ref={openRef}
              tabIndex={0}
              variant="secondary"
              data-open
              aria-expanded={false}
              onClick={expand}
            >
              View details
              <kbd className="agent-approval__key" aria-hidden>
                O
              </kbd>
            </Button>
          )}
          <Button tabIndex={0} variant="strong" data-looks-good onClick={onLooksGood}>
            Looks good
            <kbd className="agent-approval__key" aria-hidden>
              A
            </kbd>
          </Button>
        </span>
      </div>
    </div>
  );
}
