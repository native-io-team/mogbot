import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { Kanvas } from './Kanvas';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('routes only the embedded board to the selected project and returns conflicts', async () => {
  const { container } = render(<Kanvas projectPath="/projects/demo" />);
  container.querySelector('dialog')!.showModal = vi.fn();
  fireEvent.click(screen.getByRole('button', { name: 'Kanvas' }));
  const frame = screen.getByTitle('Kanvas project board');
  if (!(frame instanceof HTMLIFrameElement) || !frame.contentWindow)
    throw new Error('Missing project board frame');
  expect(frame.srcdoc).toContain('else await open(serverStore());');
  expect(frame.srcdoc).toContain('parent.postMessage');
  const source: Window = frame.contentWindow;
  const reply = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  const data = { id: 12, kanvas: true, body: '{}', expected: 'old' };
  window.dispatchEvent(new MessageEvent('message', { source: window, data }));
  expect(invoke).not.toHaveBeenCalled();
  const result = [409, '{"tasks":[]}', 'new'];
  vi.mocked(invoke).mockResolvedValueOnce(result);
  window.dispatchEvent(new MessageEvent('message', { source, data }));
  expect(invoke).toHaveBeenCalledWith('kanvas_board', {
    projectPath: '/projects/demo',
    body: '{}',
    expected: 'old',
  });
  await waitFor(() => expect(reply).toHaveBeenCalledWith({ id: 12, result }, '*'));
});
