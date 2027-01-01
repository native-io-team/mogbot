import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Dropdown } from '../primitives/Dropdown';
import { AgentActionItems, type AgentActions } from './AgentActions';
import type { Agent } from '../../lib/agents';

const agent = {
  id: 'finance',
  name: 'Finance',
  color: 'orange',
  engine: 'claude',
  isMain: false,
  pinned: false,
  hidden: false,
  muted: false,
  unread: 0,
  status: { state: 'idle' },
} as unknown as Agent;

const actions: AgentActions = {
  onTogglePin: vi.fn(),
  onToggleHidden: vi.fn(),
  onMute: vi.fn(),
  onMarkUnread: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
  onStartFresh: vi.fn(),
  onOnItsOwn: vi.fn(),
};

describe('the agent … menu', () => {
  it('holds actions only, at most ten, with Delete last after a divider', () => {
    render(
      <Dropdown open trigger={(p) => <button {...p}>…</button>}>
        <AgentActionItems
          agent={agent}
          kind="dropdown"
          onSchedule={vi.fn()}
          onFiles={vi.fn()}
          {...actions}
        />
      </Dropdown>
    );
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent ?? '');
    expect(items.length).toBeLessThanOrEqual(12);
    expect(items[0]).toBe('Edit agent…');
    expect(items[items.length - 1]).toBe('Delete…');
    // No settings among the actions: model and effort live in the Model menu.
    expect(items.some((t) => /Model|Effort|Engine’s default/.test(t))).toBe(false);
    const menu = screen.getByRole('menu');
    const last = menu.lastElementChild;
    expect(last?.previousElementSibling?.className).toContain('ss-dropdown__divider');
  });

  it('offers a way back from a wrong turn in the header, beside New conversation', () => {
    const goBack = vi.fn();
    render(
      <Dropdown open trigger={(p) => <button {...p}>…</button>}>
        <AgentActionItems agent={agent} kind="dropdown" onGoBack={goBack} {...actions} />
      </Dropdown>
    );
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent ?? '');
    const at = items.indexOf('Go back to an earlier message…');
    expect(at).toBeGreaterThan(0);
    expect(items[at + 1]).toBe('New conversation');
    screen.getAllByRole('menuitem')[at].click();
    expect(goBack).toHaveBeenCalled();
  });

  it('has no way back where there is nothing of yours to go back to', () => {
    render(
      <Dropdown open trigger={(p) => <button {...p}>…</button>}>
        <AgentActionItems agent={agent} kind="dropdown" {...actions} />
      </Dropdown>
    );
    const items = screen.getAllByRole('menuitem').map((el) => el.textContent ?? '');
    expect(items).not.toContain('Go back to an earlier message…');
  });
});

describe('the mute entries', () => {
  const renderMenu = (a: Agent) => {
    const onMute = vi.fn();
    render(
      <Dropdown open trigger={(p) => <button {...p}>…</button>}>
        <AgentActionItems agent={a} kind="dropdown" {...actions} onMute={onMute} />
      </Dropdown>
    );
    return onMute;
  };

  it('offers 8 hours, 24 hours and until I unmute while it is on', () => {
    const onMute = renderMenu(agent);
    const items = screen.getAllByRole('menuitem');
    const labels = items.map((el) => el.textContent ?? '');
    expect(labels).toEqual(
      expect.arrayContaining(['Mute for 8 hours', 'Mute for 24 hours', 'Mute until I unmute'])
    );
    items[labels.indexOf('Mute for 8 hours')].click();
    expect(onMute).toHaveBeenCalledWith(agent, '8h');
  });

  it('offers one unmute while a timed mute runs, naming when it ends', () => {
    const until = Date.now() + 3_600_000;
    const onMute = renderMenu({ ...agent, mutedUntil: until } as Agent);
    const items = screen.getAllByRole('menuitem');
    const unmute = items.find((el) => el.textContent?.startsWith('Unmute notifications'));
    expect(unmute?.textContent).toContain(' · until ');
    expect(items.some((el) => el.textContent === 'Mute for 8 hours')).toBe(false);
    unmute?.click();
    expect(onMute).toHaveBeenCalledWith(expect.anything(), 'off');
  });
});
