/**
 * A video in the message box (#101, spec-video-attachments.md, states 1, 2,
 * 5, 6 and 8): a 64 px tile beside its name, what it is, and where it's at.
 * Each failure keeps its own words and only the action that fixes it.
 *
 * On the desk the file is copied in by the send itself, all or nothing, so
 * there is no upload to show or cut off (the phone's are its own).
 *
 * @module components/agents/AgentVideoChip
 */

import { CloseIcon, ResetIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { IconButton } from '../primitives/IconButton';
import { Progress } from '../primitives/Progress';
import {
  extensionOf,
  formatDuration,
  VIDEO_FRAMES,
  videoBytes,
  videoWords,
} from '../../lib/videoAttachment';

/** Where a picked video is: its frames, ready, or why it can't go. */
export type VideoStage =
  | { kind: 'frames'; done: number; of: number }
  | { kind: 'ready' }
  | { kind: 'failed'; why: 'tooBig' | 'cantRead' | 'macFull' };

export interface VideoDraft {
  /** Where the webview reads it: the picked file, or a dropped one's object URL. */
  url: string;
  /** Seconds, once the webview has read it. */
  duration?: number;
  /** The first frame, for the tile and the bubble. */
  posterUrl?: string;
  /** JPEGs in time order; empty when the webview had no pictures (file only). */
  frames?: Blob[];
  stage: VideoStage;
}

interface Props {
  name: string;
  size: number;
  video: VideoDraft;
  onRemove?: () => void;
  /** The Mac was full: send the message again (the file is copied in by the send). */
  onRetry?: () => void;
}

/** The line under the name and size: progress, or what went wrong. */
function statusLine(video: VideoDraft): { text: string; error?: boolean } | null {
  const s = video.stage;
  if (s.kind === 'frames') return { text: videoWords.taking(s.done, s.of || VIDEO_FRAMES) };
  if (s.kind === 'ready')
    return video.frames && video.frames.length === 0 ? { text: videoWords.noFrames } : null;
  if (s.why === 'tooBig') return { text: videoWords.tooBig, error: true };
  if (s.why === 'cantRead') return { text: videoWords.cantRead, error: true };
  return { text: videoWords.macFull, error: true };
}

export function AgentVideoChip({ name, size, video, onRemove, onRetry }: Props) {
  const s = video.stage;
  const unreadable = s.kind === 'failed' && (s.why === 'tooBig' || s.why === 'cantRead');
  const retry = s.kind === 'failed' && s.why === 'macFull';
  const status = statusLine(video);
  return (
    <li
      className="agent-video-chip"
      data-stage={s.kind}
      data-why={s.kind === 'failed' ? s.why : undefined}
    >
      <span
        className="agent-video-chip__tile"
        data-file={unreadable || !video.posterUrl ? '' : undefined}
      >
        {unreadable || !video.posterUrl ? (
          <>
            <span className="agent-video-chip__kind">
              {extensionOf(name).toUpperCase() || 'VIDEO'}
            </span>
            <span className="agent-video-chip__size">{videoBytes(size)}</span>
          </>
        ) : (
          <>
            <img className="agent-video-chip__poster" src={video.posterUrl} alt="" />
            {s.kind === 'frames' ? (
              <span className="agent-video-chip__veil" aria-hidden>
                <Progress
                  className="agent-video-chip__track"
                  value={s.done}
                  max={s.of || VIDEO_FRAMES}
                />
              </span>
            ) : retry ? (
              <span className="agent-video-chip__veil" data-retry="" aria-hidden>
                <ResetIcon size={16} />
              </span>
            ) : video.duration !== undefined ? (
              <span className="agent-video-chip__length">{formatDuration(video.duration)}</span>
            ) : null}
          </>
        )}
      </span>
      <span className="agent-video-chip__text">
        <span className="agent-video-chip__name">{name}</span>
        <span className="agent-video-chip__meta">{videoWords.meta(video.duration, size)}</span>
        {status && (
          <span
            className="agent-video-chip__status"
            data-error={status.error ? '' : undefined}
            role={status.error ? 'alert' : 'status'}
          >
            {status.text}
          </span>
        )}
        {retry && onRetry && (
          <Button
            size="compact"
            variant="secondary"
            className="agent-video-chip__retry"
            onClick={onRetry}
          >
            {videoWords.tryAgain}
          </Button>
        )}
      </span>
      {onRemove && (
        <IconButton
          variant="secondary"
          size="compact"
          className="agent-video-chip__remove"
          icon={<CloseIcon size={12} />}
          onClick={onRemove}
          aria-label={`Remove ${name}`}
        />
      )}
    </li>
  );
}
