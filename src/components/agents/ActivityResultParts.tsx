/**
 * The parts a result's glance is drawn from (`ActivityResult.tsx`,
 * `lib/resultGlance.ts`): a picture in a reserved box, the one strip, the
 * trust line, a row's tiny picture, and the fold that opens and closes
 * without a jump.
 *
 * A picture is only ever a file in the agent's own folder, drawn by the
 * chat's `AttachmentImage`: never an address from the result, so nothing
 * here can load a remote image.
 *
 * @module components/agents/ActivityResultParts
 */

import { useState, type ReactNode } from 'react';
import { CodeIcon, DesktopIcon, FileTextIcon, GlobeIcon, HelpIcon } from '@/components/icons';
import { TextButton } from '../primitives/TextButton';
import { Tooltip } from '../primitives/Tooltip';
import { CHECKED_HEADING, type Agent, type LinkKind, type ResultCard } from '../../lib/agents';
import {
  resultThumb,
  trustParts,
  type GlanceChip,
  type GlanceShot,
  type GlanceStrip,
} from '../../lib/resultGlance';
import { AttachmentImage, FileGlyph } from './AgentAttachments';

/** A hover that explains a count shouldn't keep anyone waiting. */
const TIP_DELAY_MS = 250;

/**
 * Shows `children` when `open`, at their own height, and nothing when not:
 * the height is animated (a grid row from 0 to 1 part), so the card grows and
 * shrinks instead of jumping. Closed, what is inside can't be reached or read.
 * `lazy` leaves it undrawn until it first opens.
 */
export function Fold({
  open,
  lazy,
  children,
}: {
  open: boolean;
  lazy?: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return (
    <div
      className="activity-fold"
      data-shown={open || undefined}
      inert={!open}
      aria-hidden={!open || undefined}
    >
      <div className="activity-fold__in">{(!lazy || opened) && children}</div>
    </div>
  );
}

/**
 * One picture in a box of a fixed shape (16:10), so nothing moves when it
 * arrives; it fades in once loaded. A file that can't be shown says so in the
 * same box (`AttachmentImage`).
 */
export function ResultShot({
  agent,
  shot,
  tag,
  more,
  size,
}: {
  agent: Pick<Agent, 'home'>;
  shot: GlanceShot;
  /** "Before" / "After": the agent's caption, under the picture and clear of it. */
  tag?: string;
  /** Pictures not shown: "+2", on the picture. */
  more?: number;
  size?: 'row';
}) {
  const [loaded, setLoaded] = useState(false);
  const picture = (
    <span className="activity-shot" data-loaded={loaded || undefined} data-size={size}>
      <AttachmentImage agent={agent} attachment={shot.file} onLoad={() => setLoaded(true)} />
      {more !== undefined && more > 0 && (
        <span className="activity-shot__more">
          <span aria-hidden>+{more}</span>
          <span className="sr-only">
            {more} more {more === 1 ? 'picture' : 'pictures'}
          </span>
        </span>
      )}
    </span>
  );
  if (!tag) return picture;
  return (
    <span className="activity-shot-cell">
      {picture}
      <span className="activity-shot__tag">{tag}</span>
    </span>
  );
}

/** A row's tiny picture, when its result has one. Nothing when it doesn't. */
export function RowThumb({ agent, card }: { agent: Pick<Agent, 'home'>; card?: ResultCard }) {
  const shot = resultThumb(card);
  return shot ? <ResultShot agent={agent} shot={shot} size="row" /> : null;
}

const LINK_GLYPH: Record<LinkKind, ReactNode> = {
  local: <DesktopIcon size={14} />,
  repo: <CodeIcon size={14} />,
  doc: <FileTextIcon size={14} />,
  web: <GlobeIcon size={14} />,
};

function Chip({ chip }: { chip: GlanceChip }) {
  return (
    <li className="activity-chip" data-kind={chip.kind} title={chip.name}>
      <span className="activity-chip__glyph" aria-hidden>
        {chip.kind === 'file' ? <FileGlyph mime={chip.mime} /> : LINK_GLYPH[chip.link]}
      </span>
      <span className="activity-chip__name">{chip.name}</span>
    </li>
  );
}

/** The glance's one strip: a before and after, one picture, or chips. */
export function ResultStrip({ agent, strip }: { agent: Pick<Agent, 'home'>; strip: GlanceStrip }) {
  if (strip.kind === 'pair') {
    return (
      <span className="activity-strip" data-kind="pair">
        <ResultShot agent={agent} shot={strip.before} tag={strip.before.caption} />
        <ResultShot agent={agent} shot={strip.after} tag={strip.after.caption} more={strip.more} />
      </span>
    );
  }
  if (strip.kind === 'image') {
    return (
      <span className="activity-strip" data-kind="image">
        <ResultShot agent={agent} shot={strip.shot} more={strip.more} />
      </span>
    );
  }
  return (
    <ul className="activity-strip" data-kind="chips" aria-label="What it made">
      {strip.chips.map((chip, i) => (
        <Chip key={`${i}:${chip.name}`} chip={chip} />
      ))}
      {strip.more > 0 && (
        <li className="activity-chip__more">
          <span aria-hidden>+{strip.more}</span>
          <span className="sr-only">{strip.more} more</span>
        </li>
      )}
    </ul>
  );
}

/**
 * A result with a site to look at: the preview beside the chat, or the same
 * page in the user's browser. Both go through the preview pane, which starts
 * the site if it isn't up and opens only the address it is really served at.
 */
export function PreviewLinks({ onOpen, onBrowser }: { onOpen: () => void; onBrowser: () => void }) {
  return (
    <p className="activity-preview">
      <TextButton tabIndex={0} className="activity-preview__link" onClick={onOpen}>
        Open preview
      </TextButton>
      <TextButton tabIndex={0} className="activity-preview__link" onClick={onBrowser}>
        Open in browser
      </TextButton>
    </p>
  );
}

/**
 * "Says it checked 2 · 1 not verified". Each part says what it counts on
 * hover and focus, and opens the details, where the lists are in full. What
 * isn't verified carries an icon, not only a colour.
 */
export function TrustLine({ card, onOpen }: { card: ResultCard; onOpen: () => void }) {
  const parts = trustParts(card);
  if (parts.length === 0) return null;
  return (
    <p className="activity-trust">
      {parts.map((part) => {
        const heading = part.unverified ? 'Not verified' : CHECKED_HEADING;
        const list = part.lines.map((l) => `• ${l}`).join('\n');
        return (
          <Tooltip key={part.label} content={`${heading}\n${list}`} delayMs={TIP_DELAY_MS}>
            <TextButton
              tabIndex={0}
              className="activity-trust__part"
              data-unverified={part.unverified || undefined}
              leftIcon={part.unverified ? <HelpIcon size={12} /> : undefined}
              aria-label={`${heading}: ${part.lines.join('; ')}. Show details`}
              onClick={onOpen}
            >
              {part.label}
            </TextButton>
          </Tooltip>
        );
      })}
    </p>
  );
}
