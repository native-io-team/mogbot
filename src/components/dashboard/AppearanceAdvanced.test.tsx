import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { AppearanceAdvanced } from './AppearanceAdvanced';

describe('Appearance → Advanced', () => {
  it('keeps the chat width folded until asked', () => {
    mockIPC(() => null);
    render(<AppearanceAdvanced />);
    expect(screen.queryByText('Chat width')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Advanced' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByText('Chat width')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Hide advanced' }).getAttribute('aria-expanded')
    ).toBe('true');
  });

  it('is under Advanced in the settings page, not up front in Look', () => {
    const src = readFileSync('src/components/dashboard/SettingsModal.tsx', 'utf8');
    expect(src).toContain('<AppearanceAdvanced />');
    expect(src).not.toContain('<ChatWidthSetting />');
  });
});

describe('chat width styles', () => {
  const chat = readFileSync('src/styles/features/agents-chat.css', 'utf8');
  const agents = readFileSync('src/styles/features/agents.css', 'utf8');

  it('never takes a bubble or its colour away at a wider width', () => {
    expect(chat).not.toMatch(/data-chat-width[^{]*agent-bubble/);
  });

  it('uses tokens for the widths, with narrow (720px) the default', () => {
    expect(agents).toMatch(/--agents-chat-width: 720px;/);
    expect(agents).toMatch(
      /\[data-chat-width='medium'\]\s*\{\s*--agents-chat-width: var\(--agents-chat-width-medium\)/
    );
    expect(agents).toMatch(
      /\[data-chat-width='wide'\]\s*\{\s*--agents-chat-width: var\(--agents-chat-width-wide\)/
    );
    expect(agents.match(/1060px/g)).toHaveLength(1);
    expect(agents.match(/1400px/g)).toHaveLength(1);
  });
});

describe('next-message suggestions setting', () => {
  it('is off by default, sits in the Advanced fold, and saves when switched', async () => {
    const calls: unknown[] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      return cmd === 'get_composer_suggestions' ? false : null;
    });
    render(<AppearanceAdvanced />);
    expect(screen.queryByText('Suggest what to say next')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    const toggle = screen.getByRole('switch', { name: 'Suggest what to say next' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await Promise.resolve();
    expect(calls).toContainEqual(['set_composer_suggestions', { enabled: true }]);
  });
});
