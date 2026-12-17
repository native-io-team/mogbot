import { describe, expect, it } from 'vitest';
import {
  rankSlash,
  replaceSlash,
  skillPrompt,
  slashAt,
  slashScore,
  type SlashEntry,
} from './slashMenu';

describe('slashAt', () => {
  it('opens on a "/" that starts the message, with the caret after it', () => {
    expect(slashAt('/', 1)).toEqual({ query: '' });
    expect(slashAt('/new', 4)).toEqual({ query: 'new' });
    expect(slashAt('/new conv', 9)).toEqual({ query: 'new conv' });
  });

  it('stays shut mid-sentence, before the "/", for paths and past a line', () => {
    expect(slashAt('Use /new', 8)).toBeNull();
    expect(slashAt('/new', 0)).toBeNull();
    expect(slashAt('/Users/me/notes.txt', 19)).toBeNull();
    expect(slashAt('/new\nmore', 9)).toBeNull();
    expect(slashAt('/ new', 5)).toBeNull();
    expect(slashAt(`/${'x'.repeat(41)}`, 42)).toBeNull();
  });
});

describe('replaceSlash', () => {
  it('puts the pick where the "/" word was and keeps the rest', () => {
    expect(replaceSlash('/rec', 4, 'Use it: ')).toEqual({ text: 'Use it: ', caret: 8 });
    expect(replaceSlash('/re for October', 3, 'Use it: ')).toEqual({
      text: 'Use it: for October',
      caret: 8,
    });
  });

  it('drops the "/" word for an action, and the space after it', () => {
    expect(replaceSlash('/new', 4, '')).toEqual({ text: '', caret: 0 });
    expect(replaceSlash('/ne  and this', 3, '')).toEqual({ text: 'and this', caret: 0 });
  });
});

describe('ranking', () => {
  const entries: SlashEntry[] = [
    {
      key: 'agents.newConversation',
      kind: 'action',
      title: 'New conversation with Ops',
      keywords: ['start fresh', 'reset'],
    },
    { key: 'agents.files', kind: 'action', title: 'Files shared with Ops' },
    {
      key: 'skill:reconcile',
      kind: 'skill',
      title: 'Reconcile Stripe payouts',
      detail: 'When the user asks for payouts',
    },
  ];

  it('lists skills first, then actions, all of them for a bare "/"', () => {
    expect(rankSlash(entries, '').map((e) => e.key)).toEqual([
      'skill:reconcile',
      'agents.newConversation',
      'agents.files',
    ]);
  });

  it('finds by the title, by any word, and by keywords', () => {
    expect(rankSlash(entries, 'new').map((e) => e.key)).toEqual(['agents.newConversation']);
    expect(rankSlash(entries, 'stripe').map((e) => e.key)).toEqual(['skill:reconcile']);
    expect(rankSlash(entries, 'fresh').map((e) => e.key)).toEqual(['agents.newConversation']);
    expect(rankSlash(entries, 'payouts').map((e) => e.key)).toEqual(['skill:reconcile']);
    expect(rankSlash(entries, 'shrug')).toEqual([]);
  });

  it('scores a title that starts with it above a word in it, above a keyword', () => {
    expect(slashScore(entries[0], 'new c')).toBe(0);
    expect(slashScore(entries[0], 'conv')).toBe(1);
    expect(slashScore(entries[0], 'reset')).toBe(2);
    expect(slashScore(entries[0], 'zzz')).toBeNull();
  });
});

it('a picked skill asks for it by name', () => {
  expect(skillPrompt(' Reconcile Stripe payouts ')).toBe(
    'Use your “Reconcile Stripe payouts” skill: '
  );
});
