import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ComposerRevising, ResultCardView, ResultChatProvider, RevisesBar } from './AgentResult';
import { AgentProjectsProvider, ChangeCard } from './AgentProject';
import { AgentPreviewProvider, useAgentPreviewRequest } from './AgentPreviewContext';
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../contexts/ToastContext')>()),
  useOptionalToast: () => ({ showToast: toast }),
}));

import {
  beforeAfter,
  CHECKED_HEADING,
  changesLine,
  itemName,
  listedItems,
  newestResults,
  retryExtras,
  REVEALED_INSTEAD,
  sendAgentMessage,
  type Agent,
  type AgentMessage,
  type ResultCard,
} from '../../lib/agents';

const agent = {
  id: 'fin',
  name: 'Finance',
  home: '/h/fin',
  status: { state: 'idle', activity: null, since: null },
} as Agent;

const PDF = {
  name: 'oct.pdf',
  path: 'attachments/r1/oct.pdf',
  mime: 'application/pdf',
  size: 2048,
};
const BEFORE = { name: 'b.png', path: 'attachments/r1/b.png', mime: 'image/png', size: 9 };
const AFTER = { name: 'a.png', path: 'attachments/r1/a.png', mime: 'image/png', size: 9 };

const V1: ResultCard = {
  id: 'res-1',
  version: 1,
  title: 'October summary',
  summary: 'Every invoice on one page.',
  items: [
    { kind: 'file', file: PDF, label: 'Summary' },
    { kind: 'link', url: 'https://docs.example.com/sheet', label: 'Source sheet' },
  ],
  checked: ['Totals match the bank'],
  notVerified: ['EUR rate is today’s'],
};

const message = (card: ResultCard, id = 'r1'): AgentMessage => ({
  id,
  agentId: 'fin',
  ts: 1,
  kind: 'agent',
  text: card.summary,
  attachments: [PDF],
  result: card,
});

afterEach(() => {
  clearMocks();
  toast.mockReset();
});

describe('the result card', () => {
  it('a site comes back with Preview, which opens its project only when pressed', () => {
    const site: ResultCard = { ...V1, title: 'Bakery site', project: '/p/bakery-site' };
    const onPreview = vi.fn();
    const { rerender } = render(
      <ResultCardView
        message={message(site)}
        card={site}
        agent={agent}
        newest
        onPreview={onPreview}
      />
    );
    expect(onPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open preview' }));
    expect(onPreview).toHaveBeenCalledWith('/p/bakery-site');
    // No project on the card: no Preview.
    rerender(
      <ResultCardView message={message(V1)} card={V1} agent={agent} newest onPreview={onPreview} />
    );
    expect(screen.queryByRole('button', { name: 'Open preview' })).toBeNull();
  });

  it('beside the preview pane it offers the browser too; without the pane it doesn’t', () => {
    const site: ResultCard = { ...V1, title: 'Bakery site', project: '/p/bakery-site' };
    function Asked() {
      const request = useAgentPreviewRequest();
      return <output data-testid="asked">{request ? JSON.stringify(request) : ''}</output>;
    }
    const { unmount } = render(
      <AgentPreviewProvider>
        <ResultCardView message={message(site)} card={site} agent={agent} newest />
        <Asked />
      </AgentPreviewProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }));
    // The pane opens on this card and is told to open its real address: no
    // address is made up here, and nothing is opened from the card itself.
    expect(JSON.parse(screen.getByTestId('asked').textContent!)).toMatchObject({
      messageId: message(site).id,
      inBrowser: true,
    });
    expect(openUrl).not.toHaveBeenCalled();
    unmount();
    render(
      <ResultCardView
        message={message(site)}
        card={site}
        agent={agent}
        newest
        onPreview={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Open preview' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull();
  });

  it('shows the work first, then what it checked and what it didn’t, together', () => {
    const ask = vi.fn();
    render(
      <ResultCardView message={message(V1)} card={V1} agent={agent} newest onAskForChanges={ask} />
    );
    const card = screen.getByRole('article', { name: 'Result: October summary' });
    expect(within(card).getByText('Every invoice on one page.')).toBeTruthy();
    const unverified = within(card).getByRole('group', { name: 'Not verified' });
    expect(unverified.textContent).toContain('EUR rate is today’s');
    // The work first; the checks after it, side by side in one block.
    const order = [
      ...card.querySelectorAll(
        '.agent-result__items, .agent-result__checked, .agent-result__unverified'
      ),
    ].map((el) => el.className);
    expect(order[0]).toContain('items');
    expect(order.slice(1).every((c) => /checked|unverified/.test(c))).toBe(true);
    expect(unverified.parentElement?.className).toContain('agent-result__checks');
    // The agent's claim, attributed, with a plain bullet: never a tick that
    // reads as the app having verified it.
    const checked = within(card).getByRole('group', { name: 'It says it checked' });
    expect(checked.textContent).toContain('Totals match the bank');
    expect(within(checked).getByRole('heading').textContent).toBe('It says it checked');
    expect(checked.querySelector('svg')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Checked' })).toBeNull();
    expect(screen.queryByText(/v1/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Ask for changes/ }));
    expect(ask).toHaveBeenCalledWith({ id: 'res-1', version: 1, title: 'October summary' });
  });

  it('never invents a list the agent didn’t give', () => {
    const bare: ResultCard = { id: 'r', version: 1, title: 'Brief', summary: 'S' };
    render(<ResultCardView message={message(bare)} card={bare} agent={agent} newest />);
    expect(screen.queryByRole('group', { name: 'Not verified' })).toBeNull();
    expect(screen.queryByRole('group', { name: CHECKED_HEADING })).toBeNull();
    expect(screen.queryByRole('list', { name: 'What it made' })).toBeNull();
    // No handler, no Ask for changes.
    expect(screen.queryByRole('button', { name: /Ask for changes/ })).toBeNull();
  });

  it('opens files in their app and links in the browser', async () => {
    const calls: [string, unknown][] = [];
    mockIPC((cmd, args) => {
      calls.push([cmd, args]);
      return null;
    });
    render(<ResultCardView message={message(V1)} card={V1} agent={agent} newest />);
    fireEvent.click(screen.getByTitle('Open oct.pdf'));
    fireEvent.click(screen.getByTitle('Open https://docs.example.com/sheet'));
    await vi.waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual([
      'agents_open_attachment',
      { agentId: 'fin', path: 'attachments/r1/oct.pdf', reveal: false },
    ]);
    await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith('https://docs.example.com/sheet'));
  });

  it('says so when Open could only show the file in Finder', async () => {
    mockIPC((cmd) => (cmd === 'agents_open_attachment' ? 'reveal' : null));
    render(<ResultCardView message={message(V1)} card={V1} agent={agent} newest />);
    fireEvent.click(screen.getByTitle('Open oct.pdf'));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(REVEALED_INSTEAD, 'info'));
    expect(REVEALED_INSTEAD).toBe('Shown in Finder — this kind of file isn’t opened directly');
  });

  it('opens quietly when it did open', async () => {
    mockIPC((cmd) => (cmd === 'agents_open_attachment' ? 'open' : null));
    render(<ResultCardView message={message(V1)} card={V1} agent={agent} newest />);
    fireEvent.click(screen.getByTitle('Open oct.pdf'));
    await new Promise((r) => setTimeout(r, 0));
    expect(toast).not.toHaveBeenCalled();
  });

  it('keeps every line and link, repeats included', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const card: ResultCard = {
      ...V1,
      items: [
        { kind: 'link', url: 'https://a.com/x', label: 'One' },
        { kind: 'link', url: 'https://a.com/x', label: 'Two' },
      ],
      checked: ['Built', 'Built'],
      notVerified: ['Rate', 'Rate'],
    };
    render(<ResultCardView message={message(card)} card={card} agent={agent} newest />);
    expect(screen.getAllByText('Built')).toHaveLength(2);
    expect(screen.getAllByText('Rate')).toHaveLength(2);
    expect(screen.getByText('One')).toBeTruthy();
    expect(screen.getByText('Two')).toBeTruthy();
    const keyWarnings = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
    expect(keyWarnings).toEqual([]);
    errors.mockRestore();
  });

  it('shows a before and after side by side', () => {
    const card: ResultCard = {
      ...V1,
      items: [
        { kind: 'file', file: BEFORE, role: 'before' },
        { kind: 'file', file: AFTER, role: 'after' },
      ],
    };
    render(<ResultCardView message={message(card)} card={card} agent={agent} newest />);
    const pair = screen.getByLabelText('Before and after');
    expect(within(pair).getByText('Before')).toBeTruthy();
    expect(within(pair).getByText('After')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'What it made' })).toBeNull();
  });

  it('folds an older version to a line, and opens it on request', () => {
    const v2: ResultCard = { ...V1, version: 2, changes: 'Used the invoice-date rate' };
    const { rerender } = render(
      <ResultCardView message={message(V1)} card={V1} agent={agent} newest={false} />
    );
    expect(screen.getByText('October summary · v1 · earlier version')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /earlier version/ }));
    expect(screen.getByRole('article')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Ask for changes/ })).toBeNull();
    rerender(
      <ResultCardView
        message={message(v2, 'r2')}
        card={v2}
        agent={agent}
        newest
        onAskForChanges={vi.fn()}
      />
    );
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.getByText('Changes since v1')).toBeTruthy();
    expect(screen.getByText('Used the invoice-date rate')).toBeTruthy();
  });
});

describe('the redesigned card', () => {
  const V2: ResultCard = {
    ...V1,
    version: 2,
    summary: 'Rates fixed.',
    changes: 'Invoice-date rates',
  };

  it('says its state in a pill, never that it was verified', () => {
    const { rerender } = render(
      <ResultCardView message={message(V1)} card={V1} agent={agent} newest />
    );
    expect(screen.getByText('Finished')).toBeTruthy();
    const partway = { ...V1, checkpoint: true };
    rerender(<ResultCardView message={message(partway)} card={partway} agent={agent} newest />);
    expect(screen.getByText('Partway through')).toBeTruthy();
    expect(screen.queryByText(/verified/i, { selector: '.status-pill__label' })).toBeNull();
  });

  it('switches between versions in place, for reading', () => {
    render(
      <ResultChatProvider value={{ versionsOf: () => [V1, V2] }}>
        <ResultCardView
          message={message(V2, 'r2')}
          card={V2}
          agent={agent}
          newest
          onAskForChanges={vi.fn()}
        />
      </ResultChatProvider>
    );
    const versions = screen.getByRole('group', { name: 'Version' });
    expect(screen.getByText('Rates fixed.')).toBeTruthy();
    fireEvent.click(within(versions).getByRole('button', { name: 'v1' }));
    expect(screen.getByText('Every invoice on one page.')).toBeTruthy();
    expect(screen.getByText(/Reading v1, an earlier version/)).toBeTruthy();
    // Ask for changes still revises the newest version.
    fireEvent.click(screen.getByRole('button', { name: 'Back to v2' }));
    expect(screen.getByText('Rates fixed.')).toBeTruthy();
  });

  it('asks for changes in the card when the chat can send it', () => {
    const send = vi.fn();
    const composer = vi.fn();
    render(
      <ResultChatProvider value={{ versionsOf: () => undefined, sendChanges: send }}>
        <ResultCardView
          message={message(V1)}
          card={V1}
          agent={agent}
          newest
          onAskForChanges={composer}
        />
      </ResultChatProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Ask for changes/ }));
    const form = screen.getByRole('form', { name: 'Changes to October summary · v1' });
    const field = within(form).getByRole('textbox');
    // Nothing to send yet.
    expect(within(form).getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    fireEvent.change(field, { target: { value: 'Use the invoice date' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(send).toHaveBeenCalledWith(
      { id: 'res-1', version: 1, title: 'October summary' },
      'Use the invoice date'
    );
    expect(composer).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('Escape puts the field away without sending', () => {
    const send = vi.fn();
    render(
      <ResultChatProvider value={{ versionsOf: () => undefined, sendChanges: send }}>
        <ResultCardView
          message={message(V1)}
          card={V1}
          agent={agent}
          newest
          onAskForChanges={vi.fn()}
        />
      </ResultChatProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Ask for changes/ }));
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('form')).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Ask for changes/ })).toBeTruthy();
  });

  it('gives a link a copy button and its host, a file its type and size', () => {
    render(<ResultCardView message={message(V1)} card={V1} agent={agent} newest />);
    const list = screen.getByRole('list', { name: 'What it made' });
    expect(within(list).getByText('PDF · 2 KB')).toBeTruthy();
    expect(within(list).getByText('docs.example.com')).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Copy link to Source sheet' })).toBeTruthy();
    // Files are opened, not copied.
    expect(within(list).getAllByRole('button', { name: /Copy link/ })).toHaveLength(1);
  });

  it('shows other pictures as a gallery, not as rows', () => {
    const card: ResultCard = {
      ...V1,
      items: [
        { kind: 'file', file: BEFORE, label: 'Hero' },
        { kind: 'file', file: AFTER, label: 'Footer' },
        { kind: 'file', file: PDF },
      ],
    };
    render(<ResultCardView message={message(card)} card={card} agent={agent} newest />);
    const gallery = screen.getByRole('list', { name: '2 pictures' });
    expect(within(gallery).getByRole('button', { name: /View Hero/ })).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'What it made' })).queryByText('Hero')
    ).toBeNull();
  });
});

describe('a project copy’s card carrying the result', () => {
  it('is one card, with Keep and Ask for changes together', () => {
    const copy = { id: 'copy-1', path: '/w/copy', branch: 'fin/x' };
    const owner = {
      ...agent,
      project: '/p/site',
      copy: { ...copy, project: '/p/site', base: 'b', createdAt: 1, deps: false },
    } as Agent;
    const changes: AgentMessage = {
      ...message(V1),
      kind: 'changes',
      changes: {
        project: '/p/site',
        from: 'a',
        to: 'b',
        files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0 }],
        fileCount: 1,
        added: 1,
        removed: 0,
        copy,
      },
    };
    const ask = vi.fn();
    render(
      <AgentProjectsProvider onOpenProject={vi.fn()}>
        <ChangeCard
          message={changes}
          agent={owner}
          live
          owner={owner}
          newestResult
          onAskForChanges={ask}
        />
      </AgentProjectsProvider>
    );
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Keep changes' })).toBeTruthy();
    const asks = screen.getAllByRole('button', { name: /Ask for changes/ });
    expect(asks).toHaveLength(1);
    fireEvent.click(asks[0]);
    expect(ask).toHaveBeenCalledWith({ id: 'res-1', version: 1, title: 'October summary' });
    // The diff stat sits by the footer's title.
    expect(screen.getByLabelText('Lines changed').textContent).toBe('+1');
  });

  it('opens the card’s own field from the copy’s Ask for changes', () => {
    const copy = { id: 'copy-1', path: '/w/copy', branch: 'fin/x' };
    const owner = {
      ...agent,
      project: '/p/site',
      copy: { ...copy, project: '/p/site', base: 'b', createdAt: 1, deps: false },
    } as Agent;
    const changes: AgentMessage = {
      ...message(V1),
      kind: 'changes',
      changes: {
        project: '/p/site',
        from: 'a',
        to: 'b',
        files: [{ path: 'a.ts', status: 'modified', added: 3, removed: 2 }],
        fileCount: 1,
        added: 3,
        removed: 2,
        copy,
      },
    };
    const ask = vi.fn();
    const send = vi.fn();
    render(
      <ResultChatProvider value={{ versionsOf: () => undefined, sendChanges: send }}>
        <AgentProjectsProvider onOpenProject={vi.fn()}>
          <ChangeCard
            message={changes}
            agent={owner}
            live
            owner={owner}
            newestResult
            onAskForChanges={ask}
          />
        </AgentProjectsProvider>
      </ResultChatProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Ask for changes/ }));
    expect(ask).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Smaller' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(send).toHaveBeenCalledWith(
      { id: 'res-1', version: 1, title: 'October summary' },
      'Smaller'
    );
    expect(screen.getByLabelText('Lines changed').textContent).toBe('+3−2');
  });
});

describe('an older version on a change card', () => {
  it('opens with its change receipt, not just the result', () => {
    const changes: AgentMessage = {
      ...message(V1),
      kind: 'changes',
      changes: {
        project: '/p/site',
        from: 'a',
        to: 'b',
        files: [{ path: 'a.ts', status: 'modified', added: 1, removed: 0 }],
        fileCount: 1,
        added: 1,
        removed: 0,
      },
    };
    render(
      <AgentProjectsProvider onOpenProject={vi.fn()}>
        <ChangeCard message={changes} owner={agent} newestResult={false} />
      </AgentProjectsProvider>
    );
    // Folded: one line, nothing else.
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByText(/Changed 1 file/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /earlier version/ }));
    const card = screen.getByRole('article');
    expect(within(card).getByText(/Changed 1 file/)).toBeTruthy();
    // Still no Ask for changes on an old version.
    expect(screen.queryByRole('button', { name: /Ask for changes/ })).toBeNull();
  });
});

describe('asking for changes', () => {
  it('a Retry of a failed ask still revises the same result', () => {
    const ref = { id: 'res-1', version: 1, title: 'October summary' };
    const asked: AgentMessage = {
      id: 'u1',
      agentId: 'fin',
      ts: 1,
      kind: 'user',
      text: 'Use the invoice date',
      revises: ref,
      attachments: [PDF],
    };
    expect(retryExtras(agent, asked)).toEqual({
      mentions: [],
      resend: [{ name: 'oct.pdf', path: '/h/fin/attachments/r1/oct.pdf' }],
      revises: ref,
    });
    const plain = retryExtras(agent, { ...asked, revises: undefined, attachments: [] });
    expect('revises' in plain).toBe(false);
  });

  it('waits above the composer and can be dropped', () => {
    const drop = vi.fn();
    render(
      <ComposerRevising
        revising={{ id: 'res-1', version: 1, title: 'October summary' }}
        onRemove={drop}
      />
    );
    expect(screen.getByText('Changes to October summary · v1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "Don't ask for changes" }));
    expect(drop).toHaveBeenCalled();
  });

  it('marks the message it sent', () => {
    render(<RevisesBar revises={{ id: 'res-1', version: 2, title: 'October summary' }} />);
    expect(screen.getByText('Changes to October summary · v2')).toBeTruthy();
  });

  it('sends the result id with the message', async () => {
    let sent: unknown;
    mockIPC((cmd, args) => {
      if (cmd === 'agents_send') sent = args;
      return {};
    });
    await sendAgentMessage('fin', 'Use the invoice date', [], [], 'res-1');
    expect(sent).toMatchObject({ agentId: 'fin', text: 'Use the invoice date', revises: 'res-1' });
  });
});

describe('result rules shared with the phone', () => {
  it('finds each result’s newest version', () => {
    const v2 = { ...V1, version: 2 };
    const other = { ...V1, id: 'res-2' };
    const newest = newestResults([
      { id: 'a', result: V1 },
      { id: 'b' },
      { id: 'c', result: v2 },
      { id: 'd', result: other },
    ]);
    expect([...newest.values()]).toEqual(['c', 'd']);
  });

  it('says what changed only when the agent did', () => {
    expect(changesLine(V1)).toBeNull();
    expect(changesLine({ ...V1, version: 2 })).toBeNull();
    expect(changesLine({ ...V1, version: 3, changes: ' New rate ' })).toBe(
      'Changes since v2: New rate'
    );
  });

  it('names items and pairs pictures', () => {
    expect(itemName({ kind: 'link', url: 'https://acme.com/' })).toBe('acme.com');
    expect(itemName({ kind: 'link', url: 'https://acme.com/a/b' })).toBe('acme.com/a/b');
    expect(itemName({ kind: 'file', file: PDF })).toBe('oct.pdf');
    const items = [
      { kind: 'file' as const, file: BEFORE, role: 'before' as const },
      { kind: 'file' as const, file: PDF },
    ];
    // One side alone isn't a pair, but it is its page's picture in the compare.
    expect(beforeAfter(items)).toBeNull();
    expect(listedItems(items)).toEqual([{ kind: 'file', file: PDF }]);
    const both = [...items, { kind: 'file' as const, file: AFTER, role: 'after' as const }];
    expect(beforeAfter(both)?.after).toBe(AFTER);
    expect(listedItems(both)).toEqual([{ kind: 'file', file: PDF }]);
  });
});
