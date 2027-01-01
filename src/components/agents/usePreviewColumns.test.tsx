import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  AgentPreviewProvider,
  useAgentPreview,
  useAgentPreviewRequest,
  usePanelRoom,
  usePreviewRoom,
} from './AgentPreviewContext';
import { usePreviewColumns } from './usePreviewColumns';

it('loans the preview slot to activity and restores the same request without reopening', () => {
  const { result } = renderHook(
    () => {
      const preview = useAgentPreview()!;
      const panel = usePanelRoom()!;
      const request = useAgentPreviewRequest();
      const [measure, style] = usePreviewColumns(!!request, usePreviewRoom());
      return { preview, panel, request, measure, style };
    },
    { wrapper: AgentPreviewProvider }
  );
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientWidth', { value: 1143 });
  act(() => {
    result.current.measure(el);
    result.current.preview.open('a', 'site');
  });
  const initial = result.current.request;
  expect(initial).not.toBeNull();
  expect(result.current.style).toHaveProperty('--agents-preview-fit');
  act(() => result.current.panel.setAsked(true));
  expect(result.current.style).toHaveProperty('--agents-preview-display', 'none');
  act(() => result.current.panel.setAsked(false));
  expect(result.current.request).toBe(initial);
  expect(result.current.style).toHaveProperty('--agents-preview-fit');
  act(() => result.current.panel.setAsked(true));
  act(() => result.current.preview.openBrowser('a', 42));
  expect(result.current.panel.asked).toBe(false);
  expect(result.current.style).toHaveProperty('--agents-preview-fit');
});
