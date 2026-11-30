/**
 * H-09 (Builder's ruling): a mission paused at its share is a choice, not
 * needs-you, and it goes on by itself at the refill. Its banner is neutral
 * on the phone as on the desk; its buttons stay. Blocked keeps its red.
 */

import type { Mission } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { MissionCard } from '../src/components/MissionCard';
import { palettes } from '../src/lib/theme';

jest.mock('../src/lib/missions', () => ({ missionCall: jest.fn() }));

const NOW = Date.UTC(2026, 10, 30, 12);

const mission = (over: Partial<Mission>): Mission =>
  ({
    id: 'm1',
    goal: 'Ship the pricing page',
    criteria: [],
    shares: [{ engine: 'claude', kind: 'usage', pct: 30, usedPct: 31, readAt: NOW }],
    state: 'running',
    startedAt: NOW - 86_400_000,
    heartbeatAt: NOW,
    asksFirst: [],
    updates: { whenBlocked: true, eachMilestone: false },
    events: [],
    verdicts: [],
    agents: [],
    asks: [],
    ...over,
  }) as unknown as Mission;

type Node = { props?: { style?: unknown }; children?: (Node | string)[] | null };

/** Every border colour drawn on the card. */
function borders(): string[] {
  const out: string[] = [];
  const walk = (n: Node | string | null) => {
    if (!n || typeof n === 'string') return;
    const c = (StyleSheet.flatten(n.props?.style as never) as { borderColor?: unknown } | undefined)
      ?.borderColor;
    if (typeof c === 'string') out.push(c);
    for (const k of n.children ?? []) walk(k);
  };
  const tree = screen.toJSON() as Node | Node[] | null;
  for (const n of Array.isArray(tree) ? tree : [tree]) walk(n);
  return out;
}

/** Every background colour drawn on the card. */
function backgrounds(): string[] {
  const out: string[] = [];
  const walk = (n: Node | string | null) => {
    if (!n || typeof n === 'string') return;
    const c = (
      StyleSheet.flatten(n.props?.style as never) as { backgroundColor?: unknown } | undefined
    )?.backgroundColor;
    if (typeof c === 'string') out.push(c);
    for (const k of n.children ?? []) walk(k);
  };
  const tree = screen.toJSON() as Node | Node[] | null;
  for (const n of Array.isArray(tree) ? tree : [tree]) walk(n);
  return out;
}

const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
const red = [palettes.light.accentError, palettes.dark.accentError];

describe('the mission banner', () => {
  it('paused at its share: no amber outline, and its choices stay', async () => {
    await render(
      <MissionCard
        mission={mission({ state: 'paused_cap', pausedBy: 'claude' })}
        now={NOW}
        onReview={() => {}}
        onReconnect={() => {}}
      />
    );
    expect(screen.getByText(/Reached about 30%/)).toBeTruthy();
    expect(screen.getByText('Add 10% of Claude')).toBeTruthy();
    expect(screen.getByText('Stop here')).toBeTruthy();
    for (const c of borders()) expect(amber).not.toContain(c);
    // Still a box: the desk's grey outline.
    const grey = [palettes.light.borderDefault, palettes.dark.borderDefault];
    expect(borders().some((c) => grey.includes(c))).toBe(true);
  });

  it('blocked keeps its red outline', async () => {
    await render(
      <MissionCard
        mission={mission({
          state: 'blocked',
          blocked: { what: 'Can’t read Native OS' } as Mission['blocked'],
        })}
        now={NOW}
        onReview={() => {}}
        onReconnect={() => {}}
      />
    );
    expect(borders().some((c) => red.includes(c))).toBe(true);
  });

  it('a share that went over: ink words, a grey sliver, no amber anywhere', async () => {
    await render(
      <MissionCard
        mission={mission({ state: 'paused_cap', pausedBy: 'claude' })}
        now={NOW}
        onReview={() => {}}
        onReconnect={() => {}}
      />
    );
    const words = StyleSheet.flatten(screen.getByText(/· over/).props.style)?.color;
    expect([palettes.light.textStrong, palettes.dark.textStrong]).toContain(words);
    const fills = backgrounds();
    for (const c of fills) expect(amber).not.toContain(c);
    expect(
      fills.some((c) => [palettes.light.textSecondary, palettes.dark.textSecondary].includes(c))
    ).toBe(true);
  });
});
