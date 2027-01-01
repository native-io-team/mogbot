import { describe, expect, it } from 'vitest';
import type { AgentMessage, ChatItem } from './agents';
import { chatBody, mountStart, newestFrom } from './chatMount';

const line = (i: number) =>
  ({ id: `m${i}`, agentId: 'chief', ts: i, kind: 'agent', text: `${i}` }) as AgentMessage;
const items = (n: number): ChatItem[] =>
  Array.from({ length: n }, (_, i) => ({ type: 'message', message: line(i) }) as ChatItem);

describe('chatBody', () => {
  it('shows quiet loading rows until the chat’s lines are in, never the welcome', () => {
    expect(chatBody(undefined, 0, false)).toBe('loading');
  });
  it('shows the welcome only for a chat known to have nothing in it', () => {
    expect(chatBody([], 0, false)).toBe('empty');
  });
  it('says it couldn’t read a chat whose read failed, rather than welcoming', () => {
    expect(chatBody([], 0, true)).toBe('unreadable');
  });
  it('shows the lines whenever there are any', () => {
    expect(chatBody([line(1)], 1, true)).toBe('rows');
  });
});

describe('the mount window', () => {
  const all = items(5000);
  it('opens a 5,000-line chat on its newest page', () => {
    const from = newestFrom(all, 150);
    expect(all.length - mountStart(all, from, 150)).toBe(150);
  });
  it('never mounts every line because the line it started at is gone', () => {
    // A reload dropped it, or it is another conversation's.
    expect(all.length - mountStart(all, 'not-here', 150)).toBe(150);
  });
  it('mounts everything only when asked to (null: older lines were asked for)', () => {
    expect(mountStart(all, null, 150)).toBe(0);
  });
  it('a chat shorter than a page mounts all of it', () => {
    expect(mountStart(items(20), newestFrom(items(20), 150), 150)).toBe(0);
  });
});
