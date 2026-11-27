/**
 * OSC 8 hyperlinks (Claude Code prints many links that way) open in the
 * browser with no dialog, in every terminal (issue #82).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { openUrl } from '@tauri-apps/plugin-opener';
import { oscLinkHandler } from './terminalLinks';
import {
  createTerminalOptions,
  type TerminalThemeVariant,
} from '../components/terminal/terminalTheme';

const click = new MouseEvent('click');
const range = { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } };

describe('OSC 8 hyperlinks', () => {
  beforeEach(() => vi.mocked(openUrl).mockClear());

  it('open a web link in the browser, with no confirm dialog', () => {
    const confirm = vi.spyOn(window, 'confirm');
    const open = vi.spyOn(window, 'open');
    oscLinkHandler.activate(click, 'https://example.com/a?b=1', range);
    oscLinkHandler.activate(click, 'HTTP://localhost:3000', range);
    expect(vi.mocked(openUrl).mock.calls).toEqual([
      ['https://example.com/a?b=1'],
      ['HTTP://localhost:3000'],
    ]);
    expect(confirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('open nothing that is not a web link', () => {
    for (const uri of [
      'file:///Applications/Calculator.app',
      'javascript:alert(1)',
      'mailto:a@b.c',
      'x',
    ])
      oscLinkHandler.activate(click, uri, range);
    expect(openUrl).not.toHaveBeenCalled();
    expect(oscLinkHandler.allowNonHttpProtocols).toBe(false);
  });

  it('show where they go while the pointer is on them, and only then', () => {
    const at = new MouseEvent('mousemove', { clientX: 40, clientY: 60 });
    const tip = () => document.querySelectorAll('[data-terminal-link]');
    oscLinkHandler.hover?.(at, 'https://example.com/real-place', range);
    expect(tip()).toHaveLength(1);
    expect(tip()[0].textContent).toBe('https://example.com/real-place');
    expect(tip()[0].getAttribute('role')).toBe('tooltip');
    oscLinkHandler.hover?.(at, 'https://example.com/other', range);
    expect(tip()).toHaveLength(1);
    oscLinkHandler.leave?.(at, 'https://example.com/other', range);
    expect(tip()).toHaveLength(0);
    oscLinkHandler.hover?.(at, 'https://example.com/a', range);
    oscLinkHandler.activate(click, 'https://example.com/a', range);
    expect(tip()).toHaveLength(0);
  });

  it('are handled the same in every kind of terminal', () => {
    const variants: TerminalThemeVariant[] = [
      'normal',
      'onboarding',
      'build',
      'logs',
      'connection',
    ];
    for (const v of variants) expect(createTerminalOptions(v).linkHandler, v).toBe(oscLinkHandler);
  });

  it('every terminal in the app is built from createTerminalOptions', () => {
    const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const built = Object.entries(sources).flatMap(([file, text]) =>
      [...text.matchAll(/new (?:XTerm|Terminal)\(([^)]{0,80})/g)].map((m) => [file, m[1]] as const)
    );
    expect(built.length).toBeGreaterThanOrEqual(5);
    for (const [f, args] of built)
      expect(args, f).toMatch(/^(?:\{\s*\.\.\.)?createTerminalOptions\(/);
  });
});
