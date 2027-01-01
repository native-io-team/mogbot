/**
 * The phone, one screen per step: each tick is this Mac's own check, the
 * code gets its own screen, and a phone's request takes over whichever
 * screen is up, answered with a neutral Allow.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PhoneStatus } from '../../lib/companion';

const getPhoneStatus = vi.hoisted(() => vi.fn());
const getTailnetPhones = vi.hoisted(() => vi.fn());
const startPairing = vi.hoisted(() => vi.fn());
const decidePairing = vi.hoisted(() => vi.fn());
const getLinkQr = vi.hoisted(() => vi.fn());
const openUrl = vi.hoisted(() => vi.fn());
const signInAccount = vi.hoisted(() => vi.fn());
vi.mock('../../lib/companion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/companion')>();
  return {
    ...actual,
    getPhoneStatus,
    getTailnetPhones,
    startPairing,
    decidePairing,
    getLinkQr,
    signInAccount,
  };
});
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));

import {
  PanelStepShell,
  PhoneFlow,
  afterGetApp,
  prevPhoneStep,
  type PhoneFlowStep,
} from './PhoneFlow';
import { isPassedOver, nextStep, prevStep } from '../../lib/onboardingFlow';
import { SCAN_LINE } from '../../../packages/companion-protocol/src/pairWords';
import { PHONE_APP_STORE_URL } from '../../lib/phoneApp';
import { overrideRelayForHarness } from '../../lib/brand';
import { readPhoneRoute, savePhoneRoute } from '../../lib/account';

// These tests read the Tailscale path (a build with no relay); the relay's own tests opt in.
beforeEach(() => overrideRelayForHarness(false));
afterEach(() => overrideRelayForHarness(null));

const status = (over: Partial<PhoneStatus> = {}): PhoneStatus => ({
  enabled: true,
  running: true,
  serve: { state: 'on', url: 'https://mac.tail1.ts.net' },
  tailscale: { state: 'connected', dnsName: 'mac.tail1.ts.net', login: 'sam@example.com' },
  devices: [],
  pairing: { active: false },
  activity: {},
  methods: [],
  push: { available: false, enabled: false, withoutToken: [] },
  relay: { state: 'off', account: null },
  ...over,
});

function show(step: PhoneFlowStep) {
  const go = vi.fn();
  const onDone = vi.fn();
  render(
    <PhoneFlow
      step={step}
      go={go}
      onSkip={vi.fn()}
      onDone={onDone}
      doneLabel="Done"
      render={(s, view) => <PanelStepShell step={s} view={view} />}
    />
  );
  return { go, onDone };
}

describe('PhoneFlow', () => {
  beforeEach(() => {
    getPhoneStatus.mockReset().mockResolvedValue(status());
    getTailnetPhones.mockReset().mockResolvedValue([]);
    startPairing.mockReset().mockResolvedValue({
      link: 'x://pair?d=1',
      qr: { size: 21, modules: '0'.repeat(441) },
      expiresAt: Date.now() + 300_000,
    });
    decidePairing.mockReset().mockResolvedValue(undefined);
    getLinkQr.mockReset().mockResolvedValue({ size: 21, modules: '0'.repeat(441) });
    openUrl.mockReset().mockResolvedValue(undefined);
  });

  it('asks for the app on the person’s word, never a tick', () => {
    const { go } = show('phoneGetApp');
    expect(screen.queryByText(/Done\./)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I already have the app' }));
    expect(go).toHaveBeenCalledWith('phoneMacTailscale');
  });

  it('offers the App Store as the big button with a code of its link', async () => {
    show('phoneGetApp');
    fireEvent.click(screen.getByRole('button', { name: /Get it on the App Store/ }));
    expect(openUrl).toHaveBeenCalledWith(PHONE_APP_STORE_URL);
    expect(
      await screen.findByRole('img', { name: 'Download link for the phone app on the App Store' })
    ).toBeInTheDocument();
    expect(getLinkQr).toHaveBeenCalledWith(PHONE_APP_STORE_URL);
  });

  it('ticks Tailscale on this Mac from its own status, with the account', async () => {
    show('phoneMacTailscale');
    expect(await screen.findByText(/signed in as sam@example\.com/)).toBeInTheDocument();
  });

  it('names the Mac’s account for the phone, and ticks when a phone is on the tailnet', async () => {
    getTailnetPhones.mockResolvedValue([{ name: 'Sam’s iPhone', os: 'ios', online: true }]);
    show('phonePhoneTailscale');
    expect(await screen.findByText(/sign in as sam@example\.com/)).toBeInTheDocument();
    expect(await screen.findByText(/Sam’s iPhone is on your Tailscale/)).toBeInTheDocument();
  });

  it('shows the code alone with the phone’s own words', async () => {
    show('phoneScan');
    expect(await screen.findByRole('heading', { name: SCAN_LINE })).toBeInTheDocument();
    await waitFor(() => expect(startPairing).toHaveBeenCalledTimes(1));
  });

  // Tom's first install: the status read on arrival (pairing off) landed after
  // the code and threw it away, leaving a spinner until Back and forward again.
  it('keeps the first code although the status read before it says pairing is off', async () => {
    // Later reads take as long as a real one, so the screen draws the new code
    // while it still holds the read from before it.
    getPhoneStatus
      .mockReset()
      .mockResolvedValueOnce(status())
      .mockImplementation(
        () =>
          new Promise((done) => setTimeout(() => done(status({ pairing: { active: true } })), 50))
      );
    show('phoneScan');
    expect(
      await screen.findByRole('img', { name: /Pairing code for the/ }, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(startPairing).toHaveBeenCalledTimes(1);
  });

  it('tries again on its own when the code can’t be made yet', async () => {
    getPhoneStatus.mockReset().mockResolvedValue(status({ pairing: { active: true } }));
    const code = {
      link: 'x://pair?d=1',
      qr: { size: 21, modules: '0'.repeat(441) },
      expiresAt: Date.now() + 300_000,
    };
    startPairing
      .mockReset()
      .mockRejectedValueOnce(new Error('phone access is starting'))
      .mockResolvedValue(code);
    show('phoneScan');
    expect(
      await screen.findByRole('img', { name: /Pairing code for the/ }, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(startPairing).toHaveBeenCalledTimes(2);
  });

  it('a request takes the screen; Allow is the neutral answer and ends on Paired', async () => {
    getPhoneStatus.mockResolvedValue(
      status({
        pairing: {
          active: true,
          request: {
            id: 'r1',
            device: { name: 'Sam’s iPhone', platform: 'ios', appVersion: '1.0', build: 'official' },
            requestedAt: Date.now(),
            codeHint: 'K7Q2',
            replaces: [],
          },
        },
      })
    );
    const { go } = show('phoneAllow');
    const allow = await screen.findByRole('button', { name: 'Allow' });
    expect(allow.className).toMatch(/strong/);
    expect(allow.className).not.toMatch(/primary/);
    fireEvent.click(allow);
    await waitFor(() => expect(decidePairing).toHaveBeenCalledWith('r1', true, []));
    await waitFor(() => expect(go).toHaveBeenCalledWith('phonePaired'));
  });

  it('Back from an answer goes to the code', () => {
    expect(prevPhoneStep('phoneAllow')).toBe('phoneScan');
    expect(prevPhoneStep('phoneMacTailscale')).toBe('phoneGetApp');
    expect(prevPhoneStep('phoneGetApp')).toBeNull();
  });

  it('with the relay, the Tailscale screens are passed over both ways', () => {
    expect(afterGetApp(true)).toBe('phoneAccess');
    expect(afterGetApp(false)).toBe('phoneMacTailscale');
    expect(prevPhoneStep('phoneAccess', true)).toBe('phoneGetApp');
    expect(prevPhoneStep('phoneAccess', false)).toBe('phonePhoneTailscale');
    expect(isPassedOver('phoneMacTailscale', true)).toBe(true);
    expect(isPassedOver('agentsTailscale', true)).toBe(false);
    // The onboarding list reads the build's own brand: no relay in it yet.
    expect(nextStep('phoneGetApp')).toBe(
      isPassedOver('phoneMacTailscale') ? 'phoneAccess' : 'phoneMacTailscale'
    );
    expect(prevStep('phoneAccess')).toBe(
      isPassedOver('phonePhoneTailscale') ? 'phoneGetApp' : 'phonePhoneTailscale'
    );
  });
});

describe('PhoneFlow in a build with the relay', () => {
  beforeEach(() => {
    localStorage.clear();
    overrideRelayForHarness(true);
    getPhoneStatus.mockReset();
    getTailnetPhones.mockReset().mockResolvedValue([]);
    signInAccount.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => overrideRelayForHarness(null));

  it('not signed in: phone access is signing in, or Tailscale instead', async () => {
    getPhoneStatus.mockResolvedValue(status({ relay: { state: 'connected', account: null } }));
    const { go } = show('phoneAccess');
    expect(
      await screen.findByRole('heading', { name: 'Sign in so your phone can reach this Mac' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(signInAccount).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use my own Tailscale instead' }));
    expect(go).toHaveBeenCalledWith('phoneMacTailscale');
    expect(readPhoneRoute()).toBe('tailscale');
    // Tailscale's screens are back, both ways.
    expect(afterGetApp()).toBe('phoneMacTailscale');
    expect(prevPhoneStep('phoneAccess')).toBe('phonePhoneTailscale');
  });

  it('on Tailscale by choice: signing in is one click away', async () => {
    savePhoneRoute('tailscale');
    getPhoneStatus.mockResolvedValue(status({ relay: { state: 'connected', account: null } }));
    const { go } = show('phoneMacTailscale');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in instead' }));
    expect(go).toHaveBeenCalledWith('phoneAccess');
    expect(readPhoneRoute()).toBe('relay');
  });

  it('signed in and connected: phone access is Done', async () => {
    getPhoneStatus.mockResolvedValue(
      status({
        serve: { state: 'off' },
        relay: { state: 'connected', account: { id: 'u', email: 'sam@example.com' } },
      })
    );
    show('phoneAccess');
    expect(await screen.findByText(/Phone access is on/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Use my own Tailscale instead' })
    ).not.toBeInTheDocument();
  });
});
