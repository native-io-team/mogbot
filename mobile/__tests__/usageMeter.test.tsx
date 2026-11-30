/**
 * The chat header's usage meter says what is used as a figure: a pie in a
 * circle read as the appearance toggle at half, a thin arc as a spinner.
 */

import type { ComputeView, UsageMeter, UsageTone } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { ComputeSummary, MeterRow, UsageRing } from '../src/components/usage';
import { palettes } from '../src/lib/theme';

describe('the usage meter', () => {
  it('says what is used, as a figure', async () => {
    await render(<UsageRing percent={30.4} tone="calm" onPress={() => {}} />);
    expect(screen.getByLabelText('Usage: 30% of the 5-hour limit used')).toBeTruthy();
    expect(screen.getByTestId('usage-meter')).toHaveTextContent('30%');
  });

  it('never says more than all of it', async () => {
    await render(<UsageRing percent={130} tone="limited" onPress={() => {}} />);
    expect(screen.getByTestId('usage-meter')).toHaveTextContent('100%');
  });
});

// H-09 (Builder): the ring and its sheet are neutral at every level, as the
// rest of usage: strong ink from 80% used, grey when out, never amber.
describe('the usage ring and its sheet never take amber', () => {
  const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
  const colorOf = (node: { props: { style?: unknown; color?: string } }) =>
    (StyleSheet.flatten(node.props.style as object) as { color?: string })?.color ??
    node.props.color;
  const meter = (percent: number, tone: UsageTone): UsageMeter => ({
    key: 'five_hour',
    label: '5-hour limit',
    percent,
    figure: percent >= 100 ? 'Out until 3:20 PM' : `${percent}% used`,
    detail: 'Refills at 3:20 PM',
    tone,
  });

  it.each(['warning', 'limited'] as const)('the header figure at %s', async (tone) => {
    await render(
      <UsageRing percent={tone === 'limited' ? 100 : 86} tone={tone} onPress={() => {}} />
    );
    expect(amber).not.toContain(colorOf(screen.getByTestId('usage-meter')));
  });

  it.each([
    [86, 'warning'],
    [100, 'limited'],
  ] as const)('a limit at %i%%: its figure and its bar', async (percent, tone) => {
    await render(<MeterRow meter={meter(percent, tone)} />);
    expect(amber).not.toContain(colorOf(screen.getByText(meter(percent, tone).figure!)));
    const fills: unknown[] = [];
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as { props?: { style?: unknown }; children?: unknown };
      const style = StyleSheet.flatten(node.props?.style as object) as { backgroundColor?: string };
      if (style?.backgroundColor) fills.push(style.backgroundColor);
      walk(node.children);
    };
    walk(screen.toJSON());
    expect(fills.length).toBeGreaterThan(0);
    for (const fill of fills) expect(amber).not.toContain(fill);
  });

  it('no room anywhere: the headline is grey, not amber', async () => {
    const view: ComputeView = {
      headline: 'No room right now',
      detail: 'Claude · Work has room again at 3:20 PM',
      tone: 'limited',
      estimate: null,
      rows: [],
      quiet: [],
    };
    await render(<ComputeSummary view={view} />);
    expect(amber).not.toContain(colorOf(screen.getByText('No room right now')));
  });
});
