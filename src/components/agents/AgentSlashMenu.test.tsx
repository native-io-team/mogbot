/**
 * The "/" menu in an agent's message box: opens only on a "/" that starts the
 * message, narrows as you type, ↑ ↓ and Return/Tab pick, Esc puts it away;
 * a skill is asked for by name, an action runs the palette's own command.
 * Fictional agents only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

const api = vi.hoisted(() => ({ agentSkills: vi.fn() }));
vi.mock('../../lib/agentSkills', async (orig) => ({
  ...(await orig<typeof import('../../lib/agentSkills')>()),
  ...api,
}));

import { AgentComposer } from './AgentComposer';
import { newDictationMeter } from './useDictation';
import { setComposerDraft } from '../../lib/composerDraft';
import { resetChatRestoreForTests } from '../../lib/chatRestore';
import { _reset, setBucket } from '../../commands/registry';

const dictation = {
  phase: 'idle' as const,
  toggle: () => {},
  cancel: () => {},
  onComposerKeyDown: () => false,
  stopAndSend: (send: () => void) => send(),
  meter: newDictationMeter(),
  retry: null,
};

const SKILL = {
  slug: 'reconcile-stripe-payouts',
  name: 'Reconcile Stripe payouts',
  when: 'When the user asks to reconcile last month’s payouts',
  steps: '1. Export the payouts.',
};

const newConversation = vi.fn();
const files = vi.fn();
const notOffered = vi.fn();

function Composer({ onSend = () => {} }: { onSend?: (now?: boolean) => void }) {
  return (
    <AgentComposer
      agentId="ops"
      agentName="Ops"
      inputRef={createRef()}
      micRef={createRef()}
      dictation={dictation}
      mentionSet={[]}
      staged={[]}
      onRemoveStaged={() => {}}
      onPaste={() => {}}
      quotes={[]}
      onRemoveQuote={() => {}}
      revising={null}
      onClearRevising={() => {}}
      busy={false}
      working={false}
      onStop={() => {}}
      onSend={onSend}
      onPickFiles={() => {}}
    />
  );
}

/** Type `value` with the caret at its end, as a person would. */
async function type(box: HTMLElement, value: string) {
  fireEvent.change(box, { target: { value } });
  (box as HTMLTextAreaElement).setSelectionRange(value.length, value.length);
  fireEvent.select(box);
  // The skills arrive from the Mac.
  await act(async () => {});
}

const options = () => screen.queryAllByRole('option').map((o) => o.textContent);
const selected = () =>
  screen.queryAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')
    ?.textContent;

beforeEach(() => {
  api.agentSkills.mockResolvedValue({ agentId: 'ops', setting: 'ask', skills: [SKILL] });
  setBucket('test:agent', [
    {
      id: 'agents.newConversation',
      title: 'New conversation with Ops',
      category: 'action',
      keywords: ['start fresh', 'reset', 'clear'],
      run: newConversation,
    },
    { id: 'agents.files', title: 'Files shared with Ops', category: 'navigation', run: files },
    // Registered, but not one the menu offers.
    { id: 'agents.pin', title: 'Pin Ops', category: 'action', run: notOffered },
    // Offered only while it can run.
    {
      id: 'agents.showUsage',
      title: 'Show usage',
      category: 'navigation',
      when: () => false,
      run: notOffered,
    },
  ]);
});

afterEach(() => {
  _reset();
  setComposerDraft('ops', '');
  resetChatRestoreForTests();
  vi.clearAllMocks();
});

describe('opening', () => {
  it('opens on a "/" that starts the message: its skills, then this chat’s actions', async () => {
    render(<Composer />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/');
    expect(screen.getByRole('listbox', { name: 'Skills and actions' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Skills' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Actions' })).toBeInTheDocument();
    expect(options()).toEqual([
      `${SKILL.name}${SKILL.when}`,
      'New conversation with Ops',
      'Files shared with Ops',
    ]);
    expect(selected()).toContain(SKILL.name);
    expect(api.agentSkills).toHaveBeenCalledWith('ops');
    // Focus stays in the field.
    expect(box).toHaveFocus();
  });

  it('doesn’t open on a "/" mid-sentence, or for a path', async () => {
    render(<Composer />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, 'Try /new');
    expect(screen.queryByRole('listbox')).toBeNull();
    await type(box, '/Users/me/notes.txt');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(api.agentSkills).not.toHaveBeenCalled();
  });

  it('offers actions alone when the skills can’t be read', async () => {
    api.agentSkills.mockRejectedValue(new Error('no'));
    render(<Composer />);
    await type(screen.getByRole('textbox', { name: 'Message Ops' }), '/');
    expect(screen.queryByRole('group', { name: 'Skills' })).toBeNull();
    expect(options()).toEqual(['New conversation with Ops', 'Files shared with Ops']);
  });
});

describe('filtering', () => {
  it('narrows as you type, by title, any word or keyword', async () => {
    render(<Composer />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/fresh');
    expect(options()).toEqual(['New conversation with Ops']);
    await type(box, '/stripe');
    expect(options()).toEqual([`${SKILL.name}${SKILL.when}`]);
  });

  it('closes when nothing matches, so a message that starts with "/" still sends', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/shrug');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith(false);
    expect(box).toHaveValue('/shrug');
  });
});

describe('keys', () => {
  it('↑ and ↓ move through both sections and wrap', async () => {
    render(<Composer />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(selected()).toBe('New conversation with Ops');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(selected()).toContain(SKILL.name);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(selected()).toBe('Files shared with Ops');
  });

  it('Return on a skill asks for it by name, caret after it, and sends nothing', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/rec');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box).toHaveValue('Use your “Reconcile Stripe payouts” skill: ');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('Tab on an action runs the palette’s command and clears the "/"', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/new');
    fireEvent.keyDown(box, { key: 'Tab' });
    expect(newConversation).toHaveBeenCalledTimes(1);
    expect(box).toHaveValue('');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('a click picks too', async () => {
    render(<Composer />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/');
    fireEvent.click(screen.getByRole('option', { name: 'Files shared with Ops' }));
    expect(files).toHaveBeenCalledTimes(1);
    expect(box).toHaveValue('');
  });

  it('Esc puts it away for this "/", then Return sends the text as typed', async () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Message Ops' });
    await type(box, '/new');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    await type(box, '/new ');
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith(false);
    expect(newConversation).not.toHaveBeenCalled();
    // A fresh "/" opens it again.
    await type(box, '');
    await type(box, '/');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});
