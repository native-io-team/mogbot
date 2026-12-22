import type { AgentMessage, Approval, SessionPrompt } from '@shipstudio/companion-protocol';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import {
  agentAccent,
  answerAccent,
  deriveAccent,
  LIGHT_ACCENT,
  switchColors,
} from '../src/lib/accent';
import { askingLine, commandLine } from '../src/lib/agents';
import { BROADER, broaderCaption, moreMessage, promptAnswers } from '../src/lib/answers';
import { readBrand } from '../src/lib/brand';
import { agentTints, APPEARANCES, contrast, luminance, palettes } from '../src/lib/theme';
import { PromptCard } from '../src/components/PromptCard';
import {
  ARM_CAP_MS,
  ARM_MS,
  Receipt,
  ReviewOnMacCard,
  useArmed,
} from '../src/components/ApprovalCard';
import { CopyCard, keptLine } from '../src/components/copy';
import { inFlight } from '../src/lib/once';
import { useApp } from '../src/lib/store';
import * as session from '../src/lib/session';
import type { WelcomeFrame } from '@shipstudio/companion-protocol';
import type { ReactElement } from 'react';
import { Text } from 'react-native';
import { agent } from './helpers';

// Reanimated's own mock needs its native module; the card only needs views and entering presets.
jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const preset: Record<string, unknown> = {};
  preset.duration = () => preset;
  preset.delay = () => preset;
  return {
    __esModule: true,
    default: { View },
    FadeIn: preset,
    FadeOut: preset,
    LinearTransition: preset,
  };
});
jest.mock('expo-haptics', () => ({}));
// The loops ask whether their screen is showing (lib/moving.ts).
jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('../src/lib/haptics', () => ({
  haptic: {
    light: jest.fn(),
    select: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock('../src/lib/session', () => ({
  answerApproval: jest.fn(),
  keepCopy: jest.fn(),
  discardCopy: jest.fn(),
  describeError: String,
}));

describe.each(APPEARANCES)('accent maths, %s', (appearance) => {
  const colors = palettes[appearance];
  const tints = agentTints[appearance];

  it('gives every agent colour an ink that reads on it', () => {
    for (const [key, hex] of Object.entries(tints)) {
      const a = agentAccent(key, appearance);
      expect(a.accent).toBe(hex);
      expect([colors.inkDark, colors.inkLight]).toContain(a.onAccent);
      // WCAG AA for the label on a primary button.
      expect(contrast(a.accent, a.onAccent)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('picks the higher-contrast ink, and falls back to the neutral accent for white or an unknown key', () => {
    expect(deriveAccent('#ffffff', colors).onAccent).toBe(colors.inkDark);
    expect(deriveAccent('#000000', colors).onAccent).toBe(colors.inkLight);
    expect(agentAccent('white', appearance).accent).toBe(colors.accentNeutral);
    expect(agentAccent('chartreuse', appearance).accent).toBe(colors.accentNeutral);
    expect(agentAccent(null, appearance).accent).toBe(colors.accentNeutral);
  });

  it('draws an approval’s Allow the same neutral accent for every agent', () => {
    const allow = answerAccent(appearance);
    expect(allow.accent).toBe(colors.accentNeutral);
    expect(contrast(allow.accent, allow.onAccent)).toBeGreaterThanOrEqual(4.5);
    // Not the error red, not the warning amber: an answer never borrows an outcome's colour.
    for (const outcome of [tints.red, tints.amber, colors.accentError, colors.accentWarning]) {
      expect(allow.accent).not.toBe(outcome);
    }
  });
});

describe('switch contrast', () => {
  it('darkens the thumb on a light accent, so on never looks like off', () => {
    const colors = palettes.dark;
    const white = switchColors(agentAccent('white', 'dark'), true, colors);
    expect(luminance(colors.accentNeutral)).toBeGreaterThan(LIGHT_ACCENT);
    expect(white.thumbColor).toBe(colors.inkDark);
    expect(contrast(white.thumbColor, white.trackColor.true)).toBeGreaterThanOrEqual(3);
    // iOS 26 ignores the thumb colour: the white thumb must still stand out on the track…
    expect(contrast(colors.inkLight, white.trackColor.true)).toBeGreaterThanOrEqual(3);
    // …and on must still look different from off.
    expect(contrast(white.trackColor.true, white.trackColor.false)).toBeGreaterThanOrEqual(1.5);
  });

  it.each(APPEARANCES)(
    'keeps the white thumb on a dark accent, and when off (%s)',
    (appearance) => {
      const colors = palettes[appearance];
      for (const key of [...Object.keys(agentTints[appearance]), 'white']) {
        const off = switchColors(agentAccent(key, appearance), false, colors);
        expect(off.thumbColor).toBe(colors.inkLight);
        expect(off.trackColor.false).toBe(colors.surfaceSelected);
      }
      expect(switchColors(agentAccent('blue', appearance), true, colors).thumbColor).toBe(
        colors.inkLight
      );
    }
  );

  it.each(APPEARANCES)(
    'keeps on distinct from the thumb and from off, for every colour (%s)',
    (appearance) => {
      const colors = palettes[appearance];
      for (const key of [...Object.keys(agentTints[appearance]), 'white']) {
        const on = switchColors(agentAccent(key, appearance), true, colors);
        expect(contrast(on.thumbColor, on.trackColor.true)).toBeGreaterThan(1.5);
        // iOS 26 paints its own white thumb whatever we ask: it must still show on the track.
        expect(contrast(colors.inkLight, on.trackColor.true)).toBeGreaterThan(1.5);
        expect(contrast(on.trackColor.true, on.trackColor.false)).toBeGreaterThan(1.5);
      }
    }
  );

  it('uses the accent itself as the on-track in light, where every accent is deep', () => {
    for (const key of [...Object.keys(agentTints.light), 'white']) {
      const a = agentAccent(key, 'light');
      expect(switchColors(a, true, palettes.light).trackColor.true).toBe(a.accent);
    }
  });
});

describe('prompt answers', () => {
  const prompt = (labels: [string, 'allow' | 'deny' | 'other'][]) =>
    ({ options: labels.map(([label, role]) => ({ label, role, keys: [] })) }) as Pick<
      SessionPrompt,
      'options'
    >;

  it('puts Deny | Allow first and everything broader behind ⋯', () => {
    const a = promptAnswers(
      prompt([
        ['Yes', 'allow'],
        ['Yes, allow all edits during this session', 'allow'],
        ['No, and tell Claude what to do differently', 'deny'],
      ])
    );
    expect(a.deny?.index).toBe(2);
    expect(a.allow?.index).toBe(0);
    expect(a.more.map((o) => o.index)).toEqual([1]);
    expect(a.listed).toEqual([]);
  });

  it('lists a plain menu’s options as they come', () => {
    const a = promptAnswers(
      prompt([
        ['Light', 'other'],
        ['Dark', 'other'],
      ])
    );
    expect(a.deny).toBeUndefined();
    expect(a.more).toEqual([]);
    expect(a.listed.map((o) => o.option.label)).toEqual(['Light', 'Dark']);
  });

  it('says what a broader answer covers', () => {
    expect(BROADER.test('Yes, and don’t ask again for npm test')).toBe(true);
    expect(BROADER.test('Yes')).toBe(false);
    const untilClosed =
      'Lets it make edits without asking, in every folder it works in, until Claude Code is closed.';
    expect(broaderCaption('Yes, allow all edits during this session')).toBe(untilClosed);
    // The desk's own words for it (decisions.rs), and an older desk's.
    expect(BROADER.test('Allow all edits until Claude Code is closed')).toBe(true);
    expect(broaderCaption('Allow all edits until Claude Code is closed')).toBe(untilClosed);
    expect(broaderCaption('Allow all edits in demo-site for this conversation')).toBe(untilClosed);
    expect(broaderCaption("Yes, and don't ask again for npm test")).toBe(
      'Lets it do this without asking again, not just this once.'
    );
    expect(broaderCaption('Yes to all')).toBe('Covers more than this one request.');
    expect(moreMessage([])).toBeUndefined();
  });
});

describe('command previews', () => {
  it('says what a command does, in words', () => {
    expect(commandLine('cp -r export/icons public/')).toBe('Wants to copy files');
    expect(commandLine('cd acme-site && pnpm install')).toBe('Wants to install packages');
    expect(commandLine('NODE_ENV=production npm run build')).toBe(
      'Wants to run its “build” script'
    );
    expect(commandLine('git push origin main')).toBe('Wants to push commits');
    expect(commandLine('sudo rm -rf dist')).toBe('Wants to delete files');
    expect(commandLine('ffmpeg -i a.mov a.mp4')).toBe('Wants to run “ffmpeg”');
  });

  it('previews a command by its title when the title already says it in words', () => {
    expect(
      askingLine({
        title: 'Write files outside its folder',
        detail: 'cp -r export/icons ~/ShipStudio/acme-site/public/icons',
        tool: 'Bash',
      })
    ).toBe('Write files outside its folder');
  });

  it('never names only the harmless start of a chain', () => {
    expect(commandLine('ls && rm -rf ~')).toBe('Wants to look through files, and more');
  });
});

describe('brand', () => {
  it('reads brand.json from the app config, with a neutral fallback', () => {
    expect(readBrand({ brand: { name: 'X', slug: 'x', repository: 'https://e.x' } })).toEqual({
      name: 'X',
      slug: 'x',
      repository: 'https://e.x',
    });
    expect(readBrand(undefined).repository).toBe('');
    expect(readBrand({ brand: { name: 3 } }).name).toBe('the desktop app');
  });
});

describe('PromptCard', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const sessionPrompt = {
    sessionId: 's1',
    project: '/Users/me/ShipStudio/acme-site',
    tab: 1,
    kind: 'permission',
    owner: { id: 'a', name: agent().name },
    options: [
      { label: 'Yes', role: 'allow', keys: ['1'] },
      { label: 'Yes, allow all edits during this session', role: 'other', keys: ['2'] },
      { label: 'No', role: 'deny', keys: ['3'] },
    ],
  } as unknown as SessionPrompt;
  const approval: Approval = {
    requestId: 'r1',
    title: 'Do you want to make this edit to Hero.tsx?',
    detail: '',
    status: 'pending',
    prompt: sessionPrompt,
  };
  const message = {
    id: 'm1',
    agentId: 'a',
    ts: 1,
    kind: 'approval',
    text: '',
    approval,
  } as AgentMessage;

  it('shows ⋯ · Deny · Allow, the neutral Allow last, and keeps the broader answer behind ⋯', async () => {
    await render(
      <PromptCard
        message={message}
        approval={approval}
        prompt={sessionPrompt}
        agent={agent()}
        onError={() => {}}
      />
    );
    await act(() => jest.advanceTimersByTime(ARM_MS + 50));
    const answers = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string);
    expect(answers).toEqual(['More answers', 'Deny', 'Allow']);
    // Whose task and where, never the tab's engine and number.
    expect(screen.getByText(`${agent().name} · in acme-site`)).toBeTruthy();
    expect(screen.queryByText(/Claude Code \d/)).toBeNull();
    expect(screen.queryByText('Yes, allow all edits during this session')).toBeNull();
  });
});

const proposal = (key: string, name: string, role: string) => ({
  key,
  name,
  role,
  instructions: '',
  memory: '',
  routines: [],
  logins: [],
});

describe('an import review card', () => {
  const approval = {
    requestId: 'r1',
    title: 'Bring in 2 agents from Grok',
    detail:
      "Finance · Money\nTravel · Trips\nReview on your Mac: each agent's instructions are shown there, and nothing is created until you import them.",
    status: 'pending',
    connector: {
      kind: 'review',
      talkId: 't',
      source: 'Grok',
      review: {
        proposals: [
          proposal('finance', 'Finance', 'Money'),
          {
            ...proposal('travel', 'Travel', 'Trips'),
            clash: { agentId: 'a2', name: 'Trips', role: 'Old trips', instructions: '' },
          },
        ],
      },
    },
  } as Approval;

  it('names the agents from the card’s data, says where to go, with nothing to press', async () => {
    await render(<ReviewOnMacCard approval={approval} />);
    expect(screen.getByText('Finance · Money')).toBeTruthy();
    expect(screen.getByText('Travel · Trips · replaces your Trips')).toBeTruthy();
    expect(screen.getByText('From Grok · on your computer')).toBeTruthy();
    // Once: the source says where, the note says why, never the desktop's sentence twice.
    expect(screen.queryByText(/Review on your Mac/)).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByText('Allow')).toBeNull();
  });

  it('answered, keeps who it was about behind its receipt', async () => {
    await render(<ReviewOnMacCard approval={{ ...approval, status: 'allowed' }} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('a receipt with nothing more to show is a plain line: no press, no promise of detail', async () => {
    await render(<Receipt status="expired" title="Run a command" outcome="Not answered in time" />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByLabelText('Not answered in time. Run a command')).toBeTruthy();
  });
});

describe('answering once', () => {
  it('lets one answer through while it is in flight, and the next after it settles', async () => {
    const guard = inFlight();
    let finish = () => {};
    const run = jest.fn(() => new Promise<void>((r) => (finish = r)));
    const first = guard(run);
    // A second tap in the same frame: nothing sent.
    await expect(guard(run)).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await first;
    void guard(run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('frees itself after a failure, so the answer can be tried again', async () => {
    const guard = inFlight();
    await expect(guard(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    await expect(guard(() => Promise.resolve(1))).resolves.toBe(1);
  });
});

describe('useArmed', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function Probe({ layout }: { layout: string }) {
    return <Text testID="armed">{String(useArmed(true, layout))}</Text>;
  }
  const armed = () => screen.getByTestId('armed').props.children as string;

  it('goes inert again for a beat whenever the card’s layout changes', async () => {
    const view = await render(<Probe layout="full" />);
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(ARM_MS));
    expect(armed()).toBe('true');
    await view.rerender(<Probe layout="compact" />);
    // The same render that changes the layout disarms it: no live frame in between.
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(ARM_MS - 1));
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(1));
    expect(armed()).toBe('true');
  });

  /** Change shape every `every` ms for `total` ms; what `armed` said just before each change. */
  const flip = async (
    view: { rerender: (n: ReactElement) => unknown },
    every: number,
    total: number
  ) => {
    const seen: { at: number; live: string }[] = [];
    for (let t = 0; t < total; t += every) {
      await view.rerender(<Probe layout={(t / every) % 2 ? 'full' : 'pinned'} />);
      await act(() => jest.advanceTimersByTime(every));
      seen.push({ at: t + every, live: armed() });
    }
    return seen;
  };

  it('every change waits a full beat, back to an earlier shape included', async () => {
    const view = await render(<Probe layout="full" />);
    await act(() => jest.advanceTimersByTime(ARM_CAP_MS));
    await view.rerender(<Probe layout="pinned" />);
    await act(() => jest.advanceTimersByTime(ARM_MS - 1));
    // Back to a shape that was live before: another answer may be under the thumb.
    await view.rerender(<Probe layout="full" />);
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(ARM_MS - 1));
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(1));
    expect(armed()).toBe('true');
  });

  it('a card that never stops changing holds its answers back for the cap, no longer (#112)', async () => {
    const view = await render(<Probe layout="full" />);
    const seen = await flip(view, 150, 6000);
    expect(seen.filter((s) => s.at < ARM_CAP_MS).every((s) => s.live === 'false')).toBe(true);
    expect(seen.filter((s) => s.at > ARM_CAP_MS).every((s) => s.live === 'true')).toBe(true);
  });

  it('just slower than the beat counts as never stopping too', async () => {
    const view = await render(<Probe layout="full" />);
    await flip(view, ARM_MS + 50, 4050);
    // The very render that changes it stays live: no blink an Allow could fall into.
    await view.rerender(<Probe layout="another" />);
    expect(armed()).toBe('true');
  });

  it('once it has settled, the next change waits again', async () => {
    const view = await render(<Probe layout="full" />);
    await flip(view, 150, 3000);
    expect(armed()).toBe('true');
    await act(() => jest.advanceTimersByTime(2 * ARM_MS));
    await view.rerender(<Probe layout="rotated" />);
    expect(armed()).toBe('false');
    await act(() => jest.advanceTimersByTime(ARM_MS));
    expect(armed()).toBe('true');
  });
});

describe('CopyCard: Keep / Discard on the phone', () => {
  const PROJECT = '/Users/me/ShipStudio/acme-site';
  const COPY = { id: 'copy-1', path: '/Users/me/ShipStudio/.worktrees/acme-site/x', branch: 'a/x' };
  const withCopy = (stuck?: object) =>
    agent({
      copy: {
        ...COPY,
        project: PROJECT,
        base: 'abc',
        baseBranch: 'main',
        createdAt: 1,
        deps: true,
        ...(stuck ? { stuck } : {}),
      },
    } as never);

  beforeEach(() => {
    useApp.setState({
      welcome: { methods: ['agents.keepCopy'] } as unknown as WelcomeFrame,
      link: { kind: 'connected' } as never,
      projects: [{ name: 'Acme Site', path: PROJECT }] as never,
    });
    (session.keepCopy as jest.Mock)
      .mockReset()
      .mockResolvedValue({ outcome: 'kept', files: 1, branch: 'main' });
  });

  it('is a card: the project by its own name, Discard then the neutral Keep', async () => {
    await render(<CopyCard agent={withCopy()} copy={COPY} project={PROJECT} onError={() => {}} />);
    expect(screen.getByText('Changes are ready')).toBeTruthy();
    expect(screen.getByText('On a copy of Acme Site · Acme Site itself is unchanged')).toBeTruthy();
    const answers = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string);
    expect(answers).toEqual(['Discard', 'Keep changes']);
  });

  it('shows what stopped the last Keep from the agent’s copy, so a remount keeps it', async () => {
    const stuck = { outcome: 'conflict', files: ['style.css'] };
    const view = await render(
      <CopyCard agent={withCopy(stuck)} copy={COPY} project={PROJECT} onError={() => {}} />
    );
    const line = keptLine('Acme Site', agent().name, stuck as never);
    expect(screen.getByText(line)).toBeTruthy();
    await view.unmount();
    await render(
      <CopyCard agent={withCopy(stuck)} copy={COPY} project={PROJECT} onError={() => {}} />
    );
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('on another branch, the button names it and keeps there only when pressed', async () => {
    await render(
      <CopyCard
        agent={withCopy({ outcome: 'otherBranch', current: 'feature', base: 'main' })}
        copy={COPY}
        project={PROJECT}
        onError={() => {}}
      />
    );
    // No version (branch) names on the card: the desk's words.
    expect(screen.getByText(/has moved on to another version since/)).toBeTruthy();
    expect(screen.queryByText(/feature|main/)).toBeNull();
    const keepButton = screen
      .getAllByRole('button')
      .find((b) => b.props.accessibilityLabel === 'Keep there too');
    await fireEvent.press(keepButton!);
    expect(session.keepCopy).toHaveBeenCalledWith(agent().id, 'copy-1', 'feature');
  });

  it('a double-tap on Keep asks the Mac once', async () => {
    let settle: (v: unknown) => void = () => {};
    (session.keepCopy as jest.Mock).mockReturnValue(new Promise((r) => (settle = r)));
    await render(<CopyCard agent={withCopy()} copy={COPY} project={PROJECT} onError={() => {}} />);
    const keepButton = screen
      .getAllByRole('button')
      .find((b) => b.props.accessibilityLabel === 'Keep changes')!;
    // Both taps land before a render: only the synchronous guard can stop the second.
    await Promise.all([fireEvent.press(keepButton), fireEvent.press(keepButton)]);
    expect(session.keepCopy).toHaveBeenCalledTimes(1);
    await act(() => {
      settle({ outcome: 'kept', files: 1, branch: 'main' });
      return Promise.resolve();
    });
  });
});
