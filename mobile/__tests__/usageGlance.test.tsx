/**
 * Usage at a glance on the phone, worded as the desk words it
 * (`usageGlance`): the Agents list's line, the Settings sheet with each
 * account named in full, and an estimate that never takes the colour that
 * means "needs you".
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import {
  glanceLineFigure,
  glanceUsed,
  usageGlance,
  type UsageAccount,
  type UsageAccountLine,
  type UsageInventory,
} from '@shipstudio/companion-protocol';
import { AccountRows, GlanceRow, KeyCard, TotalCard } from '../src/components/usageStack';
import { palettes } from '../src/lib/theme';

// An agent's key is drawn with Reanimated; here only the words matter.
jest.mock('../src/components/AgentKey', () => ({ AgentKey: () => null }));

const NOW = new Date(2026, 10, 9, 12, 0).getTime();
const H = 3_600_000;

const mac: UsageAccount = {
  id: 'default',
  engine: 'claude',
  name: 'Signed in on this Mac',
  named: false,
  thisMac: true,
  signedIn: true,
  out: false,
};
const work: UsageAccount = {
  id: 'w',
  engine: 'claude',
  name: 'Work',
  named: true,
  email: 'sam@northwind.example',
  thisMac: false,
  signedIn: true,
  out: false,
};

const line = (
  id: string,
  used: number,
  over: Partial<UsageAccountLine> = {}
): UsageAccountLine => ({
  engine: 'claude',
  id,
  name: id === 'default' ? 'This Mac' : 'Work',
  thisMac: id === 'default',
  signedIn: true,
  out: false,
  next: id === 'default',
  windows: [
    {
      kind: 'seven_day',
      usedPercent: used,
      resetsAt: NOW + 5 * 24 * H,
      limited: false,
      observedAt: NOW - 60_000,
    },
  ],
  learned: [],
  ...over,
});

const inventory = (lines: UsageAccountLine[], runOut = false): UsageInventory => ({
  mode: 'normal',
  engines: [],
  accounts: lines,
  local: [],
  spare: [],
  backlog: [],
  agents: [],
  routines: [],
  now: NOW,
  ...(runOut
    ? {
        totals: {
          accounts: lines.length,
          engines: [],
          read: lines.length,
          room: lines.length,
          windows: [],
          runOut: [
            { estimate: true, engine: 'claude', reachesAt: NOW + 24 * H, readings: 9, accounts: 2 },
          ],
        },
      }
    : {}),
});

const colorOf = (text: string | RegExp) =>
  (
    StyleSheet.flatten((screen.getByText(text).props as { style?: object }).style) as
      | { color?: string }
      | undefined
  )?.color;

describe('usage at a glance, on the phone', () => {
  it('the Agents list line answers as the desk sidebar does, and opens Usage', async () => {
    const glance = usageGlance([mac, work], inventory([line('default', 30), line('w', 50)]), {
      now: NOW,
    });
    const onPress = jest.fn();
    await render(<GlanceRow glance={glance} onPress={onPress} />);
    // The total across both accounts (40%; never the account in use's 30%),
    // then when it refills: the desk foot's own words, "40% · refills in 5d"
    // (H-09). No "used", no chip, no count of accounts.
    const used = glanceUsed(glance);
    expect(used.refill).toMatch(/^refills in /);
    expect(screen.getByText(`40% · ${used.refill}`)).toBeTruthy();
    expect(screen.queryByText(/% used/)).toBeNull();
    expect(screen.queryByText(/accounts?/)).toBeNull();
    expect(screen.queryByText(glance.total.refill!.in)).toBeNull();
    expect(screen.queryByText(/left/)).toBeNull();
    // The bar fills with use: 40% used is a 40% fill.
    expect(
      screen.getByRole('progressbar', { includeHiddenElements: true }).props.accessibilityValue
    ).toMatchObject({ now: 40, text: '40% used' });
    expect(screen.getByRole('button').props.accessibilityLabel).toMatch(/ · refills in /);
    expect(screen.queryByText('Plenty of room')).toBeNull();
    await fireEvent.press(screen.getByRole('button'));
    expect(onPress).toHaveBeenCalled();
  });

  it('out of usage is neutral, never amber: the line and its full bar (H-10)', async () => {
    const outLine = (id: string) =>
      line(id, 100, {
        out: true,
        windows: [
          {
            kind: 'seven_day',
            usedPercent: 100,
            resetsAt: NOW + 5 * 24 * H,
            limited: true,
            observedAt: NOW - 60_000,
          },
        ],
      });
    const glance = usageGlance([mac], inventory([outLine('default')]), { now: NOW });
    expect(glance.tone).toBe('limited');
    expect(glance.row.needsYou).toBeFalsy();
    await render(<GlanceRow glance={glance} onPress={() => {}} />);
    const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
    // The row says "100%" (the desk foot's words), then when it refills.
    const figure = glanceLineFigure(glanceUsed(glance));
    expect(amber).not.toContain(colorOf(new RegExp(`^${figure}`)));
    const bar = screen.getByRole('progressbar', { includeHiddenElements: true });
    const fill = StyleSheet.flatten(
      (bar.props.children as { props: { style: object } }).props.style
    ) as { backgroundColor?: string };
    expect(amber).not.toContain(fill.backgroundColor);
  });

  // H-27: an old reading's "Work as of …" is its own line on the phone, so
  // a line never starts with "·" (it split the words on " · ", which broke
  // when the "·" was glued to the piece after it).
  it('an old reading in the total is its own line, with no "·" to start it', async () => {
    const old = line('w', 50);
    old.windows[0].observedAt = NOW - 7 * H;
    const glance = usageGlance([mac, work], inventory([line('default', 30), old]), { now: NOW });
    await render(<TotalCard glance={glance} />);
    expect(screen.getByText('across 2 accounts')).toBeTruthy();
    const asOf = screen.getByText(/^Work as of 5:00\sAM$/);
    expect(asOf.props.children).not.toMatch(/·/);
    expect(screen.queryByText(/^·/)).toBeNull();
  });

  it('an account signed in twice draws no segment and says so in one line', async () => {
    const glance = usageGlance(
      [mac, work],
      inventory([line('default', 30), line('w', 30, { sameAs: 'This Mac' })]),
      { now: NOW }
    );
    expect(glance.meterKeys).toHaveLength(1);
    await render(<GlanceRow glance={glance} onPress={() => {}} />);
    // One real account: no "1 account" beside a meter that shows two.
    expect(screen.queryByText(/accounts?$/)).toBeNull();
    await render(<TotalCard glance={glance} />);
    expect(
      screen.getByText(
        'Work is the same Claude account as Claude Code account — adds no extra room'
      )
    ).toBeTruthy();
  });

  it('leads with the total, the bar in the work order, never "This Mac"; the rows name the accounts', async () => {
    const glance = usageGlance([mac, work], inventory([line('default', 30), line('w', 50)]), {
      now: NOW,
    });
    await render(<TotalCard glance={glance} />);
    // One headline, as the desk's hero: the figure, then of what.
    expect(screen.getByRole('header').props.children[0]).toBe('40% used');
    expect(screen.getByText('across 2 accounts')).toBeTruthy();
    // ONE bar of the total (never a segment per account); the card doesn't
    // list the accounts (the rows under it do).
    const bar = screen.getByLabelText('Usage used, across accounts');
    expect(bar.props.accessibilityValue).toMatchObject({ now: 40, text: '40% used' });
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByText('30% used')).toBeNull();
    expect(screen.queryByText(/This Mac|Signed in on t/)).toBeNull();
  });

  // H-09, Designer: usage is neutral at every level; amber only for failed or
  // needs-you. At 86% used nothing on the glance, the total or an account's
  // card is amber: figures, bars, the 5-hour figure, the pace mark.
  it('80% used and up is never amber, anywhere on the phone', async () => {
    const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
    const colorsIn = (node: unknown, out: string[] = []): string[] => {
      if (!node || typeof node !== 'object') return out;
      if (Array.isArray(node)) {
        node.forEach((n) => colorsIn(n, out));
        return out;
      }
      const n = node as { props?: Record<string, unknown>; children?: unknown };
      const style = StyleSheet.flatten(n.props?.style as object) as
        | { color?: string; backgroundColor?: string }
        | undefined;
      for (const c of [style?.color, style?.backgroundColor, n.props?.color, n.props?.tintColor]) {
        if (typeof c === 'string') out.push(c);
      }
      colorsIn(n.children, out);
      return out;
    };
    const win = (kind: 'seven_day' | 'five_hour', usedPercent: number, inH: number) => ({
      kind,
      usedPercent,
      resetsAt: NOW + inH * H,
      limited: false,
      observedAt: NOW - 60_000,
    });
    const high = (id: string) =>
      line(id, 86, {
        windows: [win('seven_day', 86, 5 * 24), win('five_hour', 85, 2)],
        pace: [
          {
            estimate: true,
            kind: 'seven_day',
            resetsAt: NOW + 5 * 24 * H,
            reachesAt: NOW + 24 * H,
            readings: 6,
            spanMinutes: 180,
          },
        ],
      });
    const glance = usageGlance([mac, work], inventory([high('default'), high('w')]), { now: NOW });
    expect(glanceUsed(glance).tone).toBe('high');
    for (const ui of [
      <GlanceRow key="g" glance={glance} onPress={() => {}} />,
      <TotalCard key="t" glance={glance} />,
      <KeyCard key="k" k={glance.keys[0]} />,
    ]) {
      const { toJSON, unmount } = await render(ui);
      const seen = colorsIn(toJSON());
      expect(seen.length).toBeGreaterThan(0);
      for (const c of seen) expect(amber).not.toContain(c);
      await unmount();
    }
  });

  it('an estimate is never amber: the run-out headline and a pace line are ink', async () => {
    const glance = usageGlance([mac, work], inventory([line('default', 40), line('w', 50)], true), {
      now: NOW,
    });
    expect(glance.estimate).not.toBeNull();
    await render(<TotalCard glance={glance} />);
    const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
    expect(amber).not.toContain(colorOf(/^Runs out /));

    const paced = usageGlance(
      [mac],
      inventory([
        line('default', 40, {
          pace: [
            {
              estimate: true,
              kind: 'seven_day',
              resetsAt: NOW + 5 * 24 * H,
              reachesAt: NOW + 24 * H,
              readings: 6,
              spanMinutes: 180,
            },
          ],
        }),
      ]),
      { now: NOW }
    );
    await render(<KeyCard k={paced.keys[0]} />);
    expect(amber).not.toContain(colorOf(/^Ahead of pace — at this rate it runs out /));
    expect(amber).not.toContain(colorOf(/^Estimate from /));
  });

  it('lists each account as a row in order that opens it, and its agents as a table', async () => {
    const spent = [{ agentId: 'c', name: 'Chief', turns: 9, tokens: 750_000 }];
    const glance = usageGlance(
      [mac, work],
      inventory([line('default', 30, { spent }), line('w', 50)]),
      { now: NOW }
    );
    const onOpen = jest.fn();
    await render(<AccountRows keys={glance.keys} onOpen={onOpen} />);
    const rows = screen.getAllByRole('button');
    expect(rows[0].props.accessibilityLabel).toMatch(/^1\. Claude Code account, 30% used, In use/);
    await fireEvent.press(rows[1]);
    expect(onOpen.mock.calls[0][0].id).toBe('w');
    await render(<KeyCard k={glance.keys[0]} />);
    // Limits first, as the desk's page; Tokens shows who used it.
    expect(screen.getByRole('header', { name: 'Limits' })).toBeTruthy();
    expect(screen.queryByText('Messages')).toBeNull();
    await fireEvent.press(screen.getByRole('tab', { name: 'Tokens' }));
    expect(screen.getByText('This week')).toBeTruthy();
    expect(screen.getByText('Messages')).toBeTruthy();
    expect(screen.getByText('750k')).toBeTruthy();
    expect(screen.getByText(/^Tokens as Claude Code or Codex reported them/)).toBeTruthy();
  });
});
