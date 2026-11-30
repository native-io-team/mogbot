/**
 * The Agents list's Missions line (H-09, Builder's ruling): amber only for
 * something to decide. "Paused at its share" goes on by itself at the
 * refill, so it is neutral ink; "Ready for review" still needs you.
 */

import type { Mission } from '@shipstudio/companion-protocol';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { MissionsRow } from '../src/components/MissionsRow';
import { palettes } from '../src/lib/theme';

let mockMissions: Mission[] = [];
jest.mock('../src/lib/missions', () => ({
  servesMissions: () => true,
  useMissions: () => ({ missions: mockMissions, read: async () => {} }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const mission = (state: Mission['state']): Mission => ({
  id: 'm1',
  goal: 'Ship the pricing page',
  criteria: [{ id: 'c1', text: 'Page is live' } as Mission['criteria'][number]],
  shares: [],
  state,
  startedAt: 0,
  asksFirst: [],
  updates: { whenBlocked: true, eachMilestone: false },
  events: [],
  verdicts: [],
  agents: [],
  asks: [],
  pausedBy: state === 'paused_cap' ? 'claude' : undefined,
});

function stateColor(text: RegExp) {
  return StyleSheet.flatten(screen.getByText(text).props.style).color;
}

describe('Missions line colour', () => {
  // Whichever theme the test renderer picks: amber is the warning role in both.
  const amber = [palettes.light.accentWarning, palettes.dark.accentWarning];
  const muted = [palettes.light.textMuted, palettes.dark.textMuted];

  it('says "Paused at its share" in neutral ink, never amber', async () => {
    mockMissions = [mission('paused_cap')];
    await render(<MissionsRow />);
    const color = stateColor(/Paused at its share/);
    expect(muted).toContain(color);
    expect(amber).not.toContain(color);
  });

  it('keeps amber for something to decide (ready for review)', async () => {
    mockMissions = [mission('ready')];
    await render(<MissionsRow />);
    expect(amber).toContain(stateColor(/·\s*0 of 1 met/));
  });
});
