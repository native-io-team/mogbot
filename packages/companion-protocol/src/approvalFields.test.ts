import { describe, expect, it } from 'vitest';
import { approvalFields, isBrowserTool } from './approvalFields';

const labels = (rows: [string, string][] | null) => (rows ?? []).map(([l]) => l);

describe('approvalFields', () => {
  it('a browser click shows the control and the page, never its ref or tab id', () => {
    // The owner's card, 18 Dec 2026: rows "Ref ref_2" and "Tab 686937655".
    const rows = approvalFields(
      'mcp__user_chrome__click',
      { ref: 'ref_2', tab: 686937655 },
      'Control: button "F Pay 75 RSD"\nPage: localhost/checkout'
    );
    expect(rows).toEqual([
      ['Control', 'button "F Pay 75 RSD"'],
      ['Page', 'localhost/checkout'],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/ref_2|686937655/);
  });

  it('every browser server is read the same way', () => {
    for (const tool of [
      'mcp__claude-in-chrome__computer',
      'mcp__browser__click',
      'mcp__user_chrome__click',
    ]) {
      expect(isBrowserTool(tool)).toBe(true);
      const rows = approvalFields(
        tool,
        { ref: 'ref_7', tabId: 12, frameId: 3, tab_id: 12, frame: 'f1' },
        'Control: button "Send"\nIn: Contact us\nPage: example.com/contact'
      );
      expect(labels(rows)).toEqual(['Control', 'In', 'Page']);
    }
    expect(isBrowserTool('mcp__gmail__send_message')).toBe(false);
    expect(isBrowserTool(undefined)).toBe(false);
  });

  it('keeps what a person can judge: the text typed, an address, a file, the engine’s reason apart', () => {
    const rows = approvalFields(
      'mcp__browser__type',
      { ref: 'ref_4', tab: 9, text: 'Hello Dana', enter: true },
      'Control: textbox "Message"\nPage: mail.example.com/compose\n\nIt needs to send the reply.'
    );
    expect(rows).toEqual([
      ['Control', 'textbox "Message"'],
      ['Page', 'mail.example.com/compose'],
      ['Text', 'Hello Dana'],
      ['Enter', 'true'],
    ]);
    expect(
      approvalFields('mcp__user_chrome__navigate', { url: 'https://example.com/a', tab: 3 }, '')
    ).toEqual([['Url', 'https://example.com/a']]);
  });

  it('a position shows only when the Mac said nothing about what is there', () => {
    const named = approvalFields(
      'mcp__user_chrome__click',
      { x: 765, y: 329, tab: 1 },
      'Under the click: cell "Soybeans"\nPage: app.example/fields/12'
    );
    expect(labels(named)).toEqual(['Under the click', 'Page']);
    const bare = approvalFields(
      'mcp__user_chrome__click',
      { x: 40, y: 40, tab: 1 },
      'At: 40, 40 on the page\nPage: app.example/fields/12'
    );
    expect(bare).toEqual([
      ['At', '40, 40 on the page'],
      ['Page', 'app.example/fields/12'],
    ]);
    // An older Mac's detail says nothing readable: the position is not dropped.
    expect(labels(approvalFields('mcp__user_chrome__click', { x: 40, y: 40, tab: 1 }, ''))).toEqual(
      ['X', 'Y']
    );
  });

  it('nothing but ids and no words from the Mac: no rows, so the card falls back to its summary', () => {
    expect(
      approvalFields('mcp__user_chrome__click', { ref: 'ref_2', tab: 5 }, undefined)
    ).toBeNull();
  });

  it('a connector’s input is unchanged: every field, in full', () => {
    expect(
      approvalFields('mcp__gmail__send_message', { to: 'dana@acme.com', thread_id: 't1', ref: 'x' })
    ).toEqual([
      ['To', 'dana@acme.com'],
      ['Thread id', 't1'],
      ['Ref', 'x'],
    ]);
    expect(approvalFields('Bash', { command: 'ls' })).toBeNull();
  });
});
