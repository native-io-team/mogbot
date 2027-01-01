/**
 * Every System Settings link the app opens is allowed by the opener's scope
 * (#121): `opener:default` takes only web, mail and phone links, and a link
 * outside the scope is refused ("Not allowed to open url …") with nothing on
 * screen.
 */
import { describe, expect, it, vi } from 'vitest';
import capability from '../../src-tauri/capabilities/default.json';

interface Scoped {
  identifier: string;
  allow?: { url?: string }[];
}

function allowedUrlPatterns(): string[] {
  return (capability.permissions as (string | Scoped)[])
    .filter((p): p is Scoped => typeof p === 'object' && p.identifier === 'opener:allow-open-url')
    .flatMap((p) => p.allow ?? [])
    .map((a) => a.url ?? '')
    .filter(Boolean);
}

/** The opener's glob: `*` matches anything. */
const matches = (pattern: string, url: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(url);

const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

function settingsLinksInSource(): string[] {
  const found = new Set<string>();
  for (const text of Object.values(sources)) {
    for (const m of text.matchAll(/'(x-apple\.systempreferences:[^']*)'/g)) found.add(m[1]);
  }
  return [...found];
}

describe('System Settings links (#121)', () => {
  it('every one the app opens is inside the opener scope', () => {
    const links = settingsLinksInSource();
    expect(links).toContain('x-apple.systempreferences:com.apple.Keyboard-Settings.extension');
    const patterns = allowedUrlPatterns();
    expect(links.filter((url) => !patterns.some((p) => matches(p, url)))).toEqual([]);
  });

  it('the scope opens only System Settings, nothing broader', () => {
    expect(allowedUrlPatterns()).toEqual(['x-apple.systempreferences:*']);
  });

  it('a refused link is logged, never an unhandled rejection', async () => {
    vi.resetModules();
    vi.doMock('@tauri-apps/plugin-opener', () => ({
      openUrl: vi.fn(() => Promise.reject(new Error('Not allowed to open url'))),
    }));
    const { openPrivacySettings } = await import('./dictation');
    await expect(
      openPrivacySettings('x-apple.systempreferences:com.apple.Keyboard-Settings.extension')
    ).resolves.toBeUndefined();
    vi.doUnmock('@tauri-apps/plugin-opener');
  });
});
