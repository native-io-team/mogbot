import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ToastContext')>()),
  useOptionalToast: () => ({ showToast: toast }),
}));
// Dictation as the Mac would run it, driven by the test (#77).
const dict = vi.hoisted(() => ({
  emit: (_event: unknown) => {},
  start: vi.fn(() => Promise.resolve({ status: 'listening', session: 7 })),
}));
vi.mock('../../lib/dictation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/dictation')>()),
  startDictation: () => dict.start(),
  stopDictation: () => Promise.resolve(),
  cancelDictation: () => Promise.resolve(),
  retryDictation: () => Promise.resolve(),
  learnFromDictation: () => Promise.resolve([]),
  onDictationEvent: (handler: (event: unknown) => void) => {
    dict.emit = handler;
    return Promise.resolve(() => {});
  },
}));

import { RoomChat, roomAnswerAfter } from './RoomChat';
import { AgentProjectsProvider } from './AgentProject';
import { composerDraft, setComposerDraft } from '../../lib/composerDraft';
import { takeHandedRevision } from '../../lib/agentRooms';
import { __resetAgentsStore, loadRoomMessages, refreshRooms } from '../../lib/agentsStore';
import { RoomWorkingPlace } from './AgentRoomParts';
import { WorkingIndicator } from './AgentChatItems';
import type { Agent, AgentMessage } from '../../lib/agents';
import type { Room } from '../../lib/agentRooms';

const agent = (id: string, name: string, color: string): Agent =>
  ({
    id,
    name,
    color,
    role: '',
    home: `/h/${id}`,
    engine: 'claude',
    status: { state: 'idle', activity: null, since: null },
  }) as Agent;

const fin = agent('fin', 'Finance', 'orange');
const ops = agent('ops', 'Ops', 'teal');
const byId = new Map([fin, ops].map((a) => [a.id, a]));

const room = (over: Partial<Room> = {}): Room => ({
  id: 'r1',
  name: 'Month end',
  members: ['fin', 'ops'],
  muted: false,
  createdAt: 0,
  lastActivityAt: 0,
  unread: 0,
  turnsUsed: 0,
  turnCap: 8,
  waiting: [],
  ...over,
});

const THREAD: AgentMessage[] = [
  {
    id: 'u1',
    agentId: '',
    room: 'r1',
    ts: 1,
    kind: 'user',
    text: 'Is Northwind paid?',
    mentions: [{ id: 'fin', name: 'Finance' }],
  },
  { id: 'a1', agentId: 'fin', room: 'r1', ts: 2, kind: 'agent', text: 'Not yet. @Ops can chase.' },
  { id: 'a2', agentId: 'ops', room: 'r1', ts: 3, kind: 'agent', text: 'Chasing today.' },
];

// jsdom has no ResizeObserver; the chat only uses it to keep to the bottom.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const sends: Record<string, unknown>[] = [];
let thread: AgentMessage[] = THREAD;
let rooms: Room[] = [];

beforeEach(() => {
  sends.length = 0;
  mockIPC(
    (cmd, args) => {
      if (cmd === 'agents_room_messages') return thread;
      if (cmd === 'agents_room_send') {
        const a = args as Record<string, unknown>;
        sends.push(a);
        return {
          message: { id: 'u2', agentId: '', room: 'r1', ts: 9, kind: 'user', text: a.text },
          asked: [],
        };
      }
      if (cmd === 'agents_rooms') return rooms;
      if (cmd === 'agents_overview') return { agents: [fin, ops], engineReady: true, engines: [] };
      return null;
    },
    { shouldMockEvents: true }
  );
});

afterEach(() => {
  thread = THREAD;
  rooms = [];
  cleanup();
  __resetAgentsStore();
  clearMocks();
});

const actions = { onEditRoom: vi.fn(), onToggleRoomMuted: vi.fn(), onDeleteRoom: vi.fn() };

async function open(r: Room, agents = byId, onOpenAgent = vi.fn()) {
  await act(() => loadRoomMessages(r.id));
  render(
    <AgentProjectsProvider onOpenProject={vi.fn()}>
      <RoomChat room={r} agentsById={agents} onOpenAgent={onOpenAgent} {...actions} />
    </AgentProjectsProvider>
  );
  return onOpenAgent;
}

const PROJECT = '/u/ShipStudio/acme-site';
const COPY = { id: 'copy-1', path: '/u/ShipStudio/.worktrees/acme-site/x', branch: 'acme-site/x' };
const CHANGES: AgentMessage = {
  id: 'c1',
  agentId: 'fin',
  room: 'r1',
  ts: 4,
  kind: 'changes',
  text: 'Changed 1 file in a copy of acme-site',
  changes: {
    project: PROJECT,
    from: 'base',
    to: 'now',
    files: [{ path: 'index.html', status: 'modified', added: 1, removed: 1 }],
    fileCount: 1,
    added: 1,
    removed: 1,
    copy: COPY,
  },
};
const RESULT: AgentMessage = {
  id: 'res-msg',
  agentId: 'fin',
  room: 'r1',
  ts: 5,
  kind: 'agent',
  text: 'Every invoice on one page.',
  result: {
    id: 'res-1',
    version: 1,
    title: 'October summary',
    summary: 'Every invoice on one page.',
    items: [],
    checked: [],
    notVerified: [],
  },
};

describe('RoomChat', () => {
  it('shows each agent under its own name and who your message was for', async () => {
    await open(room());
    // Finance's @Ops is tinted in Ops's key colourway, as your own mentions are.
    const tinted = document.querySelector('.agent-room__prose .agent-mention');
    expect(tinted?.textContent).toBe('@Ops');
    expect(tinted?.getAttribute('data-colorway')).toBe('teal');
    expect(tinted?.parentElement?.textContent).toBe('Not yet. @Ops can chase.');
    const names = [...document.querySelectorAll('.agent-room__speaker-name')].map(
      (n) => n.textContent
    );
    expect(names).toEqual(['Finance', 'Ops']);
    expect(
      document.querySelector('.agent-room__speaker-name[data-colorway="orange"]')
    ).toBeTruthy();
    expect(screen.getByText('To Finance')).toBeTruthy();
  });

  it('a member’s choice is answered here, to that member, and then shows the pick', async () => {
    const ask: AgentMessage = {
      id: 'q1',
      agentId: 'ops',
      room: 'r1',
      ts: 4,
      kind: 'agent',
      text: 'Which first?',
      blocks: {
        v: 1,
        items: [
          {
            kind: 'choices',
            summary: '',
            question: 'Which first?',
            options: [
              { label: 'Northwind', reply: 'Northwind first.' },
              { label: 'Globex', reply: 'Globex first.' },
            ],
          },
        ],
      },
    } as AgentMessage;
    thread = [...THREAD, ask];
    await open(room({ lead: 'fin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Globex' }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toMatchObject({ roomId: 'r1', text: 'Globex first.', mentions: ['ops'] });
    expect(screen.queryByRole('button', { name: 'Northwind' })).toBeNull();
  });

  it('a right-click on your message offers Copy, the way in when the ⋯ is hidden', async () => {
    // Under 480px the ⋯ is hidden and right-click stands in; a room has no
    // going back, so before this it had no menu at all there.
    await open(room());
    fireEvent.contextMenu(screen.getByText('Is Northwind paid?'));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent?.trim());
    expect(items).toContain('Copy');
    expect(items).not.toContain('Rewind to here');
  });

  it('asks who should answer when nobody is named and there is no lead', async () => {
    await open(room());
    const input = screen.getByLabelText('Message Month end');
    fireEvent.change(input, { target: { value: 'Anything overdue?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(sends).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'Who should answer?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Ops/ }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toMatchObject({ roomId: 'r1', text: 'Anything overdue?', mentions: ['ops'] });
  });

  it('sends to the lead without asking, and @everyone to everyone', async () => {
    await open(room({ lead: 'fin' }));
    const input = screen.getByLabelText('Message Month end');
    fireEvent.change(input, { target: { value: 'Status?' } });
    expect(screen.getByText('To Finance · @ someone else, or @everyone')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(sends).toHaveLength(1));
    // The lead is the backend's default: nothing named.
    expect(sends[0].mentions).toBeUndefined();
    fireEvent.change(input, { target: { value: '@everyone wrap up' } });
    expect(screen.getByText('To everyone · 2 replies')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(sends).toHaveLength(2));
    expect(sends[1]).toMatchObject({ everyone: true });
  });

  it('offers only the room’s members and @everyone to mention', async () => {
    await open(room());
    const input = screen.getByLabelText<HTMLTextAreaElement>('Message Month end');
    fireEvent.change(input, { target: { value: '@' } });
    input.setSelectionRange(1, 1);
    fireEvent.select(input);
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options.some((t) => t?.includes('Finance'))).toBe(true);
    expect(options.some((t) => t?.includes('Everyone'))).toBe(true);
    // The whole room, not an agent: a neutral key with the people legend, never "EV" initials.
    expect(
      document.querySelector('.agent-key[data-colorway="putty"][data-icon="people"]')
    ).toBeTruthy();
    expect(options.some((t) => t?.includes('EV'))).toBe(false);
    // The foot line stays quiet while a name is being picked.
    expect(document.querySelector('.agent-room__address')?.textContent).toBe('');
    expect(options).toHaveLength(3);
  });

  it('offers Keep / Discard for a member’s open copy, as its own chat does', async () => {
    thread = [...THREAD, CHANGES];
    const bound = {
      ...fin,
      project: PROJECT,
      copy: { ...COPY, project: PROJECT, base: 'abc', createdAt: 1, deps: true },
    } as Agent;
    await open(room(), new Map([bound, ops].map((a) => [a.id, a])));
    expect(await screen.findByRole('button', { name: 'Keep changes' })).toBeTruthy();
  });

  it('asks for changes to a member’s result in that member’s own chat', async () => {
    thread = [...THREAD, RESULT];
    const onOpenAgent = await open(room());
    fireEvent.click(screen.getByRole('button', { name: /Ask for changes/ }));
    expect(onOpenAgent).toHaveBeenCalledWith('fin');
    expect(takeHandedRevision('fin')).toMatchObject({ id: 'res-1', version: 1 });
    expect(takeHandedRevision('fin')).toBeNull();
  });

  it('says when a room is down to one member, and offers to add someone or delete it', async () => {
    await open(room({ members: ['fin'] }));
    expect(screen.getByText('Only Finance is left in this room')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add members' }));
    expect(actions.onEditRoom).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete room' }));
    expect(actions.onDeleteRoom).toHaveBeenCalled();
  });

  it('a room the Chief made opens on what it is for and who made it', async () => {
    thread = [];
    const chief = agent('chief', 'Chief of Staff', 'blue');
    const agents = new Map([...byId, ['chief', chief]]);
    await open(
      room({
        members: ['chief', 'fin', 'ops'],
        lead: 'chief',
        purpose: 'Close October by Friday',
        createdBy: 'chief',
      }),
      agents
    );
    expect(
      screen.getByText(/^Close October by Friday Chief of Staff made this room\./)
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '@everyone Where does each of you stand?' })
    ).toBeTruthy();
    expect(
      screen.getAllByText(/Chief of Staff answers unless you @ someone/).length
    ).toBeGreaterThan(0);
  });

  it('a room you made says nothing about who made it', async () => {
    thread = [];
    await open(room());
    expect(screen.queryByText(/made this room/)).toBeNull();
    // How it works, including what the agents bring with them.
    expect(screen.getByText('They bring what they already know')).toBeTruthy();
    expect(screen.getByText(/remembers its own chats with you/)).toBeTruthy();
  });
});

describe('an agent’s own chat while it answers in a room', () => {
  it('says where it is replying, with a way there', async () => {
    rooms = [room()];
    await act(() => refreshRooms());
    const onOpenRoom = vi.fn();
    render(
      <WorkingIndicator
        activity="Thinking"
        place={<RoomWorkingPlace roomId="r1" onOpenRoom={onOpenRoom} />}
      />
    );
    expect(screen.getByText(/Replying in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Month end' }));
    expect(onOpenRoom).toHaveBeenCalledWith('room:r1');
  });
});

describe('the room’s draft', () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Month end' });

  it('is held in the per-room draft store, kept across a reopen, and cleared by sending', async () => {
    await open(room());
    fireEvent.change(box(), { target: { value: '@Finance hello' } });
    expect(composerDraft('room:r1')).toBe('@Finance hello');
    cleanup();
    await open(room());
    expect(box().value).toBe('@Finance hello');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(composerDraft('room:r1')).toBe('');
  });

  it('is its own per room', async () => {
    setComposerDraft('room:other', 'elsewhere');
    await open(room());
    expect(box().value).toBe('');
    setComposerDraft('room:other', '');
  });
});

describe('a block’s answer in a room', () => {
  const q: AgentMessage = { id: 'q', agentId: 'ops', room: 'r1', ts: 1, kind: 'agent', text: '?' };
  const to = (id: string, text: string, who: string[]): AgentMessage => ({
    id,
    agentId: '',
    room: 'r1',
    ts: 2,
    kind: 'user',
    text,
    mentions: who.map((w) => ({ id: w, name: w })),
  });

  it('is your next line to the member that asked, not a line to someone else', () => {
    const lines = [q, to('u1', 'Finance, status?', ['fin']), to('u2', 'Globex first.', ['ops'])];
    expect(roomAnswerAfter(lines, 'q', 'ops')).toBe('Globex first.');
    expect(roomAnswerAfter(lines.slice(0, 2), 'q', 'ops')).toBeNull();
  });

  it('counts a line naming nobody when the member is the lead', () => {
    const lines = [q, to('u1', 'Globex.', [])];
    expect(roomAnswerAfter(lines, 'q', 'ops', 'ops')).toBe('Globex.');
    expect(roomAnswerAfter(lines, 'q', 'ops', 'fin')).toBeNull();
  });

  it('a tap on another card of the same member is not this card’s answer', () => {
    const q2 = { ...q, id: 'q2' };
    const tap = { ...to('u1', "I'll make them myself", ['ops']), answers: 'q' };
    expect(roomAnswerAfter([q, q2, tap], 'q', 'ops')).toBe("I'll make them myself");
    expect(roomAnswerAfter([q, q2, tap], 'q2', 'ops')).toBeNull();
  });
});

describe('RoomChat dictation (#77)', () => {
  const say = (event: Record<string, unknown>) => act(() => dict.emit(event));
  const press = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  const sendNow = () =>
    act(() => {
      fireEvent.submit(screen.getByLabelText('Message Month end').closest('form')!);
    });
  const improved = (session: number, text: string) => {
    say({ kind: 'improved', session, text, raw: text, tidied: true });
    say({ kind: 'ended', session, cancelled: false });
  };

  beforeEach(() => {
    dict.start.mockReset();
    dict.start.mockResolvedValue({ status: 'listening', session: 7 });
  });

  it('a message sent while its words are written out frees the mic for the next at once', async () => {
    await open(room({ lead: 'fin' }));
    await press('Dictate');
    say({ kind: 'final', session: 7, text: 'ask finance' });
    sendNow();
    say({ kind: 'improving', session: 7 });
    // On its way, dimmed with Tidying…; the field and the mic are free.
    expect(screen.getByText('Tidying…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dictate' }).hasAttribute('disabled')).toBe(false);
    dict.start.mockResolvedValueOnce({ status: 'listening', session: 8 });
    await press('Dictate');
    expect(dict.start).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Stop dictating' })).toBeTruthy();
    // Its better words arrive while the next is heard: it goes, alone.
    improved(7, 'Ask Finance.');
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toMatchObject({ roomId: 'r1', text: 'Ask Finance.' });
    expect(screen.queryByText('Tidying…')).toBeNull();
    expect(composerDraft('room:r1')).toBe('');
  });

  it('held and naming nobody, with no lead: its words come back to ask who answers', async () => {
    await open(room());
    await press('Dictate');
    say({ kind: 'final', session: 7, text: 'anything overdue' });
    sendNow();
    say({ kind: 'improving', session: 7 });
    improved(7, 'Anything overdue?');
    expect(sends).toHaveLength(0);
    expect(screen.getByRole('group', { name: 'Who should answer?' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByLabelText('Message Month end')).toHaveProperty(
        'value',
        'Anything overdue?'
      )
    );
  });
});
