import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AppTour } from './AppTour';
it('opens Driver on first use, then only on replay', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k),
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  const visible = vi
    .spyOn(HTMLElement.prototype, 'getClientRects')
    .mockReturnValue([{ width: 100 }] as unknown as DOMRectList);
  vi.useFakeTimers();
  try {
    const first = render(<AppTour />);
    await vi.advanceTimersByTimeAsync(1600);
    expect(document.querySelector('.driver-popover-title')?.textContent).toContain('Welcome');
    first.unmount();
    const second = render(<AppTour />);
    await vi.advanceTimersByTimeAsync(1600);
    expect(document.querySelector('.driver-popover-title')).toBeNull();
    fireEvent.click(screen.getByText('Take a tour'));
    await vi.advanceTimersByTimeAsync(400);
    expect(document.querySelector('.driver-popover-title')?.textContent).toContain('Welcome');
    second.unmount();
  } finally {
    visible.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
