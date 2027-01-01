/**
 * A one-time note from us in the Chief's chat, after an update: what went
 * changed and a way to tell us. The words are
 * data (`lib/announcements`), so the next one is a new entry, not new JSX.
 *
 * `AgentChat` decides where: the Chief's chat only, once the user has typed
 * something there (someone brand new never had the problem and shouldn't
 * open on an apology), never with the import question open or a turn
 * running, and ahead of the phone offer (one question at a time).
 *
 * Either answer puts it away: "Got it" just does. "Send feedback" opens
 * the bug report form when brand.json names an issue repo; else, when it
 * names an error-report endpoint, it stages a starter line in the Chief's
 * message box (never sent) that leads the Chief to `report_problem`, whose
 * card shows the exact text before it goes; with neither, no button.
 * Cancelling the form or the line doesn't bring the card back. ⌘K "What
 * changed with agents" shows it again.
 *
 * Desk only: the phone draws its chat from the Mac's messages, and this
 * card isn't one.
 *
 * @module components/agents/ChiefAnnouncement
 */

import { InfoIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { AgentCard } from './AgentCard';
import { useOpenModal } from '../../contexts/ModalContext';
import { BRAND_LINKS } from '../../lib/brand';
import { composerDraft, setComposerDraft } from '../../lib/composerDraft';
import { requestAgentsIntent } from '../../commands/useAgentsCommands';
import {
  ANNOUNCEMENT,
  answerAnnouncement,
  feedbackRoute,
  useAnnouncementPending,
  type Announcement,
  type AnnouncementAction,
  type FeedbackRoute,
} from '../../lib/announcements';
import type { AgentMessage } from '../../lib/agents';

/**
 * The Chief's first-run buttons record the user's pick as their own message
 * (`agents::guide`: "I'm starting fresh", or the assistant they bring agents
 * from). Those are clicks, not something typed.
 */
/**
 * Put `text` in the Chief's message box after anything already typed there,
 * open its chat and leave the caret at the end. Never sent: the user reads
 * it, finishes the sentence and presses Enter.
 */
export function stageForChief(chiefId: string, text: string): void {
  const before = composerDraft(chiefId).trimEnd();
  setComposerDraft(chiefId, before ? `${before}\n${text}` : text);
  requestAgentsIntent({ kind: 'open', agentId: chiefId });
  // Agents mode focuses the composer a frame after an open; the caret goes
  // to the end of the staged line once it has.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLTextAreaElement>('.agent-composer__input');
      if (!el) return;
      el.focus({ preventScroll: true });
      const end = el.value.length;
      el.setSelectionRange(end, end);
    })
  );
}

const SCRIPTED_PICKS = new Set([
  'I\u2019m starting fresh',
  'Grok',
  'ChatGPT',
  'Claude',
  'Another assistant',
]);

/** Whether the user has typed something to the Chief, not only clicked its first-run picks. */
export function typedByUser(messages: readonly AgentMessage[]): boolean {
  return messages.some((m) => m.kind === 'user' && !SCRIPTED_PICKS.has(m.text.trim()));
}

/**
 * Where it shows: the Chief's chat, its engine ready, once the user has typed
 * there, never mid-turn and never with the import question open or an import
 * running. `AgentChat` holds the phone offer back while it is pending.
 */
export function announcementShows(c: {
  isMain: boolean;
  engineReady: boolean;
  pending: boolean;
  busy: boolean;
  importTalking: boolean;
  importChoice: string | null | undefined;
  messages: readonly AgentMessage[];
}): boolean {
  return (
    c.isMain &&
    c.engineReady &&
    c.pending &&
    !c.busy &&
    !c.importTalking &&
    c.importChoice !== 'undecided' &&
    c.importChoice !== 'bringing' &&
    typedByUser(c.messages)
  );
}

export function ChiefAnnouncement({
  chiefId,
  announcement = ANNOUNCEMENT,
  feedback = feedbackRoute(BRAND_LINKS),
}: {
  /** The Chief, whose message box "Send feedback" stages its line in. */
  chiefId: string;
  announcement?: Announcement;
  /** How feedback reaches us in this build; null hides the button, never a dead one. */
  feedback?: FeedbackRoute;
}) {
  const pending = useAnnouncementPending(announcement.id);
  const openModal = useOpenModal();
  if (!pending) return null;

  const answer = (how: AnnouncementAction) => {
    answerAnnouncement(announcement.id, how);
    if (how !== 'feedback') return;
    if (feedback === 'form') openModal('bugReport');
    else if (feedback === 'chief') stageForChief(chiefId, announcement.feedbackStarter);
  };

  const { buttons } = announcement;
  return (
    <AgentCard
      className="agent-announcement"
      data-testid="chief-announcement"
      icon={<InfoIcon size={14} />}
      title={announcement.title}
      actions={
        <>
          {feedback && (
            <Button
              variant="secondary"
              size="compact"
              onClick={() => answer('feedback')}
              data-announcement-feedback
            >
              {buttons.feedback}
            </Button>
          )}
          <Button
            variant="strong"
            size="compact"
            onClick={() => answer('ok')}
            data-announcement-main
          >
            {buttons.ok}
          </Button>
        </>
      }
    >
      {announcement.lines.slice(0, 3).map((line) => (
        <p key={line} className="agent-announcement__line">
          {line}
        </p>
      ))}
    </AgentCard>
  );
}
