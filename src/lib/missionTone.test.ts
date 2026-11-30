/** H-09 (Builder): a mission paused at its share is neutral on the desk, as on the phone. */
import { describe, expect, it } from 'vitest';
import type { Mission } from './missions';
import { missionDotTone, missionPillTone } from './missionTone';

const NOW = Date.UTC(2026, 10, 30, 12);
const mission = (state: Mission['state']) =>
  ({ state, heartbeatAt: NOW, events: [], agents: [] }) as unknown as Mission;

describe('a mission paused at its share is neutral', () => {
  it('its team-view pill is idle, not waiting (amber) or failed', () => {
    expect(missionPillTone(mission('paused_cap'))).toBe('idle');
  });

  it('its page dot is idle, not warn', () => {
    expect(missionDotTone(mission('paused_cap'), NOW)).toBe('idle');
  });

  it('blocked and ready still stand out; running is live', () => {
    expect(missionPillTone(mission('blocked'))).toBe('failed');
    expect(missionPillTone(mission('ready'))).toBe('waiting');
    expect(missionDotTone(mission('blocked'), NOW)).toBe('err');
    expect(missionDotTone(mission('running'), NOW)).toBe('live');
  });
});
