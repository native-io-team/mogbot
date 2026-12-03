import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  AccentProvider,
  answerAccent,
  switchColors,
  useNeutralSwitchColors,
} from '../src/lib/accent';
import { palettes } from '../src/lib/theme';

describe('Status rules switches', () => {
  it('stay neutral under a coloured Chief (spec: the toggle is neutral)', async () => {
    function Probe() {
      return <Text testID="track">{useNeutralSwitchColors(true).trackColor.true}</Text>;
    }
    await render(
      <AccentProvider color="teal">
        <Probe />
      </AccentProvider>
    );
    const neutral = switchColors(answerAccent('dark'), true, palettes.dark);
    const neutralLight = switchColors(answerAccent('light'), true, palettes.light);
    expect([neutral.trackColor.true, neutralLight.trackColor.true]).toContain(
      String(screen.getByTestId('track').props.children)
    );
  });

  it('the rules screen draws its switches with the neutral colours', () => {
    const src = readFileSync(join(__dirname, '../src/app/desk-rules.tsx'), 'utf8');
    expect(src).toContain('useNeutralSwitchColors(on)');
    expect(src).not.toMatch(/\buseSwitchColors\(/);
  });
});
