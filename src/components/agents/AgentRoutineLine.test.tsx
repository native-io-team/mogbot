import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AgentMessage } from '../../lib/agents';
import type { QuietRunGroup } from '../../lib/routineLines';
import { CheckInLine, foldQuietRuns, quietFoldId } from './AgentRoutineLine';

const NOTE =
  'Services health check (read-only, message no one). Run: "$HOME/Library/Application Support/App/check.sh". OK means one line.';

const run = (over: Partial<AgentMessage> = {}): AgentMessage => ({
  id: 'r1',
  agentId: 'ops',
  ts: 1,
  kind: 'check_in',
  text: NOTE,
  checkIn: { dueAt: 0, late: false, repeats: true },
  ...over,
});

describe('CheckInLine', () => {
  it('names the routine and keeps its instruction behind Show', () => {
    const { container } = render(<CheckInLine message={run()} />);
    expect(container.textContent).toContain('Routine · Services health check');
    expect(container.textContent).not.toContain('$HOME');
    expect(container.textContent).not.toContain('check.sh');
    const show = screen.getByRole('button', { name: 'Show' });
    expect(show.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(show);
    // The whole instruction, as it was written.
    expect(container.querySelector('.agent-checkin__note')?.textContent).toBe(NOTE);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(container.querySelector('.agent-checkin__note')).toBeNull();
  });

  it('offers nothing to show when the name is the whole instruction', () => {
    const { container } = render(<CheckInLine message={run({ text: 'Tidy the vendor list.' })} />);
    expect(container.textContent).toBe('Routine · Tidy the vendor list');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says Scheduled for a one-time check-in, and what else its mark says', () => {
    const { container } = render(
      <CheckInLine
        message={run({
          text: 'Chase the invoice',
          checkIn: { dueAt: 0, late: false, repeats: false, manual: true },
        })}
      />
    );
    expect(container.textContent).toBe('Scheduled · Chase the invoice · run now');
  });
});

describe('foldQuietRuns', () => {
  const group: QuietRunGroup = {
    key: 'r1',
    from: 3,
    to: 6,
    count: 2,
    note: NOTE,
    reply: 'All healthy.',
  };
  // Items 2..7 are mounted: a line before the group, its four rows, a line after.
  const rows = ['before', 'run 1', 'reply 1', 'run 2', 'reply 2', 'after'].map((text) => (
    <p key={text}>{text}</p>
  ));
  const texts = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('p')).map((p) => p.textContent);

  it('draws one line in the group’s place, with the answer once', () => {
    const toggle = vi.fn();
    const { container } = render(<>{foldQuietRuns(rows, [group], 2, new Set(), toggle)}</>);
    expect(texts(container)).toEqual(['before', 'after']);
    const line = container.querySelector('.agent-quiet-runs');
    expect(line?.textContent).toContain(
      'Routine · Services health check · ran 2 times, same answer'
    );
    expect(line?.textContent).toContain('All healthy.');
    expect(line?.textContent).not.toContain('$HOME');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(toggle).toHaveBeenCalledWith(quietFoldId(group));
  });

  it('shows every run again when open', () => {
    const { container } = render(
      <>{foldQuietRuns(rows, [group], 2, new Set([quietFoldId(group)]), vi.fn())}</>
    );
    expect(texts(container)).toEqual(['before', 'run 1', 'reply 1', 'run 2', 'reply 2', 'after']);
    expect(screen.getByRole('button', { name: 'Hide' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('folds what is mounted of a group that starts before the mounted rows', () => {
    const { container } = render(<>{foldQuietRuns(rows, [group], 5, new Set(), vi.fn())}</>);
    // Items 5 and 6 are rows 0 and 1 here.
    expect(texts(container)).toEqual(['reply 1', 'run 2', 'reply 2', 'after']);
    expect(container.querySelector('.agent-quiet-runs')?.textContent).toContain('ran 2 times');
  });

  it('leaves the rows alone with no groups, or when its first row is already folded', () => {
    expect(foldQuietRuns(rows, [], 2, new Set(), vi.fn())).toBe(rows);
    const gone = [...rows] as ((typeof rows)[number] | null)[];
    gone[1] = null;
    expect(foldQuietRuns(gone, [group], 2, new Set(), vi.fn())).toBe(gone);
  });
});
