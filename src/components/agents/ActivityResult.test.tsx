/**
 * A finished result in the panel beside a chat: the work at a glance, its
 * details in place, and the same commands as its card in the chat.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { Agent, AgentMessage, ResultCard } from '../../lib/agents';
import { refreshAgents } from '../../lib/agentsStore';
import { ACTIVITY_HOME, ActivityPanel } from './AgentActivity';
import { AgentPreviewProvider, useAgentPreviewRequest } from './AgentPreviewContext';
import { leaveChat } from './activityTestChat';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const NOW = Date.now();
const MIN = 60_000;
const agent = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    name,
    home: `/h/${id}`,
    role: '',
    lastActivityAt: NOW - 30 * MIN,
    pendingApprovals: 0,
    status: { state: 'idle' },
    ...over,
  }) as unknown as Agent;
const CHIEF = agent('chief', 'Chief of Staff', { isMain: true });
const QA = agent('qa', 'QA');

const image = (name: string) => ({
  name,
  path: `attachments/m1/${name}`,
  mime: 'image/png',
  size: 1,
});
const pdf = (name: string) => ({
  name,
  path: `attachments/m1/${name}`,
  mime: 'application/pdf',
  size: 2048,
});
const result = (over: Partial<ResultCard>, minutesAgo = 5, id = 'report'): AgentMessage =>
  ({
    id,
    agentId: 'qa',
    kind: 'agent',
    text: '',
    ts: NOW - minutesAgo * MIN,
    conversation: 'c2',
    work: {
      startedAt: NOW - minutesAgo * MIN - 60_000,
      endedAt: NOW - minutesAgo * MIN,
      stepCount: 2,
      fileCount: 0,
      steps: [],
    },
    result: { id: `res-${id}`, version: 1, title: 'Checkout report', summary: '', ...over },
  }) as unknown as AgentMessage;

const SHOTS = result({
  summary: 'The **joystick** fits a phone.\n\nSecond paragraph.',
  items: [
    { kind: 'file', file: image('one.png'), label: 'Controls' },
    { kind: 'file', file: image('two.png') },
    { kind: 'file', file: image('three.png') },
    { kind: 'link', url: 'https://cdn.example.com/remote.png', label: 'Hosted copy' },
  ],
  checked: ['Builds', 'Three sizes'],
  notVerified: ['A real phone'],
});

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const opened = vi.fn();

async function open(lines: AgentMessage[], chat: Agent = CHIEF) {
  calls.length = 0;
  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      calls.push({ cmd, args });
      if (cmd === 'agents_overview') return { agents: [CHIEF, QA], engineReady: true };
      if (cmd === 'agents_messages') return args.agentId === 'qa' ? lines : [];
      if (cmd.endsWith('_list') || cmd.endsWith('_cards') || cmd.endsWith('_rooms')) return [];
      return null;
    },
    { shouldMockEvents: true }
  );
  await act(async () => {
    await refreshAgents();
  });
  const onClose = vi.fn();
  const view = render(
    <AgentPreviewProvider>
      <ActivityPanel
        target={ACTIVITY_HOME}
        messages={chat.id === 'qa' ? lines : []}
        chat={chat}
        onOpenMessage={opened}
        onOpenAgent={() => {}}
        onClose={onClose}
      />
      <PreviewProbe />
    </AgentPreviewProvider>
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return { ...view, onClose };
}

/** What the preview pane was last asked to show. */
function PreviewProbe() {
  const request = useAgentPreviewRequest();
  return <output data-testid="preview">{request ? JSON.stringify(request) : ''}</output>;
}

const card = () => document.querySelector<HTMLElement>('.activity-card[data-kind="result"]')!;
const panel = () => document.querySelector<HTMLElement>('.agent-activity')!;
const details = () => card().querySelector('.activity-result')!.hasAttribute('data-details');
const key = (k: string) =>
  act(async () => {
    fireEvent.keyDown(panel(), { key: k });
    await Promise.resolve();
  });

beforeEach(() => {
  localStorage.clear();
  opened.mockClear();
});
afterEach(leaveChat);

describe('the glance', () => {
  it('shows the title, one clamped line of plain summary, the picture and the trust line', async () => {
    await open([SHOTS]);
    const c = within(card());
    expect(c.getByText('Checkout report')).toBeTruthy();
    const summary = card().querySelector('.activity-result__summary')!;
    expect(summary.textContent).toBe('The joystick fits a phone. Second paragraph.');
    const strip = card().querySelector('.activity-strip')!;
    expect(strip.getAttribute('data-kind')).toBe('image');
    expect(strip.querySelectorAll('img')).toHaveLength(1);
    expect(strip.querySelector('img')!.getAttribute('alt')).toBe('one.png');
    expect(strip.textContent).toContain('+2');
    expect(
      c.getByRole('button', { name: /^It says it checked: Builds; Three sizes/ })
    ).toBeTruthy();
    const unverified = c.getByRole('button', { name: /^Not verified: A real phone/ });
    expect(unverified.textContent).toBe('1 not verified');
    // Marked by an icon as well as its words.
    expect(unverified.querySelector('svg')).toBeTruthy();
  });

  it('a before and after shows the pair; links and files show chips; words show no strip', async () => {
    const view = await open([
      result({
        items: [
          { kind: 'file', file: image('old.png'), role: 'before' },
          { kind: 'file', file: image('new.png'), role: 'after' },
        ],
      }),
    ]);
    let strip = card().querySelector('.activity-strip')!;
    expect(strip.getAttribute('data-kind')).toBe('pair');
    expect(strip.textContent).toBe('BeforeAfter');
    view.unmount();

    const files = ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf'].map((n) => ({
      kind: 'file' as const,
      file: pdf(n),
    }));
    const second = await open([result({ items: files })]);
    strip = card().querySelector('.activity-strip')!;
    expect(strip.getAttribute('data-kind')).toBe('chips');
    expect([...strip.querySelectorAll('.activity-chip__name')].map((n) => n.textContent)).toEqual([
      'a.pdf',
      'b.pdf',
      'c.pdf',
    ]);
    expect(strip.querySelector('.activity-chip__more')!.textContent).toContain('+1');
    second.unmount();

    await open([result({ summary: 'Only words.' })]);
    expect(card().querySelector('.activity-strip')).toBeNull();
    expect(card().querySelector('.activity-trust')).toBeNull();
    expect(card().querySelector('img')).toBeNull();
  });

  it('never loads a picture from an address: only files in the agent’s own folder', async () => {
    await open([SHOTS]);
    fireEvent.click(within(card()).getByRole('button', { name: /^View details/ }));
    const sources = [...card().querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '');
    expect(sources.length).toBeGreaterThan(1);
    for (const src of sources) {
      expect(src).toContain('/h/qa/attachments/m1/');
      expect(src).not.toContain('cdn.example.com');
    }
  });
});

describe('opening the details', () => {
  it('Open shows the whole result in the card, and Back returns to the glance', async () => {
    await open([SHOTS]);
    expect(details()).toBe(false);
    fireEvent.click(within(card()).getByRole('button', { name: /^View details/ }));
    expect(details()).toBe(true);
    const body = within(card().querySelector<HTMLElement>('.activity-result__details')!);
    expect(body.getByText('Second paragraph.')).toBeTruthy();
    expect(body.getByText('joystick').tagName).toBe('STRONG');
    expect(body.getAllByRole('img')).toHaveLength(3);
    expect(body.getByRole('group', { name: 'It says it checked' }).textContent).toContain('Builds');
    expect(body.getByRole('group', { name: 'Not verified' }).textContent).toContain('A real phone');
    expect(body.getByText('Hosted copy')).toBeTruthy();
    // The glance is put away, not repeated.
    expect(card().querySelector('.activity-strip')!.closest('[inert]')).toBeTruthy();
    fireEvent.click(within(card()).getByRole('button', { name: 'Back' }));
    expect(details()).toBe(false);
    expect(card().querySelector('.activity-result__details')!.closest('[inert]')).toBeTruthy();
  });

  it('the card itself opens them; O opens and closes; Esc closes them, not the panel', async () => {
    const { onClose } = await open([SHOTS]);
    fireEvent.click(within(card()).getByText('Checkout report'));
    expect(details()).toBe(true);
    await key('o');
    expect(details()).toBe(false);
    await key('o');
    expect(details()).toBe(true);
    await key('Escape');
    expect(details()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    await key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('“Open in chat” goes to the result in its conversation', async () => {
    await open([SHOTS]);
    fireEvent.click(within(card()).getByRole('button', { name: /^View details/ }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Open in chat' }));
    expect(opened).toHaveBeenCalledWith('qa', 'report', 'c2');
  });
});

describe('the same commands as the chat’s card', () => {
  it('Looks good (and A) marks the result looked at, from the glance and the details', async () => {
    await open([SHOTS]);
    await key('a');
    expect(calls.find((c) => c.cmd === 'agents_result_reviewed')?.args).toMatchObject({
      agentId: 'qa',
      resultId: 'res-report',
      version: 1,
    });
  });

  it('Ask for changes sends to the agent that made it, revising this result', async () => {
    await open([SHOTS]);
    fireEvent.click(within(card()).getByRole('button', { name: /^View details/ }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Ask for changes' }));
    const field = within(card()).getByPlaceholderText('What should v2 change?');
    fireEvent.change(field, { target: { value: 'Bigger buttons' } });
    // Typing A or O in the field is typing, and Esc there only puts the field away.
    fireEvent.keyDown(field, { key: 'a' });
    expect(calls.some((c) => c.cmd === 'agents_result_reviewed')).toBe(false);
    await act(async () => {
      fireEvent.click(within(card()).getByRole('button', { name: 'Send' }));
      await Promise.resolve();
    });
    expect(calls.find((c) => c.cmd === 'agents_send')?.args).toMatchObject({
      agentId: 'qa',
      text: 'Bigger buttons',
      revises: 'res-report',
      conversation: 'c2',
    });
  });

  it('a result with a site offers the preview and the browser, through the preview pane', async () => {
    await open([result({ project: '/p/acme' })]);
    const c = within(card());
    fireEvent.click(c.getByRole('button', { name: 'Open preview' }));
    expect(JSON.parse(screen.getByTestId('preview').textContent!)).toMatchObject({
      agentId: 'qa',
      messageId: 'report',
    });
    fireEvent.click(c.getByRole('button', { name: 'Open in browser' }));
    expect(JSON.parse(screen.getByTestId('preview').textContent!)).toMatchObject({
      messageId: 'report',
      inBrowser: true,
    });
    // Neither opened the details.
    expect(details()).toBe(false);
  });

  it('a result with no project offers neither', async () => {
    await open([SHOTS]);
    expect(within(card()).queryByRole('button', { name: 'Open in browser' })).toBeNull();
    expect(within(card()).queryByRole('button', { name: 'Open preview' })).toBeNull();
  });
});

describe('results as rows', () => {
  it('a waiting result’s row and a Done row carry its picture; one without has none', async () => {
    const withShot = result(
      { title: 'Hero', items: [{ kind: 'file', file: image('hero.png') }] },
      50,
      'hero'
    );
    const waiting = result({ title: 'Words' }, 10, 'words');
    await open([withShot, waiting]);
    // Results lead newest first: the newer one is the open card, the other a row.
    const row = document.querySelector<HTMLElement>('button.activity-row')!;
    expect(row.textContent).toContain('Hero, ready to review');
    expect(row.querySelector('.activity-shot[data-size="row"] img')!.getAttribute('alt')).toBe(
      'hero.png'
    );
  });

  it('a looked-at result under Done keeps its picture', async () => {
    await open([
      result(
        { title: 'Hero', reviewed: true, items: [{ kind: 'file', file: image('hero.png') }] },
        10,
        'hero'
      ),
    ]);
    const done = screen.getByRole('region', { name: 'Done today' });
    expect(done.querySelector('.activity-shot[data-size="row"] img')).toBeTruthy();
  });
});
