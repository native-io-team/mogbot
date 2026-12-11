import { getInspectSource, isPreviewOrigin } from './inspectStore';

/**
 * Whether a window message came from the preview: a localhost origin (the
 * preview is always served from one, see inspectStore), and either the one
 * preview frame the host is pinned to, or, when none is pinned, a frame this
 * document shows. The app's own frame, a popup, and a frame nested inside the
 * preview are not the preview talking (MOG-14, MOG-15).
 */
export function isPreviewMessage(event: MessageEvent): boolean {
  if (!isPreviewOrigin(event.origin)) return false;
  const pinned = getInspectSource();
  if (pinned) return event.source === pinned;
  if (typeof document === 'undefined' || !event.source) return false;
  return Array.from(document.querySelectorAll('iframe')).some(
    (frame) => frame.contentWindow === event.source
  );
}
