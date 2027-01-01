import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  CHAT_MIN,
  PANEL_DOCK_FIT,
  PANEL_DOCK_MIN,
  PANEL_WIDTH,
  PREVIEW_MAX,
  PREVIEW_MIN,
  PREVIEW_SHARE,
  agentColumns,
} from './agentColumns';
import { ACTIVITY_DOCK_MIN } from '../components/agents/AgentActivity';

const SIDEBAR = 240;
const at = (row: number, over: Partial<Parameters<typeof agentColumns>[0]> = {}) =>
  agentColumns({ row, sidebar: SIDEBAR, preview: true, panel: true, ...over });

describe('agentColumns', () => {
  it('the owner’s window (1383, preview and panel open): the panel is tucked, the chat whole', () => {
    // Before: the chat was a 15px sliver under a 400px panel.
    const c = at(1383);
    expect(c.panel).toBe('tucked');
    expect(c.preview).toBe(719);
    expect(c.chat).toBe(1383 - SIDEBAR - 719);
    expect(c.chat).toBeGreaterThanOrEqual(CHAT_MIN);
  });

  it('narrower, the preview gives width so the chat keeps its minimum', () => {
    const c = at(1180);
    expect(c.panel).toBe('tucked');
    expect(c.chat).toBe(CHAT_MIN);
    expect(c.preview).toBe(1180 - SIDEBAR - CHAT_MIN);
  });

  it('wide (1728): the panel still gives way first, and comes back beside when asked for', () => {
    const tucked = at(1728);
    expect(tucked).toMatchObject({ panel: 'tucked', preview: 899 });
    const asked = at(1728, { asked: true });
    expect(asked.panel).toBe('beside');
    expect(asked.preview).toBe(1728 - SIDEBAR - PANEL_DOCK_FIT);
    expect(asked.chat).toBe(PANEL_DOCK_FIT - PANEL_WIDTH);
    expect(asked.chat).toBeGreaterThanOrEqual(CHAT_MIN);
  });

  it('gives an explicitly opened panel the preview slot when three columns would overlap', () => {
    const c = at(1383, { asked: true });
    expect(c).toMatchObject({
      panel: 'beside',
      preview: 'tucked',
      chat: 1383 - SIDEBAR - PANEL_WIDTH,
    });
    expect(at(1383, { panel: false, asked: true }).preview).toBe(719);
    const edge = SIDEBAR + PANEL_DOCK_MIN + PREVIEW_MIN;
    expect(at(edge, { asked: true }).preview).toBe('tucked');
    expect(at(edge + 1, { asked: true })).toMatchObject({ preview: PREVIEW_MIN, panel: 'beside' });
  });

  it('never overlays activity on chat while the preview is beside it', () => {
    for (const sidebar of [0, 56, SIDEBAR, 360]) {
      for (let row = 800; row <= 2400; row += 5) {
        const c = at(row, { sidebar, asked: true });
        if (typeof c.preview !== 'number') continue;
        expect(c.panel).toBe('beside');
        expect(c.chat).toBeGreaterThanOrEqual(CHAT_MIN);
        expect(c.chat + PANEL_WIDTH + c.preview).toBe(row - sidebar);
      }
    }
  });

  it('room for everything: nothing gives way', () => {
    const c = at(2400);
    expect(c).toMatchObject({ panel: 'beside', preview: PREVIEW_MAX });
    expect(c.chat).toBeGreaterThanOrEqual(CHAT_MIN);
  });

  it('no room for both minimums: the preview covers the chat rather than squeeze it', () => {
    expect(at(SIDEBAR + CHAT_MIN + PREVIEW_MIN - 1).preview).toBe('cover');
    expect(at(SIDEBAR + CHAT_MIN + PREVIEW_MIN).preview).toBe(PREVIEW_MIN);
  });

  it('with no panel open the chat still never goes under its minimum beside a preview', () => {
    for (let row = 400; row <= 3200; row += 7) {
      for (const sidebar of [0, 56, SIDEBAR, 360]) {
        for (const panel of [false, true]) {
          const c = agentColumns({ row, sidebar, preview: true, panel });
          if (c.preview === 'cover') continue;
          expect(c.panel === 'over', `${row}/${sidebar}`).toBe(false);
          expect(c.chat, `${row}/${sidebar}`).toBeGreaterThanOrEqual(CHAT_MIN);
          expect(c.preview, `${row}/${sidebar}`).toBeGreaterThanOrEqual(PREVIEW_MIN);
          expect(c.dock + (c.preview as number)).toBe(row - sidebar);
        }
      }
    }
  });

  it('without a preview the panel is as it was: beside a wide dock, over a narrow one', () => {
    expect(at(1383, { preview: false })).toMatchObject({ panel: 'beside', preview: null });
    expect(at(1000, { preview: false })).toMatchObject({ panel: 'over', preview: null });
    expect(at(1000, { preview: false, panel: false }).panel).toBe('closed');
  });

  it('agrees with the stylesheets and the panel’s own threshold', () => {
    expect(PANEL_DOCK_MIN).toBe(ACTIVITY_DOCK_MIN);
    const preview = readFileSync('src/styles/features/agents-preview.css', 'utf8');
    expect(preview).toContain(`--agents-preview-width: ${PREVIEW_SHARE * 100}%`);
    expect(preview).toContain(`--agents-preview-min-width: ${PREVIEW_MIN}px`);
    expect(preview).toContain(`--agents-preview-max-width: ${PREVIEW_MAX}px`);
    expect(preview).toContain(`--agents-preview-chat-min-width: ${CHAT_MIN}px`);
    const panel = readFileSync('src/styles/features/agents-activity.css', 'utf8');
    expect(panel).toContain('--agents-activity-width: calc(var(--spacing-2xl) * 13.5)');
    expect(PANEL_WIDTH).toBe(32 * 13.5);
  });
});
