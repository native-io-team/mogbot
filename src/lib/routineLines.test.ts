import { describe, expect, it } from 'vitest';
import { buildChatItems, type AgentMessage } from './agents';
import {
  labelIsWholeNote,
  quietRunGroups,
  quietRunsLine,
  routineLabel,
  QUIET_REPLY_MAX,
} from './routineLines';

const NOTE =
  'Nate health check (read-only, message no one). Run: "$HOME/Library/Application Support/App/check.sh". OK means one line.';

describe('routineLabel', () => {
  it('is the name, never the command or its path', () => {
    expect(routineLabel(NOTE)).toBe('Nate health check');
    expect(routineLabel('Health check: run ~/bin/check.sh and say what failed')).toBe(
      'Health check'
    );
    expect(routineLabel('Check ~/Library/Logs/app for errors')).toBe('Check');
    expect(routineLabel('Run /usr/local/bin/backup.sh')).toBe('Run');
    expect(routineLabel('Post the digest from reports/daily/latest.md to me')).toBe(
      'Post the digest from'
    );
    expect(routineLabel('Triage it — label it, and tell me if it needs me today.')).toBe(
      'Triage it'
    );
    expect(routineLabel('Open https://status.example.com and read it')).toBe('Open');
  });

  it('keeps a plain sentence, without its full stop', () => {
    expect(routineLabel('Tidy the vendor list and flag anything unpaid.')).toBe(
      'Tidy the vendor list and flag anything unpaid'
    );
    expect(routineLabel('Read/write access is fine here')).toBe('Read/write access is fine here');
    expect(routineLabel('Check Sam’s inbox')).toBe('Check Sam’s inbox');
  });

  it('cuts a long one at a word, and uses only the first line', () => {
    const long = 'Brief me on what came in and went out yesterday, and anything overdue';
    const label = routineLabel(long);
    expect(label.endsWith('…')).toBe(true);
    expect(Array.from(label).length).toBeLessThanOrEqual(49);
    expect(long.startsWith(label.slice(0, -1))).toBe(true);
    expect(label).not.toMatch(/[\s,]…$/);
    expect(routineLabel('First line\nsecond line')).toBe('First line');
  });

  it('is empty when the instruction opens with a command', () => {
    expect(routineLabel('"$HOME/bin/check.sh"')).toBe('');
    expect(routineLabel('/usr/bin/true')).toBe('');
    expect(routineLabel('')).toBe('');
  });

  it('knows when nothing is left behind Show', () => {
    expect(labelIsWholeNote('Tidy the vendor list.')).toBe(true);
    expect(labelIsWholeNote(NOTE)).toBe(false);
    expect(labelIsWholeNote('First line\nsecond line')).toBe(false);
  });
});

let n = 0;
const HOUR = 60 * 60 * 1000;
const T0 = new Date(2026, 11, 18, 9, 0, 0).getTime();
const line = (kind: AgentMessage['kind'], text: string, over: Partial<AgentMessage> = {}) =>
  ({ id: `m${++n}`, agentId: 'ops', ts: T0 + n * 60_000, kind, text, ...over }) as AgentMessage;
const run = (over: Partial<AgentMessage> = {}, note = NOTE) =>
  line('check_in', note, { checkIn: { dueAt: 0, late: false, repeats: true }, ...over });
const ok = (text = 'All healthy. Nothing needs you.', over: Partial<AgentMessage> = {}) =>
  line('agent', text, over);
const groupsOf = (messages: AgentMessage[]) => quietRunGroups(buildChatItems(messages));

describe('quietRunGroups', () => {
  it('folds runs of one routine that each gave the same short answer', () => {
    const before = line('user', 'Check hourly.');
    const messages = [
      before,
      run(),
      ok(),
      run(),
      ok(),
      run(),
      ok('All healthy.  Nothing needs you. '),
    ];
    const items = buildChatItems(messages);
    const [group, ...rest] = quietRunGroups(items);
    expect(rest).toEqual([]);
    expect(group.count).toBe(3);
    expect(group.key).toBe(messages[1].id);
    expect(group.note).toBe(NOTE);
    expect(group.reply).toBe('All healthy. Nothing needs you.');
    // The day divider and your message before it are not part of it.
    expect(items[group.from]).toEqual({ type: 'message', message: messages[1] });
    expect(items[group.to]).toEqual({ type: 'message', message: messages[6] });
    expect(quietRunsLine(group.count)).toBe('ran 3 times, same answer');
  });

  it('takes a time divider between two runs with it', () => {
    const a = [run({ ts: T0 }), ok(undefined, { ts: T0 + 1000 })];
    const b = [run({ ts: T0 + 5 * HOUR }), ok(undefined, { ts: T0 + 5 * HOUR + 1000 })];
    const items = buildChatItems([...a, ...b]);
    expect(items.filter((i) => i.type === 'day')).toHaveLength(2);
    const [group] = quietRunGroups(items);
    expect(group.count).toBe(2);
    expect(group.from).toBe(1);
    expect(group.to).toBe(items.length - 1);
  });

  it('leaves one run alone, and a different answer ends the group', () => {
    expect(groupsOf([run(), ok()])).toEqual([]);
    const groups = groupsOf([run(), ok(), run(), ok(), run(), ok('The API is down.'), run(), ok()]);
    expect(groups.map((g) => g.count)).toEqual([2]);
  });

  it('never folds anything that carries more than a few words', () => {
    const twice = (reply: AgentMessage) => groupsOf([run(), reply, run(), ok()]);
    expect(twice(ok('Which one should I restart?'))).toEqual([]);
    expect(twice(ok('x'.repeat(QUIET_REPLY_MAX + 1)))).toEqual([]);
    expect(twice(ok(undefined, { result: { id: 'r' } as never }))).toEqual([]);
    expect(twice(ok(undefined, { blocks: { v: 1, items: [] } as never }))).toEqual([]);
    expect(twice(ok(undefined, { attachments: [{ name: 'a.png' }] as never }))).toEqual([]);
    expect(twice(ok(undefined, { stopped: true }))).toEqual([]);
    expect(
      twice(ok(undefined, { localLinks: [{ url: 'http://localhost:3000' }] as never }))
    ).toEqual([]);
  });

  it('only folds a routine’s own on-time runs', () => {
    const mark = (over: object) => ({ checkIn: { dueAt: 0, late: false, repeats: true, ...over } });
    const withRun = (first: AgentMessage) => groupsOf([first, ok(), run(), ok()]);
    expect(withRun(run(mark({ repeats: false })))).toEqual([]);
    expect(withRun(run(mark({ manual: true })))).toEqual([]);
    expect(withRun(run(mark({ late: true })))).toEqual([]);
    expect(withRun(run(mark({ found: '2 new mentions' })))).toEqual([]);
    expect(withRun(run({}, 'Another routine'))).toEqual([]);
  });

  it('is broken by anything between two runs', () => {
    expect(groupsOf([run(), ok(), line('user', 'Thanks'), run(), ok()])).toEqual([]);
    expect(groupsOf([run(), ok(), line('note', 'npm test · always allowed'), run(), ok()])).toEqual(
      []
    );
    expect(groupsOf([run(), ok(), ok('And one more thing.'), run(), ok()])).toEqual([]);
    // A run that never answered is not a quiet one.
    expect(groupsOf([run(), run(), ok(), run(), ok()]).map((g) => g.count)).toEqual([2]);
  });
});
