import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { PhoneTestPush } from './PhoneTestPush';
import { testPushLine, TEST_PUSH_COPY, type TestPush } from '../../lib/companion';

const accepted: TestPush = { deviceId: 'dev_1', name: 'Sam’s iPhone', outcome: 'accepted' };
const noToken: TestPush = {
  deviceId: 'dev_2',
  name: 'Pixel',
  outcome: 'not_sent',
  reason: 'This phone hasn’t handed over a notification token.',
};
const refused: TestPush = {
  deviceId: 'dev_3',
  name: 'iPad',
  outcome: 'not_accepted',
  reason: 'Push service answered 502 provider (provider: ExpiredProviderToken).',
};

afterEach(() => clearMocks());

const button = () => screen.getByRole<HTMLButtonElement>('button');

describe('testPushLine', () => {
  it('says accepted by the service, never delivered', () => {
    const line = testPushLine(accepted);
    expect(line).toBe(
      'Sam’s iPhone: accepted by the notification service. That doesn’t confirm it arrived, so check the phone.'
    );
    for (const r of [accepted, noToken, refused])
      expect(testPushLine(r).toLowerCase()).not.toContain('delivered');
  });

  it('gives the reason the computer or the service gave', () => {
    expect(testPushLine(noToken)).toBe(
      'Pixel: not sent. This phone hasn’t handed over a notification token.'
    );
    expect(testPushLine(refused)).toBe(
      'iPad: not accepted by the notification service. Push service answered 502 provider (provider: ExpiredProviderToken).'
    );
  });
});

describe('PhoneTestPush', () => {
  it('starts as one neutral button with no result', () => {
    render(<PhoneTestPush />);
    expect(button().textContent).toBe(TEST_PUSH_COPY.button);
    expect(button().disabled).toBe(false);
    expect(button().className).toContain('button--secondary');
    expect(button().className).not.toContain('button--primary');
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('is disabled while the panel is busy', () => {
    render(<PhoneTestPush disabled />);
    expect(button().disabled).toBe(true);
  });

  it('says Sending… while it waits, then one line per phone', async () => {
    let answer: (v: TestPush[]) => void = () => undefined;
    const calls: unknown[] = [];
    mockIPC((cmd, args) => {
      if (cmd !== 'companion_test_push') throw new Error(`unexpected ${cmd}`);
      calls.push(args);
      return new Promise<TestPush[]>((resolve) => (answer = resolve));
    });
    render(<PhoneTestPush />);
    fireEvent.click(button());
    await waitFor(() => expect(button().textContent).toBe(TEST_PUSH_COPY.sending));
    expect(button().disabled).toBe(true);
    expect(calls).toEqual([{ deviceId: null }]);

    answer([accepted, noToken, refused]);
    await waitFor(() => expect(button().textContent).toBe(TEST_PUSH_COPY.button));
    const lines = Array.from(screen.getByRole('status').querySelectorAll('p'));
    expect(lines.map((p) => p.textContent)).toEqual([accepted, noToken, refused].map(testPushLine));
    expect(lines.map((p) => p.getAttribute('data-outcome'))).toEqual([
      'accepted',
      'not_sent',
      'not_accepted',
    ]);
    expect(button().disabled).toBe(false);
  });

  it('says so when no phone is paired', async () => {
    mockIPC(() => []);
    render(<PhoneTestPush />);
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(TEST_PUSH_COPY.none));
  });

  it('shows a failed command as an error line', async () => {
    mockIPC(() => {
      throw new Error('The app is shutting down.');
    });
    render(<PhoneTestPush />);
    fireEvent.click(button());
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('The app is shutting down.')
    );
  });
});
