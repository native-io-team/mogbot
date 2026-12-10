/**
 * The Chief's "Welcome back (away since …)" line (`agents/welcome_back.rs`)
 * already says who needs the user's OK and on how many things, "in Catch up".
 * While it is the chat's latest said line, the requests bar under it would
 * say the same again ("3 agents need your OK · Review"), so the chat leaves
 * the bar out (Chief, 10 Dec). Anything said after it brings the bar back.
 */
import type { AgentMessage } from './agents';

export function welcomeSaysAsks(messages: readonly AgentMessage[] | undefined): boolean {
  if (!messages) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind !== 'agent' && m.kind !== 'user') continue;
    return (
      m.kind === 'agent' &&
      m.text.startsWith('Welcome back (away since ') &&
      /need(s)? your OK on .+, in Catch up\./.test(m.text)
    );
  }
  return false;
}
