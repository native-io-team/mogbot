/**
 * The size chip by the composer: "120k of 400k" from the engine's reading,
 * the 400k / full choice in its popover (the same one Settings and the tidy
 * line change), and nothing without a reading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Map<string, () => void>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, fn: () => void) => {
    tauri.handlers.set(name, fn);
    return Promise.resolve(() => tauri.handlers.delete(name));
  }),
}));

import { ConversationLengthChip, ConversationLengthSetting } from './ConversationLength';
import { lengthLimit, resetConversationLength, tokens } from '../../lib/conversationLength';
import type { Agent } from '../../lib/agents';

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

const agent = (context?: { used: number; window: number }) =>
  ({
    id: 'finance',
    name: 'Finance',
    engine: 'claude',
    status: { state: 'idle' },
    context: context && { ...context, at: 1 },
  }) as unknown as Agent;

let saved: string;
beforeEach(() => {
  resetConversationLength();
  saved = 'standard';
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'agents_conversation_length') return Promise.resolve(saved);
    if (cmd === 'agents_set_conversation_length') {
      saved = args?.length as string;
      return Promise.resolve(saved);
    }
    return Promise.reject(new Error(`unmocked ${cmd}`));
  });
});
afterEach(cleanup);

describe('sizes', () => {
  it('reads as the chip says them', () => {
    expect(tokens(400_000)).toBe('400k');
    expect(tokens(1_000_000)).toBe('1M');
    expect(tokens(123_456)).toBe('123k');
    expect(tokens(8_400)).toBe('8.4k');
  });

  it('summarises at 400k, or at a smaller model’s own window', () => {
    expect(lengthLimit('standard', { window: 1_000_000 })).toBe(400_000);
    expect(lengthLimit('full', { window: 1_000_000 })).toBe(1_000_000);
    expect(lengthLimit('standard', { window: 200_000 })).toBe(200_000);
  });
});

describe('the chip', () => {
  it('shows nothing until the engine has said how full it is', async () => {
    const { container } = render(<ConversationLengthChip agent={agent()} />);
    await flush();
    expect(container).toBeEmptyDOMElement();
  });

  it('says the size against 400k and switches every agent to the full 1M', async () => {
    const fresh = vi.fn();
    render(
      <ConversationLengthChip
        agent={agent({ used: 120_000, window: 1_000_000 })}
        onStartFresh={fresh}
      />
    );
    await flush();
    const chip = screen.getByRole('button', { name: /120k of 400k/ });
    fireEvent.click(chip);
    await flush();
    expect(screen.getByRole('radio', { name: /Summarise at 400k/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(screen.getByRole('radio', { name: /Use the full 1M/ }));
    await flush();
    expect(tauri.invoke).toHaveBeenCalledWith('agents_set_conversation_length', {
      length: 'full',
    });
    expect(screen.getByRole('button', { name: /120k of 1M/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start fresh' }));
    expect(fresh).toHaveBeenCalled();
  });

  it('on a 200k model offers no choice, only what happens', async () => {
    render(<ConversationLengthChip agent={agent({ used: 50_000, window: 200_000 })} />);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /50k of 200k/ }));
    await flush();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText(/This model holds 200k/)).toBeInTheDocument();
  });
});

describe('elsewhere', () => {
  it('Settings shows and changes the same choice', async () => {
    saved = 'full';
    render(<ConversationLengthSetting />);
    await flush();
    const standard = screen.getByRole('button', { name: '400k' });
    expect(standard).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(standard);
    await flush();
    expect(saved).toBe('standard');
  });
});
