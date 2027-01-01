import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { ApprovalCard } from './AgentChatItems';
import { ARM_MS } from './useCardGuard';
import { OpenReachContext } from './openReach';
import type { AgentMessage, Approval } from '../../lib/agents';
import type { LoginRequest } from '../../lib/agentLogins';
import { loginCardView } from '../../lib/agentLogins';

const GMAIL: LoginRequest = {
  service: 'gmail',
  title: 'Gmail',
  askedAs: 'gmail work',
  why: 'Screen applications',
  abilities: [
    { id: 'read', label: 'Read and search your email' },
    { id: 'write', label: 'Draft and send email — it asks you on a card each time' },
  ],
  options: [
    { id: 'claude_ai', method: 'claude_ai', label: 'Connect Gmail', detail: 'Uses claude.ai.' },
    { id: 'browser', method: 'browser', label: 'Use my browser', detail: 'Your Chrome.' },
  ],
};

const X: LoginRequest = {
  service: 'x',
  title: 'X',
  why: 'Post the update',
  abilities: [{ id: 'read', label: 'Read your timeline' }],
  options: [
    { id: 'browser', method: 'browser', label: 'Use my browser', detail: 'Your Chrome.' },
    { id: 'key', method: 'key', label: 'Enter an API key', detail: 'A key, never a password.' },
  ],
  key: {
    name: 'x_key',
    purpose: 'Post',
    kind: 'api_key',
    fields: [{ label: 'X API bearer token', env: 'X_KEY' }],
    reference: 'secret:social/x_key',
  },
};

const card = (login: LoginRequest, over: Partial<Approval> = {}): AgentMessage => ({
  id: 'm1',
  agentId: 'recruiter',
  ts: Date.now(),
  kind: 'approval',
  text: '',
  approval: {
    requestId: 'r1',
    title: 'Recruiter needs your Gmail',
    detail: login.why,
    status: 'pending',
    login,
    ...over,
  },
});

const renderCard = (m: AgentMessage, onAnswer = vi.fn()) =>
  render(<ApprovalCard message={m} agentName="Recruiter" paused={false} onAnswer={onAnswer} />);

afterEach(() => {
  clearMocks();
  vi.useRealTimers();
});

describe('loginCardView', () => {
  const pending = { status: 'pending' as const, login: GMAIL };
  it('reads each phase from the status and the live flow', () => {
    expect(loginCardView(pending, 'Recruiter').phase).toBe('choose');
    expect(loginCardView(pending, 'Recruiter').primary?.id).toBe('claude_ai');
    const flow = (state: 'starting' | 'waiting' | 'failed' | 'cancelled') => ({
      ...pending,
      login: { ...GMAIL, flow: { state, option: 'claude_ai', startedAt: 0, message: 'Boom' } },
    });
    expect(loginCardView(flow('waiting'), 'Recruiter').phase).toBe('signing-in');
    expect(loginCardView(flow('starting'), 'Recruiter').phase).toBe('signing-in');
    expect(loginCardView(flow('failed'), 'Recruiter')).toMatchObject({
      phase: 'failed',
      flowLine: 'Boom',
    });
    expect(loginCardView(flow('cancelled'), 'Recruiter').phase).toBe('cancelled');
    expect(
      loginCardView({ status: 'allowed', choice: 'Connected · Gmail', login: GMAIL }, 'Recruiter')
    ).toMatchObject({ phase: 'connected', outcome: 'Connected · Gmail' });
    expect(
      loginCardView({ status: 'denied', note: 'Not needed', login: GMAIL }, 'Recruiter').outcome
    ).toBe('Not needed');
    expect(
      loginCardView({ status: 'expired', note: 'Moved', login: GMAIL }, 'Recruiter')
    ).toMatchObject({
      phase: 'covered',
      outcome: 'Moved',
    });
  });
});

describe('LoginCard', () => {
  it('leads with Connect, neutral, says what it can do, and has no password field', () => {
    renderCard(card(GMAIL));
    const connect = screen.getByRole('button', { name: 'Connect Gmail' });
    expect(connect.className).not.toMatch(/primary/);
    expect(connect.className).toMatch(/strong/);
    expect(screen.getByText(/asks you on a card each time/)).toBeInTheDocument();
    expect(screen.getByText('Adds Gmail to your Claude account on claude.ai.')).toBeInTheDocument();
    // One answer and one dismiss; every other way waits behind "Other ways".
    expect(screen.queryByRole('button', { name: 'Use my browser' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not needed' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Other ways' }));
    expect(screen.getByRole('button', { name: 'Use my browser' })).toBeInTheDocument();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('after a failure, the lead button says Try again only when the lead way in is what failed', () => {
    const failed = (option: string) => ({
      ...X,
      flow: { state: 'failed' as const, option, message: 'Nope.', startedAt: Date.now() },
    });
    const { unmount } = renderCard(card(failed('browser')));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    unmount();
    // The key route failed; the lead button still opens the browser, so it says so.
    renderCard(card(failed('key')));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Use my browser' })).toBeInTheDocument();
  });

  it('a sign-in in the user’s Chrome is one Open it, then I’m signed in; never a key', async () => {
    vi.useFakeTimers();
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      return null;
    });
    const studio: LoginRequest = {
      service: 'other',
      title: 'Sanity Studio (acme.com/studio)',
      why: 'Add the 2 approved experts in Acme’s Studio.',
      abilities: [{ id: 'read', label: 'Read your Sanity Studio' }],
      options: [{ id: 'browser', method: 'browser', label: 'Open it', detail: 'Your Chrome.' }],
      site: 'acme.com',
      chromeSignIn: true,
    };
    const title = { title: 'Sign in to acme.com in your Chrome' };
    const { rerender } = renderCard(card(studio, title));
    expect(screen.getByText('Sign in to acme.com in your Chrome')).toBeInTheDocument();
    expect(screen.queryByText(/API key|Keychain|Read your Sanity/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Other ways/ })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(ARM_MS + 10);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open it' }), { detail: 1 });
      await Promise.resolve();
    });
    const opened = card(
      {
        ...studio,
        flow: {
          state: 'waiting',
          option: 'browser',
          startedAt: 0,
          message: 'Sign in to acme.com in Chrome on this Mac.',
        },
      },
      title
    );
    rerender(
      <ApprovalCard message={opened} agentName="Recruiter" paused={false} onAnswer={vi.fn()} />
    );
    expect(screen.getByText('Sign in to acme.com in Chrome on this Mac.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'I’m signed in' }), { detail: 1 });
      await Promise.resolve();
    });
    expect(calls).toEqual([
      ['agents_login_start', { agentId: 'recruiter', requestId: 'r1', optionId: 'browser' }],
      ['agents_login_start', { agentId: 'recruiter', requestId: 'r1', optionId: 'signed_in' }],
    ]);
  });

  it('Connect starts the sign-in on the Mac with the option chosen', async () => {
    vi.useFakeTimers();
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      return null;
    });
    renderCard(card(GMAIL));
    act(() => {
      vi.advanceTimersByTime(ARM_MS + 10);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Connect Gmail' }), { detail: 1 });
      await Promise.resolve();
    });
    expect(calls).toEqual([
      ['agents_login_start', { agentId: 'recruiter', requestId: 'r1', optionId: 'claude_ai' }],
    ]);
  });

  it('while signing in it says where, and only offers Cancel', async () => {
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return null;
    });
    renderCard(
      card({
        ...GMAIL,
        flow: {
          state: 'waiting',
          option: 'claude_ai',
          startedAt: 0,
          fromPhone: true,
          message: 'Open on your Mac.',
        },
      })
    );
    expect(document.querySelector('.agent-login__flow')).toHaveTextContent('Open on your Mac.');
    expect(screen.getByText('Started from your phone')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await Promise.resolve();
    });
    expect(calls).toEqual(['agents_login_cancel']);
  });

  it('only a key option opens a masked field, and the key goes only to the save command', async () => {
    vi.useFakeTimers();
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      return { id: 's1' };
    });
    renderCard(card(X));
    expect(document.querySelector('input[type="password"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(ARM_MS + 10);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Other ways' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enter an API key' }), { detail: 1 });
    const field = screen.getByLabelText('X API bearer token');
    expect(field).toHaveAttribute('type', 'password');
    fireEvent.change(field, { target: { value: 'xkey-123456789' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
      await Promise.resolve();
    });
    expect(calls).toEqual([
      ['agents_login_save_key', { agentId: 'recruiter', requestId: 'r1', value: 'xkey-123456789' }],
    ]);
  });

  it('a card nothing here can answer says why and offers Not now, Not needed behind Other ways', () => {
    renderCard(card({ ...GMAIL, options: [], noConnector: 'Recruiter runs on Codex.' }));
    expect(screen.getByText('Recruiter runs on Codex.')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Other ways',
      'Not now',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Other ways' }));
    expect(screen.getByRole('button', { name: 'Not needed' })).toBeInTheDocument();
  });

  it('a failed way in other than the lead opens Other ways, where its retry is', () => {
    renderCard(
      card({
        ...GMAIL,
        flow: { state: 'failed', option: 'browser', message: 'Nope.', startedAt: Date.now() },
      })
    );
    expect(screen.getByRole('button', { name: 'Use my browser' })).toBeInTheDocument();
  });

  it('Not needed declines the app for the team, from Other ways, and says what it does', async () => {
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'agents_login_not_needed')
        return {
          keys: ['gmail'],
          line: 'Not connecting Gmail. No agent will ask for it again.',
          closed: 1,
        };
      return null;
    });
    renderCard(card(GMAIL));
    fireEvent.click(screen.getByRole('button', { name: 'Other ways' }));
    expect(screen.getByText(/No agent asks for Gmail again/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Not needed' }));
      await Promise.resolve();
    });
    expect(calls).toEqual([['agents_login_not_needed', { agentId: 'recruiter', requestId: 'r1' }]]);
  });

  it('a sign-in opened in the browser offers Open again and Copy link, and says so after 20 s', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    mockIPC((cmd) => {
      calls.push(cmd);
      return null;
    });
    const openedAt = Date.now();
    renderCard(
      card({
        ...GMAIL,
        flow: {
          state: 'waiting',
          option: 'claude_ai',
          startedAt: openedAt,
          openedAt,
          url: 'https://claude.ai/customize/connectors',
          message: 'Claude’s connectors page opened in your browser.',
        },
      })
    );
    expect(screen.getByText('Opened in your browser — didn’t see it?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(20_001);
    });
    expect(screen.getByText(/Still not connected/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open again' }));
      await Promise.resolve();
    });
    expect(calls).toContain('agents_login_reopen');
    // Coming back to the window checks claude.ai at once.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(calls).toContain('agents_logins_recheck');
  });

  it('an answered card shows its outcome', () => {
    renderCard(card(GMAIL, { status: 'allowed', choice: 'Connected · Gmail (work@acme.com)' }));
    expect(screen.getByText('Connected · Gmail (work@acme.com)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).toBeNull();
  });

  it('a connected card says where to change it or take it back', () => {
    const openReach = vi.fn();
    const m = card(GMAIL, { status: 'allowed', choice: 'Connected · Gmail (work@acme.com)' });
    render(
      <OpenReachContext.Provider value={openReach}>
        <ApprovalCard message={m} agentName="Recruiter" paused={false} onAnswer={vi.fn()} />
      </OpenReachContext.Provider>
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'What Recruiter can reach: change or remove Gmail' })
    );
    expect(openReach).toHaveBeenCalledWith(m.agentId);
  });
});
