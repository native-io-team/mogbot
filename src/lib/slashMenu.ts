/**
 * The "/" menu in an agent's message box: what it offers and how what you
 * type after the "/" narrows it. Pure; the menu itself is
 * `components/agents/AgentSlashMenu.tsx`.
 *
 * It offers two things, both real already:
 *
 * - **Skills** the agent saved (`agents/skills_learn.rs`, `agents_skills`).
 *   Picking one writes "Use your “<name>” skill: " into the message. Words,
 *   not a "/<slug>" command: a turn is `claude --print`, Codex or OpenCode,
 *   and only Claude Code in the agent's own home reads the skill folder
 *   itself; the others are told each skill's name in the system prompt
 *   (`skills_learn::prompt_section`). The name is what every engine knows.
 * - **Actions** for this chat that ⌘K already has (`SLASH_ACTION_IDS`), run
 *   through the palette's own command, so there is one handler for each.
 *
 * It opens only on a "/" that starts the message, with the caret in what
 * follows it, and stays shut once nothing matches: a message that really
 * starts with "/" (a path, "/shrug") still sends.
 *
 * @module lib/slashMenu
 */

/** Longer than this after the "/" is a sentence, not a pick. */
export const SLASH_MAX = 40;

/**
 * The ⌘K commands offered under Actions, in this order, when registered
 * (each is registered only while it can run: Rename only while a
 * conversation is shown, Go back only once you've sent something).
 */
export const SLASH_ACTION_IDS = [
  'agents.newConversation',
  'agents.goBack.pick',
  'agents.renameConversation',
  'agents.attachFiles',
  'agents.scheduleCheckIn',
  'agents.whenRoutine',
  'agents.memory',
  'agents.skills',
  'agents.edit',
  'agents.files',
  'agents.showUsage',
] as const;

/** The section headings, in the menu's order. */
export const SLASH_SKILLS = 'Skills';
export const SLASH_ACTIONS = 'Actions';

/** What a picked skill writes into the message box. */
export function skillPrompt(name: string): string {
  return `Use your “${name.trim()}” skill: `;
}

/**
 * The "/" being typed at the caret: only one that starts the message, the
 * caret after it, with no line break, second "/" (a path) or leading space
 * between them. `null` when there is none.
 */
export function slashAt(text: string, caret: number): { query: string } | null {
  if (!text.startsWith('/') || caret < 1) return null;
  const query = text.slice(1, caret);
  if (query.length > SLASH_MAX || /[\n/]/.test(query) || /^\s/.test(query)) return null;
  return { query };
}

/**
 * The message once the "/…" is picked: the "/" and the word at the caret
 * become `insert`, and whatever was typed after that word stays.
 */
export function replaceSlash(
  text: string,
  caret: number,
  insert: string
): { text: string; caret: number } {
  const rest = text.slice(caret).replace(/^\S*/, '');
  const after = insert === '' ? rest.replace(/^\s+/, '') : rest.replace(/^ /, '');
  return { text: insert + after, caret: insert.length };
}

export interface SlashEntry {
  /** Unique in the menu: `skill:<slug>` or the command's id. */
  key: string;
  kind: 'skill' | 'action';
  title: string;
  /** Muted beside the title: a skill's "when to use it". */
  detail?: string;
  /** More words that find it ("start fresh" finds New conversation). */
  keywords?: string[];
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * How well `query` finds `entry`: 0 the title starts with it, 1 every word
 * typed starts a word of the title, 2 found in its keywords or detail, or
 * `null` for not at all.
 */
export function slashScore(entry: SlashEntry, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const title = entry.title.toLowerCase();
  if (title.startsWith(q)) return 0;
  const typed = words(q);
  if (typed.length === 0) return null;
  const startsAll = (pool: string[]) => typed.every((t) => pool.some((w) => w.startsWith(t)));
  if (startsAll(words(title))) return 1;
  const more = words([entry.detail ?? '', ...(entry.keywords ?? [])].join(' '));
  if (startsAll([...words(title), ...more])) return 2;
  return null;
}

/**
 * What the menu lists for `query`: skills, then actions; within each, the
 * better match first, ties in the order given.
 */
export function rankSlash<T extends SlashEntry>(entries: T[], query: string): T[] {
  return entries
    .map((entry, i) => ({ entry, i, score: slashScore(entry, query) }))
    .filter((r): r is { entry: T; i: number; score: number } => r.score !== null)
    .sort(
      (a, b) =>
        (a.entry.kind === b.entry.kind ? 0 : a.entry.kind === 'skill' ? -1 : 1) ||
        a.score - b.score ||
        a.i - b.i
    )
    .map((r) => r.entry);
}
