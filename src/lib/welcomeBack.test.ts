import { describe, expect, it } from 'vitest';
import type { AgentMessage } from './agents';
import { welcomeSaysAsks } from './welcomeBack';

const line = (kind: AgentMessage['kind'], text: string): AgentMessage =>
  ({ id: text, agentId: 'chief', ts: 0, kind, text }) as AgentMessage;

const WELCOME =
  'Welcome back (away since 01:59). Lead Gen, Mail and Scout need your OK on 3 things between them, in Catch up.';

describe('welcomeSaysAsks', () => {
  it('the welcome line that names the asks, said last: the bar stays out', () => {
    expect(welcomeSaysAsks([line('user', 'brb'), line('agent', WELCOME)])).toBe(true);
    expect(
      welcomeSaysAsks([
        line(
          'agent',
          'Welcome back (away since 9:00). Scout needs your OK on 1 thing, in Catch up.'
        ),
      ])
    ).toBe(true);
  });

  it('a welcome with no asks in it, or anything said after it: the bar shows', () => {
    expect(
      welcomeSaysAsks([line('agent', 'Welcome back (away since 01:59). Access is working.')])
    ).toBe(false);
    expect(welcomeSaysAsks([line('agent', WELCOME), line('user', 'thanks')])).toBe(false);
    expect(welcomeSaysAsks([line('agent', WELCOME), line('agent', 'Done.')])).toBe(false);
    expect(welcomeSaysAsks(undefined)).toBe(false);
  });

  it('lines that are not said (session marks, check-ins) do not hide it', () => {
    expect(welcomeSaysAsks([line('agent', WELCOME), line('session', 'x')])).toBe(true);
  });
});
