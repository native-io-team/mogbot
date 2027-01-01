import { describe, expect, it } from 'vitest';
import { newestSaid, proseChoiceBlocks, proseChoices } from './proseChoices';

/**
 * Real final replies from agents (Dec 2026), cut to their last lines, with
 * people, clients and sites renamed. 44 of a sample of 200 replies ending on
 * a question got chips, and every one read right.
 */
const YES_NO = [
  'So lets just word it as "from approval on".\n\nWant me to swap that in and send you the final version to paste?',
  "It's only a branch, so production hasn't changed.\n\nShould I open the pull request into `main` for you to review?",
  'Checked at desktop and phone widths on a production build.\n\nWant me to push this and open the PR with that text?',
  'I left it as their style.\n\nDo you want me to keep going with a close read of every section on each page?',
  "I'd turn on \"checks must pass\" for main, so a red build can't land there again. Should I turn it on?",
  'Nothing went to the client. The agent only saved an unsent draft. Want me to move it to Bold so it checks with you first?',
  'It goes live once that PR is merged.\n\nShould I post it as you, as written?',
  'They also say "no server in the middle", which is no longer true. Want me to write new text for both stores?',
  'Still to do: finish the questions and the other two engines. Shall I continue the run as described?',
  'The accounts have to be registered before you can pay it. Should I set a reminder for Dec 1 so you don\'t miss it?',
  'The old entry on Sat Nov 7 at 12:45 pm is still there. Should I delete it?',
  "I'd turn on branch protection so changes to main need a pull request. Want me to?",
  'Once their answers are in, I fill them.\n\nCan I add example.com to the Vercel project and start the form?',
  "Then the domain switch is the last step. Can I push those to main?",
  'I can run the probe on `ae2c9044d` next. Shall I?',
  'OK to redeploy production on Vercel, then post the one new issue and the two comments?',
];

const PICKS: [string, string[]][] = [
  [
    'The email promises bank info for the wire within 24 hours. Which account do you want it from: Studio LLC, or the Canadian corp?',
    ['Studio LLC', 'The Canadian corp'],
  ],
  [
    "Nothing in this scan bears on it. It's still waiting on you: general advice, or describe his own setup?",
    ['General advice', 'Describe his own setup'],
  ],
  ['Which range should the listing go in?\n\n- $26-50\n- $51-100\n\nWhich one?', ['$26-50', '$51-100']],
  ['Which do you want first?\n1. The homepage\n2. **Pricing**\n3. The blog', ['The homepage', 'Pricing', 'The blog']],
];

/** Real replies where the answer isn't an obvious short set: no chips. */
const NONE = [
  "I can see the PRs but can't change them myself.\n\nWhat do you want done?",
  'Next up is the architecture. Want it now, or after the numbers come back?',
  'Does he start **Mon Nov 9** (what he asked for) or Sat Nov 7? And has his $280 for the test project gone out?',
  'Want any changes first, or want the non-binding SOW attached too?',
  "The page is still waiting for your \"get it live\". Is this direction right?",
  'Do you want me to retry the line breaks, or post X as one paragraph with the same words?',
  'An admin brief has one client question for your OK: is cost per ton per saleable ton or per produced ton?',
  'The remittance of about CA$2.9k is due Nov 15. Is it done?',
  '1. Is your relationship warm enough for a direct ask, or would you rather just check in?\n2. Is hey@example.com right, or should it go through Slack?',
  'Status:\n- Android is live for 4 testers.\n- The Mac build is signed.\n\nThe next step touches main: push the CI fixes, then cut 1.0.2.',
  'Here is what I found:\n- one\n- two\n- three\n- four\n- five\n\nWhich?',
];

describe('proseChoices', () => {
  it.each(YES_NO)('a direct ask gets Yes / No: %s', (text) => {
    expect(proseChoices(text)).toEqual(['Yes', 'No']);
  });
  it.each(PICKS)('the options it names: %s', (text, options) => {
    expect(proseChoices(text)).toEqual(options);
  });
  it.each(NONE)('nothing when the reading is not obvious: %s', (text) => {
    expect(proseChoices(text)).toBeNull();
  });
});

describe('proseChoiceBlocks', () => {
  const m = { kind: 'agent' as const, text: 'Should I delete it?' };
  it('only the newest reply, with no blocks of its own', () => {
    const set = proseChoiceBlocks(m, true)!;
    expect(set.intro).toBe('Should I delete it?');
    expect(set.items[0]).toMatchObject({ kind: 'choices', options: [{ label: 'Yes', reply: 'Yes' }, { label: 'No', reply: 'No' }] });
    expect(proseChoiceBlocks(m, false)).toBeNull();
    expect(proseChoiceBlocks({ ...m, blocks: { v: 1, items: [] } }, true)).toBeNull();
    expect(proseChoiceBlocks({ ...m, kind: 'user' }, true)).toBeNull();
  });
  it('the newest is the last thing said, past notes and cards', () => {
    expect(
      newestSaid([
        { id: 'a', kind: 'user' },
        { id: 'b', kind: 'agent' },
        { id: 'c', kind: 'note' },
      ])
    ).toBe('b');
    expect(newestSaid([])).toBeNull();
  });
});
