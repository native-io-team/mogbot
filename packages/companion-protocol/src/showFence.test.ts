import { describe, expect, it } from 'vitest';
import { unfenceShow } from './showFence';

describe('unfenceShow', () => {
  it('turns a show fence of plain lines into a list of the same lines', () => {
    // A real reply, 25 Dec.
    const said =
      'Reduced roadside grass calculations by **93%** during the walk.\n\n```show\n✓ Mobile and desktop checked\n✓ 58 tests passed\n✓ Local only\n```\n\nActual phone FPS improvement remains unmeasured.';
    expect(unfenceShow(said)).toBe(
      'Reduced roadside grass calculations by **93%** during the walk.\n\n- ✓ Mobile and desktop checked\n- ✓ 58 tests passed\n- ✓ Local only\n\nActual phone FPS improvement remains unmeasured.'
    );
  });

  it('keeps lines that are already list items, and a fence at the very start or end', () => {
    expect(unfenceShow('```show\n- one\n2. two\nthree\n```')).toBe('- one\n2. two\n- three');
    expect(unfenceShow('~~~show\nDone\n~~~')).toBe('- Done');
  });

  it('leaves data, other fences, an open fence and plain words alone', () => {
    for (const same of [
      '```show\n{"blocks":[{"kind":"checklist"}]}\n```',
      '```sh\nshow me\n```',
      '```show\n✓ still being written',
      '```showcase\nnot ours\n```',
      'Let me show you.\n\n```\nshow\n```',
      'Nothing to show.',
      // An example inside a longer fence is that block's text.
      'How it looks:\n\n````markdown\n```show\n✓ Checked\n```\n````\n\nDone.',
      '~~~text\n```show\n✓ Checked\n```\n~~~',
      // As code a picture or a tag loads nothing; it stays code.
      '```show\n✓ Checked\n![shot](https://example.com/a.png)\n```',
      '```show\n✓ Checked <img src="https://example.com/a.png">\n```',
    ]) {
      expect(unfenceShow(same)).toBe(same);
    }
  });

  it('puts a blank line between the list and words written right against the fence', () => {
    expect(unfenceShow('Checks:\n```show\n✓ One\n```\nNext.')).toBe('Checks:\n\n- ✓ One\n\nNext.');
  });
});
