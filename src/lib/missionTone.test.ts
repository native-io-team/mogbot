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

// Builder (H-09): the paused-at-share banner's outline is neutral too; only
// blocked keeps a coloured outline (red). Read from disk: jsdom has no CSS.
const fsModule = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const missionCss = readFileSync('src/styles/features/agents-mission.css', 'utf8');

describe("the mission banner's outline", () => {
  const rules = [...missionCss.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => ({
    sel: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(),
    body: m[2],
  }));
  const bannerRules = rules.filter((r) => /^\.mission__banner(\[|$)/.test(r.sel));

  it('the banner itself (paused at its share) is neutral, never warning', () => {
    const base = bannerRules
      .filter((r) => r.sel === '.mission__banner')
      .map((r) => r.body)
      .join('\n');
    expect(base).toMatch(/border:[^;]*var\(--border-default\)/);
    for (const r of bannerRules) expect(r.body).not.toMatch(/warning/);
  });

  it('only blocked (red) colours it', () => {
    expect([...new Set(bannerRules.map((r) => r.sel))]).toEqual([
      '.mission__banner',
      ".mission__banner[data-tone='red']",
    ]);
  });
});

// Builder (H-09): being over the share is a choice too. Its words are ink and
// what went past the marker is the bar's secondary fill, never amber.
describe('a share that went over', () => {
  const body = (sel: string) =>
    [...missionCss.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim() === sel)
      .map((m) => m[2])
      .join('\n');

  it('its line ("· over") is ink', () => {
    const words = body('.mission__eng[data-over] .mission__eng-row span');
    expect(words).toMatch(/color:\s*var\(--text-primary\)/);
    expect(words).not.toMatch(/warning/);
  });

  it('the sliver past the marker is the secondary fill', () => {
    const sliver = body('.mission__over');
    expect(sliver).toMatch(/background:\s*var\(--text-secondary\)/);
    expect(sliver).not.toMatch(/warning/);
  });
});
