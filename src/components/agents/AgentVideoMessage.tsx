/**
 * A sent video (#101, spec-video-attachments.md, state 4): the poster (its
 * first frame), a play control and the length. Play plays it here; one this
 * webview can't play says so, with Open beside it.
 *
 * @module components/agents/AgentVideoMessage
 */

import { useState } from 'react';
import { PlayIcon } from '@/components/icons';
import { Button } from '../primitives/Button';
import { attachmentUrl, type Agent, type Attachment } from '../../lib/agents';
import { formatDuration, videoWords } from '../../lib/videoAttachment';

interface Props {
  agent: Pick<Agent, 'home'>;
  video: Attachment;
  /** Open it in its own app (the way out when it can't play here). */
  onOpen: () => void;
}

export function AgentVideoMessage({ agent, video, onOpen }: Props) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const poster = video.frames?.[0];
  const posterUrl = poster
    ? attachmentUrl(agent.home, { ...video, path: poster, role: 'frame' })
    : undefined;
  const length = video.durationMs !== undefined ? formatDuration(video.durationMs / 1000) : null;

  if (failed) {
    return (
      <div className="agent-video-message" data-failed="">
        <span className="agent-video-message__note">{videoWords.cantPlay}</span>
        <Button size="compact" variant="secondary" onClick={onOpen}>
          {videoWords.open}
        </Button>
      </div>
    );
  }
  return (
    <div className="agent-video-message" data-playing={playing || undefined}>
      {playing ? (
        <video
          className="agent-video-message__player"
          src={attachmentUrl(agent.home, video)}
          poster={posterUrl}
          controls
          autoPlay
          playsInline
          onError={() => setFailed(true)}
        >
          {video.name}
        </video>
      ) : (
        <button
          type="button"
          className="agent-video-message__poster"
          onClick={() => setPlaying(true)}
          aria-label={length ? `Play ${video.name}, ${length}` : `Play ${video.name}`}
        >
          {posterUrl && <img src={posterUrl} alt="" decoding="async" />}
          <span className="agent-video-message__play" aria-hidden>
            <PlayIcon size={16} />
          </span>
          {length && <span className="agent-video-message__length">{length}</span>}
        </button>
      )}
    </div>
  );
}
