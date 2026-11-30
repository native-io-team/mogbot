/**
 * How a mission's state is coloured on the desk (H-09, Builder's ruling).
 * Amber is only for needs-you. Paused at its share is a choice the user can
 * leave (it goes on at the refill), not a fault, so it is neutral, as on the
 * phone; its banner keeps Add 10% and Finish with the other engine.
 */
import type { StatusTone } from './agents';
import { isAsleep, type Mission } from './missions';

/** The Agents team view's pill for a mission: only blocked and ready wear one in colour. */
export function missionPillTone(m: Pick<Mission, 'state'>): StatusTone | null {
  switch (m.state) {
    case 'blocked':
      return 'failed';
    case 'ready':
      return 'waiting';
    case 'paused_cap':
      return 'idle';
    default:
      return null;
  }
}

/** The mission page's dot beside "Mission · Day N · <state>". */
export type MissionDotTone = 'live' | 'err' | 'idle';

export function missionDotTone(m: Mission, now: number): MissionDotTone {
  if (isAsleep(m, now)) return 'idle';
  switch (m.state) {
    case 'blocked':
      return 'err';
    case 'running':
    case 'starting':
      return 'live';
    default:
      return 'idle';
  }
}
