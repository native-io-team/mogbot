/**
 * The "/" menu: a "/" that starts a message offers the agent's skills and
 * this chat's actions (`lib/slashMenu` says what and why). Built like the
 * @mention picker (`AgentMentions`): focus never leaves the text field, so it
 * is a listbox the field drives (↑ ↓, Return or Tab to pick, Esc to put it
 * away for this "/"), drawn with the app's menu surface.
 *
 * Skills are read when the menu opens (`agents_skills`), so a skill saved a
 * moment ago is there; actions are the palette's own registered commands,
 * read only while the menu is up.
 *
 * @module components/agents/AgentSlashMenu
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { GraduationCapIcon } from '@/components/icons';
import { getSnapshot, subscribe } from '../../commands/registry';
import { matchesContext, type Command } from '../../commands/types';
import { useOptionalPaletteContext } from '../CommandPalette/paletteContext';
import { useOptionalToast } from '../../contexts/ToastContext';
import { agentSkills, type Skill } from '../../lib/agentSkills';
import {
  rankSlash,
  replaceSlash,
  skillPrompt,
  slashAt,
  SLASH_ACTION_IDS,
  SLASH_ACTIONS,
  SLASH_SKILLS,
  type SlashEntry,
} from '../../lib/slashMenu';

const noSubscription = () => () => {};

interface Row extends SlashEntry {
  icon?: ReactNode;
  pick: () => void;
}

export function useSlashMenu(
  agentId: string,
  inputRef: RefObject<HTMLTextAreaElement | null>,
  setDraft: (text: string) => void
) {
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  // Esc puts the menu away until the "/" is gone or the caret leaves it.
  const [dismissed, setDismissed] = useState(false);
  const [skills, setSkills] = useState<Skill[]>([]);
  const open = query !== null;
  const { showToast } = useOptionalToast();
  const palette = useOptionalPaletteContext();

  // Read again each time it opens: a skill saved a moment ago is offered.
  useEffect(() => {
    if (!open) return;
    let gone = false;
    agentSkills(agentId)
      .then((view) => {
        if (!gone) setSkills(view.skills);
      })
      // A Mac that can't read them offers the actions alone.
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [open, agentId]);

  // The registry only while the menu is up: typing never re-renders the
  // composer for a command bucket changing elsewhere.
  const commands = useSyncExternalStore(open ? subscribe : noSubscription, getSnapshot);

  /** Re-read the "/" at the caret; call on every edit and caret move. */
  const sync = useCallback(() => {
    const el = inputRef.current;
    const next =
      el && el.selectionStart === el.selectionEnd ? slashAt(el.value, el.selectionStart) : null;
    setQuery(next ? next.query : null);
    if (!next) setDismissed(false);
    setActive(0);
  }, [inputRef]);

  const replace = useCallback(
    (insert: string) => {
      const el = inputRef.current;
      if (!el) return;
      const next = replaceSlash(el.value, el.selectionStart, insert);
      setDraft(next.text);
      setQuery(null);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      });
    },
    [inputRef, setDraft]
  );

  const runCommand = useCallback(
    (command: Command) => {
      replace('');
      try {
        const result = command.run();
        if (result instanceof Promise) {
          result.catch((e: unknown) => showToast(String(e), 'error'));
        }
      } catch (e) {
        showToast(String(e), 'error');
      }
    },
    [replace, showToast]
  );

  let rows: Row[] = [];
  if (open) {
    const ctx = {
      kind: palette?.kind ?? 'other',
      currentProjectName: palette?.currentProjectName ?? null,
    };
    const byId = new Map(commands.map((c) => [c.id, c]));
    const actions = SLASH_ACTION_IDS.flatMap((id) => {
      const command = byId.get(id);
      return command && matchesContext(command.when, ctx) ? [command] : [];
    });
    const all: Row[] = [
      ...skills.map((skill) => ({
        key: `skill:${skill.slug}`,
        kind: 'skill' as const,
        title: skill.name,
        detail: skill.when,
        icon: <GraduationCapIcon size={14} />,
        pick: () => replace(skillPrompt(skill.name)),
      })),
      ...actions.map((command) => ({
        key: command.id,
        kind: 'action' as const,
        title: command.title,
        keywords: command.keywords,
        icon: command.icon,
        pick: () => runCommand(command),
      })),
    ];
    rows = rankSlash(all, query);
  }
  const showing = open && !dismissed && rows.length > 0;
  const current = rows[Math.min(active, rows.length - 1)];

  /** The field's keys while the menu is up; true when the menu took the key. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!showing || e.nativeEvent.isComposing) return false;
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step !== 0) {
      setActive((i) => (Math.min(i, rows.length - 1) + step + rows.length) % rows.length);
    } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      current?.pick();
    } else if (e.key === 'Escape') {
      setDismissed(true);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  };

  return {
    sync,
    onKeyDown,
    showing,
    menu: showing ? (
      <SlashMenu rows={rows} active={current?.key ?? null} onHover={setActive} />
    ) : null,
  };
}

function SlashMenu({
  rows,
  active,
  onHover,
}: {
  rows: Row[];
  active: string | null;
  onHover: (index: number) => void;
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  const groups = (['skill', 'action'] as const)
    .map((kind) => ({
      kind,
      label: kind === 'skill' ? SLASH_SKILLS : SLASH_ACTIONS,
      rows: rows.filter((r) => r.kind === kind),
    }))
    .filter((g) => g.rows.length > 0);
  return (
    <div
      className="ss-dropdown__menu agent-mention-menu agent-slash-menu"
      role="listbox"
      aria-label="Skills and actions"
    >
      {groups.map((group) => (
        <div key={group.kind} role="group" aria-label={group.label}>
          <p className="agent-slash-menu__heading" aria-hidden>
            {group.label}
          </p>
          {group.rows.map((row) => {
            const index = rows.indexOf(row);
            const selected = row.key === active;
            return (
              <button
                key={row.key}
                ref={selected ? activeRef : undefined}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={selected}
                className="ss-dropdown__item agent-mention-menu__item"
                // Keep focus (and the caret) in the field.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => onHover(index)}
                onClick={row.pick}
                // A skill's "when" is cut off to fit; the whole of it on hover.
                title={row.detail ? `${row.title}: ${row.detail}` : undefined}
              >
                {row.icon && (
                  <span className="agent-slash-menu__icon" aria-hidden>
                    {row.icon}
                  </span>
                )}
                <span className="agent-mention-menu__name agent-slash-menu__title">
                  {row.title}
                </span>
                {row.detail && <span className="agent-mention-menu__role">{row.detail}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
