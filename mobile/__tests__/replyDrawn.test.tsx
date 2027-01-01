/**
 * A long reply with a two-column table, as one was seen on an iPhone as its
 * panel with no words in it (22 Dec). Every word must be drawn, before and
 * after the table is measured on a 393 pt screen, with nothing hidden,
 * see-through or without size. Jest lays nothing out and paints nothing: this
 * holds what the app asks for, not what iOS drew.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { MessageRow } from '../src/components/chat';
import { agent, msg } from './helpers';

jest.mock('react-native-gesture-handler', () => require('./gestureStub').gestureHandler());
jest.mock('react-native-reanimated', () => {
  const { View, FlatList } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  for (const k of ['duration', 'delay', 'springify', 'damping']) preset[k] = () => preset;
  return {
    __esModule: true,
    default: { View, FlatList },
    FadeIn: preset,
    FadeInDown: preset,
    FadeOut: preset,
    ZoomIn: preset,
    ZoomOut: preset,
    LinearTransition: preset,
    useReducedMotion: () => true,
    useSharedValue: (v: unknown) => ({ value: v, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSequence: () => 0,
    withTiming: () => 0,
    Easing: { out: () => 0, inOut: () => 0, quad: 0 },
  };
});
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-haptics', () => ({}));
jest.mock('../src/lib/haptics', () => ({ haptic: { light: jest.fn(), select: jest.fn() } }));
jest.mock('../src/lib/session', () => ({
  currentTransport: () => ({ route: 'tailscale' }),
  secretRouteProblem: () => null,
  describeError: String,
  canCall: () => false,
}));

/** Same shape as the reply that went blank, other words. */
const REPLY = `**For the reviewer:** thanks, that got us most of the way. The old drafts are closed, apart from one:

| Draft | Result |
|---|---|
| \`101\` (page 3, mine) | Closed |
| \`102\` / \`103\` (page 4) | Closed. The editor confirmed it isn't needed. The notes in that copy are still there. |
| \`104\` to \`108\` | Closed by the author, who confirmed they were theirs. I've paused that list again. |
| \`109\` (about 5 pages) | **Still open.** It was started on May 3, but its history shows someone else's pages. |

**It didn't change much.** The total is still about 21 pages, so keep big edits on hold.

**One last thing:** ask the editor first, then the printer, whether they're using \`109\` through its shared link, \`abc\`. If neither claims it, leave it open and tell me.

**Waiting on you:**
1. **Restart the list when you're at a good stopping point.** That clears the queue. Save any open work first.
2. **Decide on the two May backups**, further up. My pick is still to delete both.`;

/** A 393 pt screen, less the chat's margins and the bubble's padding. */
const ROOM = 393 - 2 * 16 - 2 * 12;

interface Node {
  props: Record<string, unknown>;
  children: (Node | string)[] | null;
}

/** Every word drawn, and what's wrong with any box around it. */
function walk(root: Node) {
  const words: string[] = [];
  const wrong: string[] = [];
  const visit = (n: Node | string, trail: Node[]) => {
    if (typeof n === 'string') {
      words.push(n);
      for (const box of trail) {
        const s = (StyleSheet.flatten(box.props.style as object) ?? {}) as Record<string, unknown>;
        if (
          s.opacity === 0 ||
          s.display === 'none' ||
          s.width === 0 ||
          s.height === 0 ||
          s.maxHeight === 0 ||
          s.color === 'transparent'
        )
          wrong.push(n);
      }
      return;
    }
    n.children?.forEach((c) => visit(c, [...trail, n]));
  };
  visit(root, []);
  return { drawn: words.join(''), wrong };
}

const plain = (s: string) => s.replace(/[`*|]/g, '').replace(/\s+/g, '');

function expectAllDrawn(reply: string) {
  const { drawn, wrong } = walk(screen.toJSON() as unknown as Node);
  const got = plain(drawn);
  for (const row of reply.split('\n')) {
    if (/^\|[-|]+\|$/.test(row)) continue;
    for (const part of row.split('|')) {
      const want = plain(part.replace(/^\d+\.\s/, ''));
      if (want) expect(got).toContain(want);
    }
  }
  expect(wrong).toEqual([]);
}

const row = (text: string) => (
  <MessageRow message={msg('m1', 1, { text })} agent={agent()} queued={false} onError={() => {}} />
);

const replies: [string, string][] = [['a long reply with a table', REPLY]];

describe.each(replies)('%s', (_name, reply) => {
  it('draws every word before the table is measured', async () => {
    await render(row(reply));
    expectAllDrawn(reply);
  });

  it('draws every word once measured on a 393 pt screen', async () => {
    await render(row(reply));
    const frame = screen.getByTestId('table-frame');
    await fireEvent(frame, 'layout', { nativeEvent: { layout: { width: ROOM } } });
    const table = screen.getByTestId('table-scroll');
    await fireEvent(table, 'layout', { nativeEvent: { layout: { width: ROOM } } });
    await fireEvent(table, 'contentSizeChange', 487, 300);
    // Two columns scroll sideways; only three or more turn into stacked rows.
    expect(screen.queryByTestId('table-stacked')).toBeNull();
    expectAllDrawn(reply);
  });

  it('draws every word when nothing gave the table any room', async () => {
    await render(row(reply));
    const frame = screen.getByTestId('table-frame');
    await fireEvent(frame, 'layout', { nativeEvent: { layout: { width: 0 } } });
    expectAllDrawn(reply);
  });
});
