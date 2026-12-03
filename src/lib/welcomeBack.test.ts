/** The welcome-back card's rules: under the newest line only, a queue in order. */
import { describe, expect, it } from 'vitest';
import type { Agent, AgentMessage } from './agents';
import type { CatchItem } from './catchUpDesk';
import {
  isWelcomeBack,
  itemHeadline,
  reviewLine,
  welcomeBackLine,
  welcomeCard,
} from './welcomeBack';

const line = (kind: AgentMessage['kind'], text: string, id = text): AgentMessage => ({
  id,
  agentId: 'chief',
  ts: 0,
  kind,
  text,
});

const agent = (name: string) => ({ id: name.toLowerCase(), name }) as Agent;
const ask = (who: string, title: string, ts: number): CatchItem => ({
  key: `${who}-${ts}`,
  agent: agent(who),
  message: { ...line('approval', title), approval: { status: 'pending', title } } as AgentMessage,
  ts,
});

describe('isWelcomeBack', () => {
  it('knows the Mac’s two openings and nothing else', () => {
    expect(isWelcomeBack(line('agent', 'Welcome back (away since 14:02): 2 cards wait.'))).toBe(
      true
    );
    expect(isWelcomeBack(line('agent', 'Welcome back (away since 14:02).'))).toBe(true);
    expect(isWelcomeBack(line('agent', 'Welcome back.'))).toBe(true);
    // The user typing it, or the Chief saying it mid-sentence, is not the line.
    expect(isWelcomeBack(line('user', 'Welcome back (away since 14:02).'))).toBe(false);
    expect(isWelcomeBack(line('agent', 'Welcome back, Julian! Here is the report.'))).toBe(false);
    expect(isWelcomeBack(undefined)).toBe(false);
  });
});

describe('welcomeBackLine', () => {
  it('is the newest line only', () => {
    const wb = line('agent', 'Welcome back (away since 14:02).');
    expect(welcomeBackLine([line('user', 'hi'), wb])).toBe(wb);
    expect(welcomeBackLine([wb, line('user', 'thanks')])).toBeNull();
    expect(welcomeBackLine([wb, line('agent', 'Done.')])).toBeNull();
    expect(welcomeBackLine([])).toBeNull();
  });
});

describe('welcomeCard', () => {
  const three = [
    ask('Lead Gen', 'Send 12 intros?', 1),
    ask('Finance', 'Pay the invoice?', 2),
    ask('Scout', 'Post the thread?', 3),
  ];

  it('says how many, in order, and the first one', () => {
    expect(welcomeCard(three, 3)).toEqual({
      sub: '3 things to review, in order.',
      meta: '1 of 3 · Lead Gen: Send 12 intros?',
    });
  });

  it('counts on from where the user got to', () => {
    expect(welcomeCard(three.slice(1), 3)?.meta).toBe('2 of 3 · Finance: Pay the invoice?');
  });

  it('never says fewer than what waits', () => {
    expect(welcomeCard(three, 1)?.meta.startsWith('1 of 3')).toBe(true);
  });

  it('draws nothing when nothing waits', () => {
    expect(welcomeCard([], 3)).toBeNull();
  });

  it('says one thing as one', () => {
    expect(reviewLine(1)).toBe('1 thing to review.');
    expect(welcomeCard(three.slice(0, 1), 1)?.sub).toBe('1 thing to review.');
  });

  it('names a stopped turn by what it said', () => {
    const stopped: CatchItem = {
      key: 'failed:scout',
      agent: agent('Scout'),
      failure: line('error', 'Out of usage until 3 pm.\nMore detail'),
      ts: 4,
    };
    expect(itemHeadline(stopped)).toBe('Out of usage until 3 pm.');
  });
});
