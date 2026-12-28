import { describe, expect, it } from 'vitest';
import { unfenceShow } from './showFence';

describe('unfenceShow', () => {
  it('turns a show fence of plain lines into a list of the same lines', () => {
    // A real reply, 25 Dec.
    const said =
      'Reduced roadside grass calculations by **93%** during the walk.\n\n```show\n✓ Mobile and desktop checked\n✓ 58 tests passed\n✓ Local only\n```\n\nActual phone FPS improvement remains unmeasured.';
    expect(unfenceShow(said)).toBe(
      'Reduced roadside grass calculations by **93%** during the walk.\n\n\n- ✓ Mobile and desktop checked\n- ✓ 58 tests passed\n- ✓ Local only\n\n\nActual phone FPS improvement remains unmeasured.'
    );
  });

  it('keeps lines that are already list items, and a fence at the very start or end', () => {
    expect(unfenceShow('```show\n- one\n2. two\nthree\n```')).toBe('\n- one\n2. two\n- three\n');
    expect(unfenceShow('~~~show\nDone\n~~~')).toBe('\n- Done\n');
  });

  it('leaves data, other fences, an open fence and plain words alone', () => {
    for (const same of [
      '```show\n{"blocks":[{"kind":"checklist"}]}\n```',
      '```sh\nshow me\n```',
      '```show\n✓ still being written',
      '```showcase\nnot ours\n```',
      'Let me show you.\n\n```\nshow\n```',
      'Nothing to show.',
    ]) {
      expect(unfenceShow(same)).toBe(same);
    }
  });
});
