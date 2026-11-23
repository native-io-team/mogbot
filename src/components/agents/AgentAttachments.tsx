/**
 * Attachments on screen: the chips staged in the composer, the thumbnails and
 * file chips on a sent message, and the full-size view an image opens into.
 *
 * @module components/agents/AgentAttachments
 */

import { toastFailure } from '../../lib/toastFailure';
import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { CloseIcon, FileIcon, FileTextIcon, FolderOpenIcon, ImageIcon } from '@/components/icons';
import { IconButton } from '../primitives/IconButton';
import { GalleryLightbox, imagesOf, useImageViewer } from './AgentGallery';
import {
  attachmentUrl,
  formatBytes,
  isImageMime,
  openAttachment,
  REVEALED_INSTEAD,
  type Agent,
  type Attachment,
} from '../../lib/agents';
import { imagesIn, notPlaced, placedImages, splitAtImages } from '../../lib/inlineImages';
import { useOptionalToast } from '../../contexts/ToastContext';
import type { DraftAttachment } from './useComposerAttachments';
import { AgentVideoChip } from './AgentVideoChip';
import { AgentVideoMessage } from './AgentVideoMessage';

const isTextual = (mime: string) => mime.startsWith('text/') || mime === 'application/json';

/** "PDF", "CSV", "PNG": what a file is, at a glance. */
export function kindLabel(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return ext ? ext.slice(0, 4).toUpperCase() : 'File';
}

export function FileGlyph({ mime }: { mime: string }) {
  return isTextual(mime) || mime === 'application/pdf' ? (
    <FileTextIcon size={16} />
  ) : (
    <FileIcon size={16} />
  );
}

interface ComposerAttachmentsProps {
  items: DraftAttachment[];
  /** Absent once they're on their way (a message still sending shows them as they were). */
  onRemove?: (id: string) => void;
  /** A video the Mac had no room for: send the message again. */
  onRetry?: (id: string) => void;
  /** Each image's number, as its [Image N] says. Off for a sending message's leftovers. */
  numbered?: boolean;
}

/** Staged files above the text, each removable until it's sent. */
export function ComposerAttachments({
  items,
  onRemove,
  onRetry,
  numbered = true,
}: ComposerAttachmentsProps) {
  if (items.length === 0) return null;
  // Image N is the Nth image, as its [Image N] in the words says.
  const images = numbered ? imagesIn(items) : [];
  return (
    <ul className="agent-composer__attachments" aria-label="Attached files">
      {items.map((item) => {
        if (item.video) {
          return (
            <AgentVideoChip
              key={item.id}
              name={item.name}
              size={item.size}
              video={item.video}
              onRemove={onRemove && (() => onRemove(item.id))}
              onRetry={onRetry && (() => onRetry(item.id))}
            />
          );
        }
        const n = images.indexOf(item) + 1;
        return (
          <li
            key={item.id}
            className="agent-attachment-chip"
            data-kind={item.previewUrl ? 'image' : 'file'}
            title={`${n ? `Image ${n} · ` : ''}${item.name} · ${formatBytes(item.size)}`}
          >
            {item.previewUrl ? (
              <>
                <img
                  className="agent-attachment-chip__thumb"
                  src={item.previewUrl}
                  alt={n ? `Image ${n}: ${item.name}` : item.name}
                />
                {n > 0 && (
                  <span className="agent-attachment-chip__number" aria-hidden>
                    {n}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="agent-attachment-chip__glyph" aria-hidden>
                  <FileGlyph mime={item.mime} />
                </span>
                <span className="agent-attachment-chip__text">
                  <span className="agent-attachment-chip__name">{item.name}</span>
                  <span className="agent-attachment-chip__meta">
                    {kindLabel(item.name)} · {formatBytes(item.size)}
                  </span>
                </span>
              </>
            )}
            {onRemove && (
              <IconButton
                variant="secondary"
                size="compact"
                className="agent-attachment-chip__remove"
                icon={<CloseIcon size={12} />}
                onClick={() => onRemove(item.id)}
                aria-label={`Remove ${item.name}`}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface ComposerQuotesProps {
  quotes: string[];
  onRemove: (index: number) => void;
}

/** Passages quoted from replies, waiting to be sent ahead of the text. */
export function ComposerQuotes({ quotes, onRemove }: ComposerQuotesProps) {
  if (quotes.length === 0) return null;
  return (
    <ul className="agent-composer__quotes" aria-label="Quoted">
      {quotes.map((quote, index) => (
        <li key={`${index}-${quote.slice(0, 24)}`} className="agent-quote-chip">
          <span className="agent-quote-chip__text">{quote}</span>
          <IconButton
            variant="ghost"
            size="compact"
            className="agent-quote-chip__remove"
            icon={<CloseIcon size={12} />}
            onClick={() => onRemove(index)}
            aria-label="Remove quote"
            title="Remove quote"
          />
        </li>
      ))}
    </ul>
  );
}

/** What an image that can't be shown says, above its file name. */
export const IMAGE_UNAVAILABLE = 'Image not available';

/**
 * A file the agent (or you) shared, as a picture. Never an empty box: if the
 * file can't be loaded (gone from the agent's folder, or refused) it says so,
 * with the file's name. Not lazy: chat rows already skip off-screen work
 * (`content-visibility`), and a lazy image inside one could stay unloaded.
 */
export function AttachmentImage({
  agent,
  attachment,
  className,
  style,
  onLoad,
}: {
  agent: Pick<Agent, 'home'>;
  attachment: Attachment;
  className?: string;
  style?: CSSProperties;
  /** The picture's own size, once it has loaded (the lightbox zooms from it). */
  onLoad?: (natural: { width: number; height: number }) => void;
}) {
  const src = attachmentUrl(agent.home, attachment);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) {
    return (
      <span
        className={['agent-attachments__missing', className].filter(Boolean).join(' ')}
        role="img"
        aria-label={`${attachment.name}: ${IMAGE_UNAVAILABLE.toLowerCase()}`}
      >
        <ImageIcon size={16} />
        <span className="agent-attachments__missing-label">{IMAGE_UNAVAILABLE}</span>
        <span className="agent-attachments__missing-name">{attachment.name}</span>
      </span>
    );
  }
  return (
    <img
      className={className}
      src={src}
      alt={attachment.name}
      decoding="async"
      style={style}
      onLoad={(event) =>
        onLoad?.({
          width: event.currentTarget.naturalWidth,
          height: event.currentTarget.naturalHeight,
        })
      }
      onError={() => setFailedSrc(src)}
    />
  );
}

/** Open or reveal an attachment, with failures as a toast. */
export function useAttachmentOpener(agentId: string) {
  const { showToast } = useOptionalToast();
  return useCallback(
    async (attachment: Attachment, reveal = false) => {
      try {
        const done = await openAttachment(agentId, attachment.path, reveal);
        if (done === 'reveal' && !reveal) showToast(REVEALED_INSTEAD, 'info');
      } catch (error) {
        toastFailure(showToast, error);
      }
    },
    [agentId, showToast]
  );
}

function RevealButton({ name, onReveal }: { name: string; onReveal: () => void }) {
  return (
    <IconButton
      variant="secondary"
      size="compact"
      className="agent-attachments__reveal"
      icon={<FolderOpenIcon size={12} />}
      onClick={onReveal}
      aria-label={`Show ${name} in Finder`}
      title="Show in Finder"
    />
  );
}

interface MessageAttachmentsProps {
  agent: Agent;
  attachments: Attachment[];
  /** Whose message: yours sit against the right edge, the agent's against the left. */
  side?: 'user' | 'agent';
}

/** What a message carried: images as thumbnails, everything else as chips. */
export function MessageAttachments({ agent, attachments, side = 'user' }: MessageAttachmentsProps) {
  const open = useAttachmentOpener(agent.id);
  // A video's frames are for the agent: they show only in What it did (#101).
  const shown = attachments.filter((a) => a.role !== 'frame');
  const videos = shown.filter((a) => a.role === 'video');
  const images = shown.filter((a) => a.role !== 'video' && isImageMime(a.mime));
  const { view, viewer } = useImageViewer(agent, () => imagesOf(agent.id, images));
  const files = shown.filter((a) => a.role !== 'video' && !isImageMime(a.mime));

  return (
    <div className="agent-attachments" data-side={side}>
      {videos.map((video, i) => (
        <AgentVideoMessage
          key={`${i}:${video.path}`}
          agent={agent}
          video={video}
          onOpen={() => void open(video)}
        />
      ))}
      {images.length > 0 && (
        <div className="agent-attachments__images" data-count={Math.min(images.length, 3)}>
          {/* Index too: one file sent twice in a message is two thumbnails. */}
          {images.map((image, i) => (
            <span key={`${i}:${image.path}`} className="agent-attachments__item">
              <button
                type="button"
                className="agent-attachments__image"
                onClick={() => view(image)}
                aria-label={`View ${image.name}`}
                title={image.name}
              >
                <AttachmentImage agent={agent} attachment={image} />
              </button>
              <RevealButton name={image.name} onReveal={() => void open(image, true)} />
            </span>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="agent-attachments__files">
          {files.map((file, i) => (
            <span key={`${i}:${file.path}`} className="agent-attachments__item">
              <button
                type="button"
                className="agent-attachment-chip agent-attachment-chip--sent"
                onClick={() => void open(file)}
                title={`Open ${file.name}`}
              >
                <span className="agent-attachment-chip__glyph" aria-hidden>
                  <FileGlyph mime={file.mime} />
                </span>
                <span className="agent-attachment-chip__text">
                  <span className="agent-attachment-chip__name">{file.name}</span>
                  <span className="agent-attachment-chip__meta">
                    {kindLabel(file.name)} · {formatBytes(file.size)}
                  </span>
                </span>
              </button>
              <RevealButton name={file.name} onReveal={() => void open(file, true)} />
            </span>
          ))}
        </div>
      )}
      {viewer}
    </div>
  );
}

/**
 * Images at full size, with Open and Show in Finder: a gallery over `images`
 * (default: just `viewing`) that opens at `viewing`. The chat's own viewer is
 * `AgentGallery`; this is for surfaces outside it (the preview pane).
 */
export function AttachmentLightbox({
  agent,
  viewing,
  images,
  onClose,
}: {
  agent: Agent;
  viewing: Attachment | null;
  images?: readonly Attachment[];
  onClose: () => void;
}) {
  const list = useMemo(() => {
    if (!viewing) return [];
    const files = images?.some((f) => f.path === viewing.path) ? images : [viewing];
    return imagesOf(agent.id, files);
  }, [agent.id, viewing, images]);
  const [index, setIndex] = useState<number | null>(null);
  const start = viewing
    ? Math.max(
        0,
        list.findIndex((g) => g.file.path === viewing.path)
      )
    : 0;
  // A new picture opened from outside starts the gallery there.
  const [openedFor, setOpenedFor] = useState<Attachment | null>(null);
  if (openedFor !== viewing) {
    setOpenedFor(viewing);
    setIndex(null);
  }
  return (
    <GalleryLightbox
      opened={viewing ? { images: list, index: index ?? start } : null}
      agentOf={() => agent}
      onIndex={setIndex}
      onClose={onClose}
    />
  );
}

/**
 * A message's pictures where its words put them (`[Image N]`, lib/inlineImages):
 * `image(n)` draws image N there, `rest` / `restSending` are what the row
 * above the words still shows, and `viewer` is the full-size view when the
 * chat has none of its own.
 */
export function useBubbleImages(
  agent: Agent,
  text: string,
  attachments: Attachment[],
  sending?: DraftAttachment[]
) {
  const images = imagesIn(attachments);
  const drafts = sending ? imagesIn(sending) : [];
  const count = sending?.length ? drafts.length : images.length;
  const placed = placedImages(text, count);
  const { view, viewer } = useImageViewer(agent, () => imagesOf(agent.id, images));
  const image = (n: number): ReactNode => {
    if (sending?.length) {
      const draft = drafts[n - 1];
      return (
        <span key={`image-${n}`} className="agent-bubble__image" data-sending="">
          <img src={draft.previewUrl} alt={draft.name} />
        </span>
      );
    }
    const file = images[n - 1];
    return (
      <button
        key={`image-${n}`}
        type="button"
        className="agent-bubble__image"
        onClick={() => view(file)}
        aria-label={`View ${file.name}`}
        title={file.name}
      >
        <AttachmentImage agent={agent} attachment={file} />
      </button>
    );
  };
  return {
    count,
    image,
    viewer,
    rest: notPlaced(attachments, placed),
    restSending: sending ? notPlaced(sending, placed) : undefined,
  };
}

/** Words with the pictures put among them: each run of words drawn by `words`. */
export function WordsWithImages({
  text,
  count,
  image,
  words,
}: {
  text: string;
  count: number;
  image: (n: number) => ReactNode;
  words: (text: string, key: string) => ReactNode;
}) {
  return (
    <>
      {splitAtImages(text, count).map((segment, i) =>
        segment.kind === 'image' ? image(segment.n) : words(segment.text, `words-${i}`)
      )}
    </>
  );
}
