/**
 * A caught error's toast must say whether the app meant to show it
 * (`expected`: a by-design refusal), or every such refusal is filed as a bug
 * (`useToasts.showToast` reports each error toast not marked so). These sites
 * are heavy to render, so each is held to the one rule that matters: a toast
 * built from a caught error passes `{ expected: isExpectedCommandError(e) }`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** `showToast(<formatted caught error>, 'error')` with nothing after the type. */
const BARE =
  /showToast\(\s*(?:formatCommandError\(asCommandError\(\w+\)\)|errMsg\(\w+\)|\w+\.message)\s*,\s*'error'\s*\)/g;

const bare = (path: string) => (readFileSync(path, 'utf8').match(BARE) ?? []).length;
const marks = (path: string) =>
  /isExpectedCommandError|toastFailure\(/.test(readFileSync(path, 'utf8'));

function holds(files: string[]) {
  for (const f of files) {
    expect(bare(f), `${f}: an error toast without the expected flag`).toBe(0);
    expect(marks(f), `${f}: never asks isExpectedCommandError`).toBe(true);
  }
}

describe('issue #99: approval cards answered after their request ended', () => {
  it('every place a card is answered marks an expected refusal', () => {
    holds([
      'src/components/agents/AgentChat.tsx',
      'src/components/agents/AgentRequests.tsx',
      'src/components/agents/AgentAdmin.tsx',
      'src/components/agents/AgentsTeamView.tsx',
      'src/components/agents/RoomChat.tsx',
      'src/components/agents/TeamSetupCard.tsx',
    ]);
  });
});

describe('issue #98: the Session panel’s project lookup', () => {
  it('a project that is no longer in your projects is an expected refusal', () => {
    holds(['src/components/workspace/SessionAgentChat.tsx']);
  });
});

describe('issue #86: a link to a local path outside the agent’s folder', () => {
  it('the refusal to open it is expected', () => {
    holds(['src/components/agents/useProseLinks.ts']);
  });
});

describe('issue #78: Keep / Discard on a copy', () => {
  it('a copy that left its own branch is an expected refusal', () => {
    holds(['src/components/agents/AgentCopy.tsx']);
  });
});

describe('issue #71: Remote access actions', () => {
  it('a cancelled admin prompt (lid closed) is an expected refusal', () => {
    holds(['src/components/remote/RemoteAccessModal.tsx', 'src/components/remote/parts.tsx']);
  });
});
