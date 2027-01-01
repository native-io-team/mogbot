/**
 * A result at a glance, for the panel beside a chat
 * (`components/agents/ActivityResult.tsx`): which one strip its card shows,
 * its one line of summary, and its trust line. Pure, so which shape gets
 * which strip is tested here and drawn there.
 *
 * Only what the result carries. A before and after is the pair; any other
 * picture is one thumbnail and a count of the rest; with no picture, its
 * files and links are up to three chips and a count; with none of those, no
 * strip at all. Nothing stands in for a picture the agent didn't share.
 *
 * @module lib/resultGlance
 */

import {
  comparePages,
  isImageMime,
  linkHost,
  linkKind,
  listedItems,
  messageImages,
  type Attachment,
  type LinkKind,
  type ResultCard,
} from './agents';
import { plainLine } from '../../packages/companion-protocol/src/preview';

/** A strip of chips shows this many, then "+N". */
export const GLANCE_CHIPS = 3;

export interface GlanceShot {
  file: Attachment;
  /** The agent's caption, else "Before" / "After", else the file's name. */
  caption: string;
}

export type GlanceChip =
  | { kind: 'file'; name: string; mime: string }
  | { kind: 'link'; name: string; link: LinkKind };

export type GlanceStrip =
  | { kind: 'pair'; before: GlanceShot; after: GlanceShot; more: number }
  | { kind: 'image'; shot: GlanceShot; more: number }
  | { kind: 'chips'; chips: GlanceChip[]; more: number };

/** Every picture the result holds, in the order its card shows them, each once. */
export function resultShots(card: ResultCard): GlanceShot[] {
  return messageImages({ id: '', agentId: '', result: card })
    .filter((g) => isImageMime(g.file.mime))
    .map((g) => ({ file: g.file, caption: g.caption }));
}

/** Its files that aren't pictures and its links, in the card's order. */
export function resultChips(card: ResultCard): GlanceChip[] {
  const chips: GlanceChip[] = [];
  for (const item of listedItems(card.items)) {
    if (item.kind === 'link') {
      chips.push({
        kind: 'link',
        name: item.label?.trim() || linkHost(item.url),
        link: linkKind(item.url),
      });
    } else if (!isImageMime(item.file.mime)) {
      chips.push({ kind: 'file', name: item.file.name, mime: item.file.mime });
    }
  }
  return chips;
}

/** The one strip a result's glance shows; null when it has nothing to show. */
export function resultGlance(card: ResultCard): GlanceStrip | null {
  const shots = resultShots(card);
  const pair = comparePages(card.items).find((p) => p.before && p.after);
  if (pair?.before && pair.after) {
    return {
      kind: 'pair',
      before: { file: pair.before, caption: pair.beforeLabel ?? 'Before' },
      after: { file: pair.after, caption: pair.afterLabel ?? 'After' },
      more: Math.max(0, shots.length - 2),
    };
  }
  if (shots.length > 0) return { kind: 'image', shot: shots[0], more: shots.length - 1 };
  const chips = resultChips(card);
  if (chips.length === 0) return null;
  const shown = chips.slice(0, GLANCE_CHIPS);
  return { kind: 'chips', chips: shown, more: chips.length - shown.length };
}

/** A row's tiny picture: the "after" of a pair, else the result's first picture. */
export function resultThumb(card: ResultCard | undefined): GlanceShot | null {
  if (!card) return null;
  const strip = resultGlance(card);
  if (strip?.kind === 'pair') return strip.after;
  return strip?.kind === 'image' ? strip.shot : null;
}

/** The summary as plain words on one line (the card clamps it to two); its markdown is in the details. */
export function glanceSummary(summary: string | undefined): string {
  return (summary ?? '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*(?:[-*_]\s*){3,}$/.test(l) && !/^\s*\|?[\s:|-]+\|?\s*$/.test(l))
    .map(plainLine)
    .filter(Boolean)
    .join(' ');
}

export interface TrustPart {
  /** "Says it checked 2", "1 not verified". */
  label: string;
  /** The agent's own lines, for the hover and the screen reader. */
  lines: string[];
  /** The agent's own caveats: marked with an icon as well as words. */
  unverified: boolean;
}

/**
 * "Says it checked 2 · 1 not verified": only the parts there are. Attributed,
 * never a bare "Checked": the app ran none of these, the agent says it did.
 */
export function trustParts(card: ResultCard): TrustPart[] {
  const checked = card.checked ?? [];
  const notVerified = card.notVerified ?? [];
  const parts: TrustPart[] = [];
  if (checked.length > 0) {
    parts.push({ label: `Says it checked ${checked.length}`, lines: checked, unverified: false });
  }
  if (notVerified.length > 0) {
    parts.push({
      label: `${notVerified.length} not verified`,
      lines: notVerified,
      unverified: true,
    });
  }
  return parts;
}
