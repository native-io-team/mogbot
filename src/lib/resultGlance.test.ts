/**
 * A result at a glance: which strip each shape of result gets, its one line
 * of summary and its trust line. Only what the result carries.
 */
import { describe, expect, it } from 'vitest';
import type { ResultCard, ResultItem } from './agents';
import {
  GLANCE_CHIPS,
  glanceSummary,
  resultGlance,
  resultShots,
  resultThumb,
  trustParts,
} from './resultGlance';

const image = (name: string) => ({
  name,
  path: `attachments/m1/${name}`,
  mime: 'image/png',
  size: 1,
});
const file = (name: string, mime = 'application/pdf') => ({
  name,
  path: `attachments/m1/${name}`,
  mime,
  size: 1,
});
const card = (items: ResultItem[] = [], over: Partial<ResultCard> = {}): ResultCard => ({
  id: 'r1',
  version: 1,
  title: 'Mobile controls',
  summary: 'Done.',
  items,
  ...over,
});
const link = (url: string, label?: string): ResultItem => ({ kind: 'link', url, label });

describe('which strip a result shows', () => {
  it('pictures: the first as the thumbnail, the rest as a count', () => {
    const strip = resultGlance(
      card([
        { kind: 'file', file: image('a.png'), label: 'Controls' },
        { kind: 'file', file: image('b.png') },
        { kind: 'file', file: image('c.png') },
        { kind: 'file', file: file('notes.pdf') },
      ])
    );
    expect(strip).toMatchObject({ kind: 'image', more: 2, shot: { caption: 'Controls' } });
  });

  it('a before and after: the pair, with the agent’s captions or “Before” / “After”', () => {
    const strip = resultGlance(
      card([
        { kind: 'file', file: image('old.png'), role: 'before' },
        { kind: 'file', file: image('new.png'), role: 'after', label: 'Stacked' },
        { kind: 'file', file: image('extra.png') },
      ])
    );
    expect(strip).toMatchObject({
      kind: 'pair',
      before: { caption: 'Before', file: { name: 'old.png' } },
      after: { caption: 'Stacked', file: { name: 'new.png' } },
      more: 1,
    });
  });

  it('only a before: one picture, never half a pair', () => {
    const strip = resultGlance(card([{ kind: 'file', file: image('old.png'), role: 'before' }]));
    expect(strip).toMatchObject({ kind: 'image', more: 0 });
  });

  it('links only: chips named by their label, else their host, with the kind of place', () => {
    const strip = resultGlance(
      card([
        link('https://staging.example.com/checkout', 'Staging'),
        link('https://www.github.com/acme/site/pull/2'),
        link('http://localhost:3000/pricing'),
        link('https://docs.google.com/document/d/1'),
      ])
    );
    expect(strip).toEqual({
      kind: 'chips',
      chips: [
        { kind: 'link', name: 'Staging', link: 'web' },
        { kind: 'link', name: 'github.com', link: 'repo' },
        { kind: 'link', name: 'localhost:3000', link: 'local' },
      ],
      more: 1,
    });
  });

  it('files only: up to three chips, then how many more', () => {
    const names = ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf'];
    const strip = resultGlance(card(names.map((n) => ({ kind: 'file', file: file(n) }))));
    expect(strip?.kind).toBe('chips');
    if (strip?.kind !== 'chips') return;
    expect(strip.chips.map((c) => c.name)).toEqual(names.slice(0, GLANCE_CHIPS));
    expect(strip.more).toBe(2);
  });

  it('words only: no strip at all', () => {
    expect(resultGlance(card())).toBeNull();
    expect(resultGlance(card(undefined, { items: undefined }))).toBeNull();
    expect(resultThumb(card())).toBeNull();
    expect(resultThumb(undefined)).toBeNull();
  });

  it('a link is never a picture, whatever its address ends in', () => {
    const c = card([link('https://cdn.example.com/shot.png', 'Screenshot')]);
    expect(resultShots(c)).toEqual([]);
    expect(resultGlance(c)?.kind).toBe('chips');
    expect(resultThumb(c)).toBeNull();
  });

  it('a file that isn’t a picture the app can show is a chip, not a thumbnail', () => {
    const c = card([{ kind: 'file', file: file('scan.heic', 'image/heic') }]);
    expect(resultGlance(c)).toMatchObject({ kind: 'chips', chips: [{ name: 'scan.heic' }] });
  });

  it('a row’s picture is the “after” of a pair, else the first picture', () => {
    const pair = card([
      { kind: 'file', file: image('old.png'), role: 'before' },
      { kind: 'file', file: image('new.png'), role: 'after' },
    ]);
    expect(resultThumb(pair)?.file.name).toBe('new.png');
    expect(resultThumb(card([{ kind: 'file', file: image('a.png') }]))?.file.name).toBe('a.png');
  });

  it('pictures a test kept count when the result lists none', () => {
    const c = card([], {
      test: {
        outcome: 'passed',
        summary: '',
        steps: [{ kind: 'shot', label: 'Home', ok: true, ts: 1, shot: image('home.png') }],
      },
    });
    expect(resultGlance(c)).toMatchObject({ kind: 'image', shot: { caption: 'Home' }, more: 0 });
  });
});

describe('the one line of summary', () => {
  it('is plain words on one line: no markdown, no paragraphs, no table rules', () => {
    expect(
      glanceSummary(
        '## Done\n\nThe **joystick** fits.\n\n| a | b |\n| - | - |\n- See [the PR](https://x.example)'
      )
    ).toBe('Done The joystick fits. a · b See the PR');
  });

  it('is empty when the agent wrote none', () => {
    expect(glanceSummary(undefined)).toBe('');
    expect(glanceSummary('  \n')).toBe('');
  });
});

describe('the trust line', () => {
  it('counts only what the agent listed, attributed, with what isn’t verified marked', () => {
    expect(trustParts(card([], { checked: ['a', 'b'], notVerified: ['c'] }))).toEqual([
      { label: 'Says it checked 2', lines: ['a', 'b'], unverified: false },
      { label: '1 not verified', lines: ['c'], unverified: true },
    ]);
  });

  it('says nothing about a list the agent didn’t give', () => {
    expect(trustParts(card())).toEqual([]);
    expect(trustParts(card([], { checked: ['a'] })).map((p) => p.label)).toEqual([
      'Says it checked 1',
    ]);
  });
});
