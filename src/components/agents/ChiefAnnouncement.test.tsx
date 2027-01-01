/**
 * Our one-time note in the Chief's chat: shown once, put away by either answer,
 * back from ⌘K; never a dead feedback button.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ModalProvider, useModal } from '../../contexts/ModalContext';
import type { AgentMessage } from '../../lib/agents';

const requestAgentsIntent = vi.hoisted(() => vi.fn());
vi.mock('../../commands/useAgentsCommands', () => ({ requestAgentsIntent }));

import { announcementShows, ChiefAnnouncement, typedByUser } from './ChiefAnnouncement';
import {
  ANNOUNCEMENT,
  announcementAnsweredThisLaunch,
  announcementKey,
  feedbackRoute,
  showAnnouncementAgain,
  type FeedbackRoute,
} from '../../lib/announcements';
import { composerDraft, setComposerDraft } from '../../lib/composerDraft';

const KEY = announcementKey(ANNOUNCEMENT.id);

function BugReportOpen() {
  return useModal('bugReport').isOpen ? <div data-testid="bug-report-open" /> : null;
}

const CHIEF = 'chief';

const renderCard = (feedback: FeedbackRoute = 'form') =>
  render(
    <ModalProvider>
      <ChiefAnnouncement chiefId={CHIEF} feedback={feedback} />
      <BugReportOpen />
    </ModalProvider>
  );

const msg = (kind: AgentMessage['kind'], text: string): AgentMessage => ({
  id: text,
  agentId: 'chief',
  ts: 0,
  kind,
  text,
});

describe('typedByUser', () => {
  it('needs something the user typed, not the greeting or a first-run pick', () => {
    expect(typedByUser([])).toBe(false);
    expect(typedByUser([msg('agent', 'greeting')])).toBe(false);
    expect(typedByUser([msg('agent', 'greeting'), msg('user', 'I’m starting fresh')])).toBe(false);
    expect(typedByUser([msg('user', 'ChatGPT')])).toBe(false);
    expect(typedByUser([msg('agent', 'greeting'), msg('user', 'Build me a site')])).toBe(true);
  });
});

describe('the announcement data', () => {
  it('keeps to a title, at most three lines and two buttons', () => {
    expect(ANNOUNCEMENT.lines.length).toBeLessThanOrEqual(3);
    expect(Object.keys(ANNOUNCEMENT.buttons)).toEqual(['ok', 'feedback']);
    expect(ANNOUNCEMENT.title).toBe('What changed with your agents');
    expect(ANNOUNCEMENT.buttons).toEqual({ ok: 'Got it', feedback: 'Send feedback' });
    expect(ANNOUNCEMENT.lines.join(' ')).toContain('Old to-dos won’t restart automatically');
    // No "plain" left in what it says.
    for (const w of [ANNOUNCEMENT.title, ...ANNOUNCEMENT.lines]) expect(w).not.toMatch(/plain/i);
    // No em dashes in the copy.
    const words = [
      ANNOUNCEMENT.title,
      ...ANNOUNCEMENT.lines,
      ...Object.values(ANNOUNCEMENT.buttons),
    ];
    for (const w of words) expect(w).not.toContain('—');
  });
});

describe('feedbackRoute', () => {
  it('the form with an issue repo, else the Chief with a report endpoint, else nothing', () => {
    expect(feedbackRoute({ issueRepo: 'o/r', errorReports: 'https://x' })).toBe('form');
    expect(feedbackRoute({ issueRepo: 'o/r', errorReports: null })).toBe('form');
    expect(feedbackRoute({ issueRepo: null, errorReports: 'https://x' })).toBe('chief');
    expect(feedbackRoute({ issueRepo: null, errorReports: null })).toBe(null);
  });

  it('the starter line speaks the words report_problem is described with', () => {
    // Not "the team": to the Chief, its team is the agents it runs.
    const starter = ANNOUNCEMENT.feedbackStarter;
    expect(starter).not.toMatch(/team/i);
    expect(starter.endsWith(': ')).toBe(true);
    const tools = readFileSync(resolve('src-tauri/src/agents/settings_tools.rs'), 'utf8');
    const def = tools.slice(tools.indexOf('name: "report_problem"'));
    const description = def.slice(0, def.indexOf('schema:'));
    expect(description).toContain('to the people who make it');
    expect(description).toContain('report this');
    expect(starter).toMatch(/^Report this problem to the people who make the app/);
  });
});

describe('ChiefAnnouncement', () => {
  beforeEach(() => {
    localStorage.clear();
    requestAgentsIntent.mockReset();
    setComposerDraft(CHIEF, '');
  });

  it('shows the title, the lines and the buttons, the main one neutral', () => {
    renderCard();
    expect(screen.getByText(ANNOUNCEMENT.title)).toBeInTheDocument();
    for (const line of ANNOUNCEMENT.lines) expect(screen.getByText(line)).toBeInTheDocument();
    const main = screen.getByRole('button', { name: 'Got it' });
    expect(main.className).toContain('strong');
    expect(main.className).not.toContain('primary');
    expect(screen.getByRole('button', { name: 'Send feedback' })).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('Send feedback opens the bug report form (a build with an issue repo) and counts as answered', () => {
    renderCard('form');
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(screen.getByTestId('bug-report-open')).toBeInTheDocument();
    expect(screen.queryByTestId('chief-announcement')).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBe('feedback');
  });

  it('Got it puts it away for good without doing anything else', () => {
    const { unmount } = renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('chief-announcement')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bug-report-open')).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBe('ok');
    unmount();
    renderCard();
    expect(screen.queryByTestId('chief-announcement')).not.toBeInTheDocument();
    // The phone offer doesn't follow straight on.
    expect(announcementAnsweredThisLaunch()).toBe(true);
  });

  it('with no issue repo but a report endpoint, Send feedback stages the Chief’s line, never sends it', () => {
    renderCard('chief');
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(composerDraft(CHIEF)).toBe(ANNOUNCEMENT.feedbackStarter);
    expect(requestAgentsIntent).toHaveBeenCalledWith({ kind: 'open', agentId: CHIEF });
    expect(screen.queryByTestId('bug-report-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chief-announcement')).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBe('feedback');
  });

  it('keeps what the user had already typed, the line after it', () => {
    setComposerDraft(CHIEF, 'half a thought');
    renderCard('chief');
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
    expect(composerDraft(CHIEF)).toBe(`half a thought\n${ANNOUNCEMENT.feedbackStarter}`);
  });

  it('has no feedback button when this build has nowhere to send it', () => {
    renderCard(null);
    expect(screen.queryByRole('button', { name: 'Send feedback' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Got it' })).toBeInTheDocument();
  });

  it('⌘K’s “What changed with agents” brings it back', () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByTestId('chief-announcement')).not.toBeInTheDocument();
    act(() => showAnnouncementAgain(ANNOUNCEMENT.id));
    expect(screen.getByTestId('chief-announcement')).toBeInTheDocument();
  });
});

describe('where it shows', () => {
  const typed = [msg('agent', 'greeting'), msg('user', 'Build me a site')];
  const base = {
    isMain: true,
    engineReady: true,
    pending: true,
    busy: false,
    importTalking: false,
    importChoice: 'declined',
    messages: typed,
  };

  it('in the Chief’s chat once the user has typed, until it is answered', () => {
    expect(announcementShows(base)).toBe(true);
    expect(announcementShows({ ...base, pending: false })).toBe(false);
    expect(announcementShows({ ...base, isMain: false })).toBe(false);
    expect(announcementShows({ ...base, engineReady: false })).toBe(false);
  });

  it('not for someone brand new: the greeting alone, or only a first-run pick', () => {
    expect(announcementShows({ ...base, messages: [msg('agent', 'greeting')] })).toBe(false);
    expect(
      announcementShows({
        ...base,
        messages: [msg('agent', 'greeting'), msg('user', 'I’m starting fresh')],
      })
    ).toBe(false);
  });

  it('never while a turn runs or the import question is open', () => {
    expect(announcementShows({ ...base, busy: true })).toBe(false);
    expect(announcementShows({ ...base, importChoice: 'undecided' })).toBe(false);
    expect(announcementShows({ ...base, importChoice: 'bringing' })).toBe(false);
    expect(announcementShows({ ...base, importTalking: true })).toBe(false);
  });

  it('goes ahead of the phone offer: AgentChat holds the offer while it is pending', () => {
    const chat = readFileSync(resolve('src/components/agents/AgentChat.tsx'), 'utf8');
    const from = chat.slice(chat.indexOf('{announcing && <ChiefAnnouncement'));
    expect(from.indexOf('!announcementPending')).toBeGreaterThan(-1);
    expect(from.indexOf('!announcementPending')).toBeLessThan(from.indexOf('<ChiefPhoneOffer'));
    expect(from.indexOf('!announcementAnsweredThisLaunch()')).toBeGreaterThan(-1);
    expect(from.indexOf('!announcementAnsweredThisLaunch()')).toBeLessThan(
      from.indexOf('<ChiefPhoneOffer')
    );
  });
});

it('the harness quiets it under the same key it is stored at', () => {
  const harness = readFileSync(resolve('src/harness/resetStorage.ts'), 'utf8');
  expect(harness).toContain(`'${KEY}'`);
});
