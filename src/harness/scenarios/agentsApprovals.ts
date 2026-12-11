/**
 * Allow / Deny cards after Designer's audit: a plain title that says what
 * happens (the raw command behind Details), one Allow for a whole plan said
 * as "Allow all 3" with a line for what it covers, the Mac's why-line
 * (`riskNote`), and every finished card folded to one line. Fictional;
 * capture each with `--theme light` too.
 */

import { emit } from '@tauri-apps/api/event';
import type { Scenario } from '../types';
import { AGENTS_TAB, messagesFor, msg, overview } from './agents';

const VIEW = { width: 1280, height: 900 };

type Over = Record<string, unknown>;

const card = (over: Over) =>
  msg('approval', '', 3, {
    approval: { requestId: 'cmd1', title: 'Run a command', detail: '', status: 'pending', ...over },
  });

/** A turn under the user's own ask: its timeline (open), then the one card left. */
const taskTurn = (
  id: string,
  title: string,
  looksRightWhen: string,
  ask: string,
  steps: [string, string][],
  approval: ReturnType<typeof msg>,
  reply: string
): Scenario => {
  const start = Date.now() - 5 * 60 * 1000;
  const work = {
    startedAt: start,
    endedAt: start + 4 * 60 * 1000,
    stepCount: steps.length,
    fileCount: 0,
    files: [],
    steps: steps.map(([kind, label], i) => ({
      at: start + (i + 1) * 30000,
      kind,
      label,
      // A covered step keeps its command one click away, behind its chevron.
      hasExact: kind === 'approval',
    })),
  };
  const ran = {
    ...msg('agent', reply, 2),
    id: `${id}-ran`,
    work,
  };
  return {
    id,
    title: `Agents — approval card: ${title}`,
    looksRightWhen,
    requires: '.agent-approval',
    openSelector: AGENTS_TAB,
    steps: [
      { click: '[data-agent-id="chief"]' },
      { click: `[data-message-ids="${id}-ran"] .agent-work__toggle` },
      { wait: 300 },
    ],
    viewport: VIEW,
    commands: {
      agents_overview: overview(),
      agents_messages: (args: Record<string, unknown>) =>
        args.agentId === 'chief' ? [msg('user', ask, 6), ran, approval] : messagesFor(args),
      agents_turn_work: () => work,
      agents_answer_approval: null,
    },
  };
};

const scenario = (
  id: string,
  title: string,
  looksRightWhen: string,
  approval: ReturnType<typeof msg>,
  more: Partial<Scenario> = {},
  ask = 'Clean up the old exports and run the tests.'
): Scenario => ({
  id,
  title: `Agents — approval card: ${title}`,
  looksRightWhen,
  requires: '.agent-approval',
  openSelector: AGENTS_TAB,
  steps: [{ click: '[data-agent-id="chief"]' }],
  viewport: VIEW,
  commands: {
    agents_overview: overview(),
    agents_messages: (args: Record<string, unknown>) =>
      args.agentId === 'chief' ? [msg('user', ask, 6), approval] : messagesFor(args),
    agents_answer_approval: null,
  },
  ...more,
});

const DELETE = card({
  title: 'Run a command',
  tool: 'Bash',
  detail: 'rm -r ~/Exports/2024',
  input: { command: 'rm -r ~/Exports/2024' },
  summary: 'It touches your Exports folder: three folders from last year.',
  risk: 'high',
});

const TESTS = (status: string, over: Over = {}) =>
  card({
    title: 'Run a command',
    tool: 'Bash',
    detail: 'pnpm test',
    input: { command: 'pnpm test' },
    status,
    ...over,
  });

// Deny reaches the Mac, which writes the card Denied and sends the changed
// message back (as `agents://message`): the mock does the same, so the shot
// shows the state a real Deny leaves, not a card still waiting.
const denyAfter = scenario(
  'agents-approval-deny-after',
  'Deny pressed on a plain-title card (issue 116)',
  'After Deny: the card reads Declined with the Mac’s answer, Deny is no longer offered, and no second message or banner appears. Allow stays neutral.',
  DELETE,
  {
    steps: [
      { click: '[data-agent-id="chief"]' },
      { click: '.agent-approval [data-deny]' },
      { wait: 400 },
    ],
  }
);
const DENIED = {
  ...DELETE,
  approval: { ...(DELETE as unknown as { approval: Over }).approval, status: 'denied' },
};

export const agentsApprovalScenarios: Scenario[] = [
  {
    ...denyAfter,
    mockEvents: true,
    commands: {
      ...denyAfter.commands,
      agents_answer_approval: () => {
        void emit('agents://message', DENIED);
        return null;
      },
    },
  },
  // Deny whose answer the Mac holds (never returns). The card goes busy, then
  // at 4 s says it is still waiting, and at 10 s the buttons come back.
  ...(
    [
      [
        'agents-approval-deny-waiting',
        'Deny held: still waiting (4 s)',
        4500,
        'Busy: the buttons are held and the card says “Still waiting on this Mac to answer.”, with no retry offer yet.',
      ],
      [
        'agents-approval-deny-retry',
        'Deny held: buttons back (10 s)',
        10500,
        'After 10 s: the card says “Still waiting on this Mac to answer. You can try again.”, and Deny and Allow are back and usable.',
      ],
    ] as const
  ).map(([id, title, waitMs, looks]) => ({
    ...scenario(id, title, looks, DELETE, {
      steps: [
        { click: '[data-agent-id="chief"]' },
        { click: '.agent-approval [data-deny]' },
        { wait: waitMs },
      ],
    }),
    mockEvents: true,
    commands: {
      ...scenario(id, title, looks, DELETE).commands,
      agents_answer_approval: () => new Promise(() => {}),
    },
  })),
  scenario(
    'agents-approval-plain-title',
    'a command named in plain words',
    'The title says what happens (“Delete ~/Exports/2024”), not “Run a command”; the card body is the one-line reason and a quiet “Details”, with no raw command until it is opened. Deny secondary, Allow neutral.',
    DELETE
  ),
  scenario(
    'agents-approval-plain-title-details',
    'the raw command, behind Details',
    'As the plain-title card with Details opened: the raw command `rm -r ~/Exports/2024` in a mono block, the link now says “Hide details”.',
    DELETE,
    { steps: [{ click: '[data-agent-id="chief"]' }, { click: '.agent-approval__show-all' }] }
  ),
  scenario(
    'agents-approval-unnamed-command',
    'a command it can’t name keeps the Mac’s title',
    'Title “Run a command” and the raw command shown, as before: nothing is guessed.',
    card({
      tool: 'Bash',
      detail: './deploy.sh --prod',
      input: { command: './deploy.sh --prod' },
    })
  ),
  scenario(
    'agents-approval-plan-all',
    'one Allow for a whole plan',
    'A “Do these under your name?” card of three sends: the button says “Allow all 3”; under the list one muted line “This one OK covers: send. Each step runs without asking again for an hour.”',
    card({
      requestId: 'plan1',
      title: 'Do these under your name?',
      plan: {
        actions: [
          { kind: 'send', target: 'a@example.com', summary: 'Email Aurelie about the beta' },
          { kind: 'send', target: 'b@example.com', summary: 'Email Sam about the beta' },
          { kind: 'send', target: 'c@example.com', summary: 'Email Priya about the beta' },
        ],
      },
    })
  ),
  scenario(
    'agents-approval-risk-note',
    'the Mac’s why-line',
    'Under the card’s body one muted line saying why this is asked (the payload’s `riskNote`: “Deleting outside the project folders is always asked first.”); absent on cards without one.',
    card({
      tool: 'Bash',
      detail: 'rm -r ~/Exports/2024',
      input: { command: 'rm -r ~/Exports/2024' },
      risk: 'high',
      riskNote: 'Deleting outside the project folders is always asked first.',
    })
  ),
  scenario(
    'agents-approval-allowed',
    'finished: allowed',
    'The answered card is one line: the plain title and “Allowed”, with the request one click away. No buttons.',
    TESTS('allowed')
  ),
  scenario(
    'agents-approval-denied',
    'finished: denied',
    'One line: the plain title and “Denied”.',
    TESTS('denied')
  ),
  scenario(
    'agents-approval-expired',
    'finished: nobody answered',
    'One quiet line saying it wasn’t answered in time; nothing it asked for ran.',
    TESTS('expired', { expiry: 'no_answer' }),
    { requires: '.agent-note--expired' }
  ),
  scenario(
    'agents-approval-set-aside',
    'finished: set aside by the app',
    'One quiet line with the app’s reason (“Closed: the turn moved on”); nothing it asked for ran.',
    TESTS('expired', { setAside: 'The turn moved on without it.' })
  ),
  ...(
    [
      ['desk', 'Allowed', 'nothing extra: the plain “Allowed”'],
      ['phone', 'Allowed on your phone', ''],
      ['phoneLockScreen', 'Allowed from the Lock Screen', ''],
      ['plan', 'Allowed with the plan', ''],
      ['auto', 'Allowed on its own', ''],
      ['admin', 'Allowed by the Chief', ''],
      ['rule', 'Allowed by your rule', ''],
    ] as const
  ).map(([from, words, extra]) =>
    scenario(
      `agents-approval-answered-${from}`,
      `finished: answered from ${from}`,
      `The one-line card says “${words}”${extra ? ` (${extra})` : ''}; no buttons.`,
      TESTS('allowed', { answeredFrom: from })
    )
  ),
  scenario(
    'agents-approval-always-note',
    'Always allow with the Mac’s sentence',
    'Always allow stays beside Allow; under the answers one quiet sentence says what it skips (`alwaysNote`).',
    TESTS('pending', {
      always: { kind: 'command_prefix', value: 'pnpm test', label: 'pnpm test' },
      alwaysNote: 'Always allow skips your Ask first rules for this command.',
    })
  ),
  scenario(
    'agents-approval-always-cant',
    'can’t be always allowed',
    'No Always allow item at all: the Mac’s sentence (“Can’t be always allowed…”) stands where it was; Allow and Deny only.',
    TESTS('pending', {
      always: { kind: 'command_prefix', value: 'git push', label: 'git push origin main' },
      alwaysRefused: true,
      alwaysNote: 'Can’t be always allowed: pushing is asked every time.',
    })
  ),
  scenario(
    'agents-approval-always-gh-repo',
    'Always allow for one repo’s issue comments',
    'A high-risk card for `gh issue comment` in one repo; Always allow is offered beside Allow, with the repo named in its label (`gh_repo_action`). Its tooltip names what stops asking and where to revoke it.',
    card({
      title: 'Comment on an issue',
      tool: 'Bash',
      detail: 'gh issue comment 77 -R native-io-team/mogbot -b "Fixed in the next build."',
      input: {
        command: 'gh issue comment 77 -R native-io-team/mogbot -b "Fixed in the next build."',
      },
      risk: 'high',
      always: {
        kind: 'gh_repo_action',
        value: 'native-io-team/mogbot',
        label: 'comment on issues in native-io-team/mogbot',
      },
    }),
    {},
    'Tell #77 it’s fixed in the next build.'
  ),
  // Task cards (designs/task-cards/spec.md): the Mac's outcome question,
  // the user's own words under it, the call folded under Details.
  scenario(
    'agents-approval-task-short',
    'asks about the task: a push for a typed ask',
    'Title is the question “Push branch memberstack-page?”; under it “For: “push the memberstack page live”” in secondary text; no raw command until Details. Allow neutral strong.',
    card({
      title: 'Push branch memberstack-page?',
      action: 'Push to GitHub',
      askFor: 'push the memberstack page live',
      tool: 'Bash',
      detail: 'git push origin memberstack-page',
      input: { command: 'git push origin memberstack-page' },
      risk: 'high',
    }),
    {},
    'push the memberstack page live'
  ),
  scenario(
    'agents-approval-task-psql-ef',
    'a psql \\ef call keeps its card at Steady',
    'psql \\ef opens an editor, which the rules can’t read: the user’s ask doesn’t cover it, so it asks. No outcome title for a database client, so the card says “Run a command” with the command on its face.',
    card({
      title: 'Run a command',
      tool: 'Bash',
      detail: "psql -d app -c '\\ef public.refresh_totals'",
      input: { command: "psql -d app -c '\\ef public.refresh_totals'" },
    }),
    {},
    'fix the totals function in the app database'
  ),
  scenario(
    'agents-approval-task-details',
    'asks about the task, Details open',
    'Details open: “Action: Push to GitHub”, then the exact command in its code box, wrapped inside the card.',
    card({
      title: 'Push branch memberstack-page?',
      action: 'Push to GitHub',
      askFor: 'push the memberstack page live',
      tool: 'Bash',
      detail: 'git push origin memberstack-page',
      input: { command: 'git push origin memberstack-page' },
      risk: 'high',
    }),
    {
      steps: [
        { click: '[data-agent-id="chief"]' },
        { click: '.agent-approval .agent-approval__details-row' },
        { wait: 300 },
      ],
    },
    'push the memberstack page live'
  ),
  scenario(
    'agents-approval-task-long',
    'asks about the task: long question and long ask at 800',
    'At 800 wide the question wraps to two lines and the For line wraps under it; Deny / Allow stay whole; nothing clips.',
    card({
      title: 'Send data to hooks.slack.com/…/acme-launch-updates?',
      action: 'Run a command',
      askFor:
        'can you tell the acme team in their launch channel that the new pricing page is live and link it',
      tool: 'Bash',
      detail:
        'curl -X POST https://hooks.slack.com/services/acme-launch-updates -d \'{"text":"Pricing is live"}\'',
      input: {
        command:
          'curl -X POST https://hooks.slack.com/services/acme-launch-updates -d \'{"text":"Pricing is live"}\'',
      },
      risk: 'high',
    }),
    { viewport: { width: 800, height: 900 } },
    'can you tell the acme team in their launch channel that the new pricing page is live and link it'
  ),
  scenario(
    'agents-approval-task-noask',
    'asks about the task: the agent asks on its own',
    'Question only (“Delete old-exports?”), no For line and no gap where it would be.',
    card({
      title: 'Delete old-exports?',
      action: 'Run a command',
      tool: 'Bash',
      detail: 'rm -rf ~/ShipStudio/acme/old-exports',
      input: { command: 'rm -rf ~/ShipStudio/acme/old-exports' },
      risk: 'high',
    }),
    {},
    'Morning check-in.'
  ),
  // b and d (Chief, 10 Dec): Julian's own ask covers its local steps, which
  // run with a line in What it did and no card; only the floor still asks,
  // as the task in his words. With outside text in the turn (d), local work
  // still runs; a network write off this Mac is what asks.
  taskTurn(
    'agents-approval-task-b',
    'b: his ask covers the local steps, the push still asks',
    'Julian’s ask, then “Worked 4 min · 4 steps” open: four steps read “Allowed — part of your ask · Edited a file” (a file write, no command at all), “· Built it”, “· Took screenshots”, “· Saved it locally”, each with a small chevron and no command on the line with no card for any of them; then one card: “Push branch pricing-prototype?” with “For: “make a web based prototype of the pricing page and push it to a branch”” under it, no raw command until Details. Allow neutral strong.',
    'make a web based prototype of the pricing page and push it to a branch',
    [
      // A covered step with no command (a file write): plain words, the call behind its chevron.
      ['approval', 'Allowed — part of your ask · Edited a file'],
      ['approval', 'Allowed — part of your ask · Built it'],
      ['approval', 'Allowed — part of your ask · Took screenshots'],
      ['approval', 'Allowed — part of your ask · Saved it locally'],
    ],
    card({
      title: 'Push branch pricing-prototype?',
      action: 'Push to GitHub',
      askFor: 'make a web based prototype of the pricing page and push it to a branch',
      tool: 'Bash',
      detail: 'git push origin pricing-prototype',
      input: { command: 'git push origin pricing-prototype' },
      risk: 'high',
    }),
    'The prototype is built, screenshotted and committed locally. Pushing it is the one thing that needs you.'
  ),
  taskTurn(
    'agents-approval-task-d',
    'd: outside text read, local work runs, the send off this Mac asks',
    'Julian’s ask, then “Worked 3 min · 4 steps” open: it read a web page (outside text), and the local steps after it still read “Allowed — part of your ask · Ran a script” and “· Looked through files”, no command on the line and no card; then one card: “Send data to api.airtable.com?” with “For: “pull the speakers from the conference site and add them to our airtable”” under it, no raw command until Details. Allow neutral strong.',
    'pull the speakers from the conference site and add them to our airtable',
    [
      ['web', 'Read confworld.io/speakers'],
      ['approval', 'Allowed — part of your ask · Ran a script'],
      ['edit', 'Wrote speakers.csv'],
      ['approval', 'Allowed — part of your ask · Looked through files'],
    ],
    card({
      title: 'Send data to api.airtable.com?',
      action: 'Run a command',
      askFor: 'pull the speakers from the conference site and add them to our airtable',
      tool: 'Bash',
      detail: 'curl -X POST https://api.airtable.com/v0/appX/Speakers -d @speakers.json',
      input: {
        command: 'curl -X POST https://api.airtable.com/v0/appX/Speakers -d @speakers.json',
      },
      risk: 'high',
    }),
    'I have the 42 speakers in a list here. Adding them to your Airtable is the one thing that needs you.'
  ),
  // e (CTO nits, 11 Dec): a step named only by the agent's description is
  // marked as its words; a line that ran several steps counts the rest.
  // Labels as `task_grant::plain_step` writes them (task_grant_tests.rs).
  taskTurn(
    'agents-approval-task-e',
    'e: the agent’s words are marked, a line of several steps counts the rest',
    'Julian’s ask, then “Worked 4 min · 3 steps” open: “Allowed — part of your ask · Tidy the speaker list (agent’s words)” (a script the command alone can’t name), “· Built it, and 1 more step” (pnpm build && rm -rf dist), “· Saved it locally”, each with its chevron and no command on the line; then the push card as in b.',
    'tidy the speaker page, build it and push it to a branch',
    [
      ['approval', 'Allowed — part of your ask · Tidy the speaker list (agent\'s words)'],
      ['approval', 'Allowed — part of your ask · Built it, and 1 more step'],
      ['approval', 'Allowed — part of your ask · Saved it locally'],
    ],
    card({
      title: 'Push branch speakers-tidy?',
      action: 'Push to GitHub',
      askFor: 'tidy the speaker page, build it and push it to a branch',
      tool: 'Bash',
      detail: 'git push origin speakers-tidy',
      input: { command: 'git push origin speakers-tidy' },
      risk: 'high',
    }),
    'The speaker list is tidied, built and committed locally. Pushing it is the one thing that needs you.'
  ),
  // Real cards from 7-10 Dec (replay), before and after task cards.
  scenario(
    'agents-approval-real-push-before',
    'real card before: a push',
    'Today’s card for a push: “Run a command” and the raw command.',
    card({
      title: 'Run a command',
      tool: 'Bash',
      detail:
        'cd "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/scratchpad/wt-netlify" && git log --oneline -1 && git push origin HEAD:refs/heads/aeo/with-netlify 2>&1 | tail -1 && cat > /private/tmp/claude-501/pr-netlify.md <<\'EOF\'\nA new page for Netlify-hosted sites. It shows how to add sign-up, login, Stripe plans and members-only pages with Memberstack\'s script and data attributes. Netlify facts come from its docs, read December 9, 2026: deploying a folder or repo, environment variables, Snippet Injection, and `*.netlify.app` domains. The Memberstack script and attributes are Memberstack\'s documented custom-HTML path.\n\nNot tested on a live Netlify site yet. Typecheck, lint and the production build pass.\n\nReviewer: Magnaem-a\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)\nEOF\ncd /Users/juliangalluzzo/Desktop/Projects/memberstack-marketing && gh pr create -R Memberstack/memberstack-marketing --base main --head aeo/with-netlify --title "Add /with/netlify: Memberstack on a Netlify site" --body-file /private/tmp/claude-501/pr-netlify.md 2>&1 | tail -1',
      input: {
        command:
          'cd "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/scratchpad/wt-netlify" && git log --oneline -1 && git push origin HEAD:refs/heads/aeo/with-netlify 2>&1 | tail -1 && cat > /private/tmp/claude-501/pr-netlify.md <<\'EOF\'\nA new page for Netlify-hosted sites. It shows how to add sign-up, login, Stripe plans and members-only pages with Memberstack\'s script and data attributes. Netlify facts come from its docs, read December 9, 2026: deploying a folder or repo, environment variables, Snippet Injection, and `*.netlify.app` domains. The Memberstack script and attributes are Memberstack\'s documented custom-HTML path.\n\nNot tested on a live Netlify site yet. Typecheck, lint and the production build pass.\n\nReviewer: Magnaem-a\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)\nEOF\ncd /Users/juliangalluzzo/Desktop/Projects/memberstack-marketing && gh pr create -R Memberstack/memberstack-marketing --base main --head aeo/with-netlify --title "Add /with/netlify: Memberstack on a Netlify site" --body-file /private/tmp/claude-501/pr-netlify.md 2>&1 | tail -1',
      },
      risk: 'high',
    }),
    {},
    'plz add to your list, and keep going thx'
  ),
  scenario(
    'agents-approval-real-push-after',
    'real card after: a push',
    'The question names what happens, For quotes the message the turn answered, the command is behind Details.',
    card({
      title: 'Push branch aeo/with-netlify?',
      action: 'Run a command',

      tool: 'Bash',
      detail:
        'cd "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/scratchpad/wt-netlify" && git log --oneline -1 && git push origin HEAD:refs/heads/aeo/with-netlify 2>&1 | tail -1 && cat > /private/tmp/claude-501/pr-netlify.md <<\'EOF\'\nA new page for Netlify-hosted sites. It shows how to add sign-up, login, Stripe plans and members-only pages with Memberstack\'s script and data attributes. Netlify facts come from its docs, read December 9, 2026: deploying a folder or repo, environment variables, Snippet Injection, and `*.netlify.app` domains. The Memberstack script and attributes are Memberstack\'s documented custom-HTML path.\n\nNot tested on a live Netlify site yet. Typecheck, lint and the production build pass.\n\nReviewer: Magnaem-a\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)\nEOF\ncd /Users/juliangalluzzo/Desktop/Projects/memberstack-marketing && gh pr create -R Memberstack/memberstack-marketing --base main --head aeo/with-netlify --title "Add /with/netlify: Memberstack on a Netlify site" --body-file /private/tmp/claude-501/pr-netlify.md 2>&1 | tail -1',
      input: {
        command:
          'cd "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/scratchpad/wt-netlify" && git log --oneline -1 && git push origin HEAD:refs/heads/aeo/with-netlify 2>&1 | tail -1 && cat > /private/tmp/claude-501/pr-netlify.md <<\'EOF\'\nA new page for Netlify-hosted sites. It shows how to add sign-up, login, Stripe plans and members-only pages with Memberstack\'s script and data attributes. Netlify facts come from its docs, read December 9, 2026: deploying a folder or repo, environment variables, Snippet Injection, and `*.netlify.app` domains. The Memberstack script and attributes are Memberstack\'s documented custom-HTML path.\n\nNot tested on a live Netlify site yet. Typecheck, lint and the production build pass.\n\nReviewer: Magnaem-a\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)\nEOF\ncd /Users/juliangalluzzo/Desktop/Projects/memberstack-marketing && gh pr create -R Memberstack/memberstack-marketing --base main --head aeo/with-netlify --title "Add /with/netlify: Memberstack on a Netlify site" --body-file /private/tmp/claude-501/pr-netlify.md 2>&1 | tail -1',
      },
      risk: 'high',
    }),
    {},
    'plz add to your list, and keep going thx'
  ),
  scenario(
    'agents-approval-real-pr-before',
    'real card before: a pull request',
    'Today’s card for a pull request: “Run a command” and the raw command.',
    card({
      title: 'Run a command',
      tool: 'Bash',
      detail:
        'cd /private/tmp/claude-501/-Users-juliangalluzzo-Library-Application-Support-Mogbot-agents-cb02a1c61c4442c48dc9d52ea5683e3e/92cd1335-7d0a-4529-bed7-5fba0c5f39fa/scratchpad/wtaeo && gh pr create -R Memberstack/memberstack-marketing --base seo/aeo --head seo/comparisons --title "Comparison pages: real tables, sources and a new alternatives hub" --body-file "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/pr-drafts/aeo-comparisons-body.md" --reviewer Magnaem-a',
      input: {
        command:
          'cd /private/tmp/claude-501/-Users-juliangalluzzo-Library-Application-Support-Mogbot-agents-cb02a1c61c4442c48dc9d52ea5683e3e/92cd1335-7d0a-4529-bed7-5fba0c5f39fa/scratchpad/wtaeo && gh pr create -R Memberstack/memberstack-marketing --base seo/aeo --head seo/comparisons --title "Comparison pages: real tables, sources and a new alternatives hub" --body-file "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/pr-drafts/aeo-comparisons-body.md" --reviewer Magnaem-a',
      },
      risk: 'high',
    }),
    {},
    'Send it again'
  ),
  scenario(
    'agents-approval-real-pr-after',
    'real card after: a pull request',
    'The question names what happens, For quotes the message the turn answered, the command is behind Details.',
    card({
      title:
        'Open pull request \u201cComparison pages: real tables, sources and a new alternative\u2026\u201d in Memberstack/memberstack-marketing?',
      action: 'Run a command',

      tool: 'Bash',
      detail:
        'cd /private/tmp/claude-501/-Users-juliangalluzzo-Library-Application-Support-Mogbot-agents-cb02a1c61c4442c48dc9d52ea5683e3e/92cd1335-7d0a-4529-bed7-5fba0c5f39fa/scratchpad/wtaeo && gh pr create -R Memberstack/memberstack-marketing --base seo/aeo --head seo/comparisons --title "Comparison pages: real tables, sources and a new alternatives hub" --body-file "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/pr-drafts/aeo-comparisons-body.md" --reviewer Magnaem-a',
      input: {
        command:
          'cd /private/tmp/claude-501/-Users-juliangalluzzo-Library-Application-Support-Mogbot-agents-cb02a1c61c4442c48dc9d52ea5683e3e/92cd1335-7d0a-4529-bed7-5fba0c5f39fa/scratchpad/wtaeo && gh pr create -R Memberstack/memberstack-marketing --base seo/aeo --head seo/comparisons --title "Comparison pages: real tables, sources and a new alternatives hub" --body-file "/Users/juliangalluzzo/Library/Application Support/Mogbot/agents/cb02a1c61c4442c48dc9d52ea5683e3e/pr-drafts/aeo-comparisons-body.md" --reviewer Magnaem-a',
      },
      risk: 'high',
    }),
    {},
    'Send it again'
  ),
  scenario(
    'agents-approval-real-commit-before',
    'real card before: a local commit',
    'Today’s card for a local commit: “Run a command” and the raw command.',
    card({
      title: 'Run a command',
      tool: 'Bash',
      detail:
        'cd ~/ShipStudio/na-ws-off && git add -A src api public vercel.json && git status --short | grep -v "^[MRA] " ; git commit -q -m "Take WorkSpan off the site until Chase approves it in writing\n\nJulian, 2026-12-09. The case study page no longer routes (kept as\nsrc/pages/work/_workspan.astro) and /work/workspan redirects to /work.\nThe entry stays in src/data/work.ts with hidden: true, so the /work\nlisting, homepage, marquee, /process and prev/next ring all drop it.\nAlso off: the homepage featured card, the technical-team and\nwebflow-migration proof sections and hero links, the migrations page\ncase card and FAQ lines, the ask-bot answer, the migration checker\'s\ncomparison (now an unnamed 400-page client site), llms.txt and the\ngenerated facts and knowledge.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && git log --oneline -1 && git fetch -q origin && git merge-base --is-ancestor origin/main HEAD && echo ff-ok',
      input: {
        command:
          'cd ~/ShipStudio/na-ws-off && git add -A src api public vercel.json && git status --short | grep -v "^[MRA] " ; git commit -q -m "Take WorkSpan off the site until Chase approves it in writing\n\nJulian, 2026-12-09. The case study page no longer routes (kept as\nsrc/pages/work/_workspan.astro) and /work/workspan redirects to /work.\nThe entry stays in src/data/work.ts with hidden: true, so the /work\nlisting, homepage, marquee, /process and prev/next ring all drop it.\nAlso off: the homepage featured card, the technical-team and\nwebflow-migration proof sections and hero links, the migrations page\ncase card and FAQ lines, the ask-bot answer, the migration checker\'s\ncomparison (now an unnamed 400-page client site), llms.txt and the\ngenerated facts and knowledge.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && git log --oneline -1 && git fetch -q origin && git merge-base --is-ancestor origin/main HEAD && echo ff-ok',
      },
      risk: 'high',
    }),
    {},
    'needs to be live within 150 seconds'
  ),
  {
    ...scenario(
      'agents-approval-real-commit-after',
      'real card after: a local commit',
      'No card: the commit was part of the ask and runs, with a line in What it did.',
      msg('agent', 'Working on it.', 3),
      {},
      'needs to be live within 150 seconds'
    ),
    requires: '.agent-chat',
  },
  // A plan whose push and deploy name their exact commands (ask_plan `command`).
  scenario(
    'agents-approval-plan-commands',
    'plan with each step’s command',
    'Three steps: under the push and the deploy their command in code type, middle shortened; the comment shows its exact words. Details (full width) opens every whole command.',
    card({
      title: 'Do these under your name?',
      tool: undefined,
      detail:
        '1. Push the pricing page (acme/site)\n   Runs: cd ~/ShipStudio/acme-site && git push origin pricing-page\n2. Deploy to production (acme-site)\n   Runs: cd ~/ShipStudio/acme-site && npx vercel deploy --prod --yes --scope acme-team\n3. Tell the team it’s live (#launch)\n   Exactly: “The new pricing page is live.”',
      summary: 'Push, deploy and tell the team',
      risk: 'high',
      plan: {
        actions: [
          {
            kind: 'push',
            target: 'acme/site',
            summary: 'Push the pricing page',
            command: 'cd ~/ShipStudio/acme-site && git push origin pricing-page',
          },
          {
            kind: 'deploy',
            target: 'acme-site',
            summary: 'Deploy to production',
            command:
              'cd ~/ShipStudio/acme-site && npx vercel deploy --prod --yes --scope acme-team',
          },
          {
            kind: 'post',
            target: '#launch',
            summary: 'Tell the team it’s live',
            text: 'The new pricing page is live.',
          },
        ],
        why: 'Pricing goes live tonight',
      },
    }),
    {},
    'push the pricing page live and tell the team'
  ),
];
