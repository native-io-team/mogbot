import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DeleteAgentBody } from './DeleteAgentBody';
import { SharedBrowserSettings } from './SharedBrowserSettings';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke,
}));

const SITES = ['google.com', 'os.example.com'];
const answers = (look: unknown, clear?: () => Promise<unknown>) =>
  invoke.mockImplementation((cmd: string) =>
    cmd === 'agents_shared_browser_clear' ? clear!() : Promise.resolve(look)
  );
const cleared = () => invoke.mock.calls.filter(([c]) => c === 'agents_shared_browser_clear');

beforeEach(() => invoke.mockReset());

describe('Settings → Chrome → the shared agents’ browser', () => {
  it('isn’t there without one', async () => {
    answers({ exists: false, sites: null });
    const { container } = render(<SharedBrowserSettings />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('deletes only from the confirm, which lists the sites it covers', async () => {
    answers({ exists: true, sites: SITES }, () => Promise.resolve({ exists: false, sites: null }));
    render(<SharedBrowserSettings />);
    expect(await screen.findByText('os.example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Delete it and its sign-ins/ }));
    const dialog = await screen.findByRole('dialog');
    for (const s of SITES) expect(within(dialog).getByText(s)).toBeInTheDocument();
    expect(cleared()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(cleared()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /Delete it and its sign-ins/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' })
    );
    await waitFor(() =>
      expect(cleared()).toEqual([['agents_shared_browser_clear', { existed: true, seen: SITES }]])
    );
  });

  it('says when the sites couldn’t be listed, on the card and the confirm', async () => {
    answers({ exists: true, sites: null });
    render(<SharedBrowserSettings />);
    expect(await screen.findByText(/sites couldn’t be listed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Delete it and its sign-ins/ }));
    expect(await screen.findByText(/couldn’t be listed on this/)).toBeInTheDocument();
  });

  it('says a listed delete takes everything, listed or not', async () => {
    answers({ exists: true, sites: SITES });
    render(<SharedBrowserSettings />);
    fireEvent.click(await screen.findByRole('button', { name: /Delete it and its sign-ins/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/everything in it, including any sign-ins/)).toBeVisible();
    expect(within(dialog).getByText('There may be others we couldn’t list.')).toBeVisible();
  });

  it('says an earlier delete didn’t finish beside a newer browser', async () => {
    answers({ exists: true, sites: SITES, unfinished: true });
    render(<SharedBrowserSettings />);
    expect(await screen.findByText(/An earlier delete didn’t finish/)).toBeInTheDocument();
    expect(screen.getByText('os.example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete it and its sign-ins/ })).toBeEnabled();
  });

  it('stays after a delete that didn’t finish, and finishes it', async () => {
    const half = { exists: false, sites: null, unfinished: true };
    answers(half, () => Promise.resolve({ exists: false, sites: null, unfinished: false }));
    render(<SharedBrowserSettings />);
    expect(await screen.findByText(/Deleting it didn’t finish/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Finish deleting it/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' })
    );
    await waitFor(() =>
      expect(cleared()).toEqual([['agents_shared_browser_clear', { existed: false, seen: null }]])
    );
  });
});

describe('deleting an agent', () => {
  it('says the shared browser stays signed in, and where to clear it', async () => {
    answers({ exists: true, sites: SITES });
    const open = vi.fn();
    render(<DeleteAgentBody onOpenChromeSettings={open} />);
    expect(await screen.findByText(/may stay signed in to 2 sites/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear it in Settings' }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(cleared()).toHaveLength(0);
  });

  it('says when deleting that browser didn’t finish', async () => {
    answers({ exists: false, sites: null, unfinished: true });
    render(<DeleteAgentBody onOpenChromeSettings={vi.fn()} />);
    expect(await screen.findByText(/didn’t finish, so it may still hold/)).toBeInTheDocument();
  });

  it.each([
    ['there is none', { exists: false, sites: null }],
    ['nothing is in it', { exists: true, sites: [] }],
  ])('says nothing about it when %s', async (_, look) => {
    answers(look);
    render(<DeleteAgentBody onOpenChromeSettings={vi.fn()} />);
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(screen.getByText(/Its memory and its whole conversation/)).toBeInTheDocument();
    expect(screen.queryByText(/shared/)).toBeNull();
  });
});
