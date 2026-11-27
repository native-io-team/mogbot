/**
 * A video in a conversation (issue 101, Designer's spec-video-attachments.md):
 * picked in the composer (a 64 px tile with its name and one line: its
 * length and size, frames being taken, the upload, or why it didn't go),
 * and sent (the poster, a play control and its length; frames show only in
 * What it did). Play opens the video in Quick Look, as any file does.
 */

import type { Attachment } from '@shipstudio/companion-protocol';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { extensionOf, formatSize, preview } from '../lib/files';
import { useAttachmentSources } from '../lib/relayImages';
import { attachmentSource, describeError, download } from '../lib/session';
import { alpha, iconSize, radius, space, type, PRESSED } from '../lib/theme';
import { makeStyles, useColors } from '../lib/appearance';
import {
  canRetry,
  formatLength,
  framesLine,
  pickedLine,
  problemLine,
  uploadingLine,
  type VideoStage,
} from '../lib/video';
import { Button, Icon, T } from './ui';

/** The sent video's width (the mock's 284 pt). */
export const VIDEO_WIDE = 284;

/** One picked video in the composer, at any stage. */
export function VideoRow({
  name,
  size,
  durationMs,
  poster,
  stage,
  onRemove,
  onRetry,
}: {
  name: string;
  size?: number;
  durationMs?: number;
  poster?: string;
  /** Absent: uploaded, waiting to be sent. */
  stage?: VideoStage;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const failed = stage?.phase === 'failed' ? stage : null;
  // Too big and can't read never had a frame worth showing: the file's type and size instead.
  const showPoster = !!poster && !(failed && !canRetry(failed.problem));
  const line = failed
    ? problemLine(failed.problem, failed.sent, size ?? 0)
    : stage?.phase === 'frames'
      ? framesLine(stage.done, stage.of)
      : stage?.phase === 'uploading'
        ? uploadingLine(stage.sent, size ?? 0)
        : pickedLine({ size, durationMs });
  const busy = stage?.phase === 'frames' || stage?.phase === 'uploading';
  const fraction =
    stage?.phase === 'frames'
      ? stage.done / Math.max(1, stage.of)
      : stage?.phase === 'uploading' && size
        ? stage.sent / size
        : 0;
  return (
    <View style={styles.row} testID="video-row">
      <View style={styles.tile}>
        <View style={styles.tileBody}>
          {showPoster ? (
            <Image source={{ uri: poster }} style={StyleSheet.absoluteFill} contentFit="cover" />
          ) : (
            <View style={styles.tileFile}>
              <T variant="caption" color={colors.textSecondary} style={styles.tileExt}>
                {extensionOf(name)}
              </T>
              {size != null && (
                <T variant="caption" color={colors.textSecondary} style={styles.tileExt}>
                  {formatSize(size)}
                </T>
              )}
            </View>
          )}
          {busy && (
            <View style={[StyleSheet.absoluteFill, styles.veil]}>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.max(6, fraction * 100)}%` }]} />
              </View>
            </View>
          )}
          {failed && canRetry(failed.problem) && (
            <View style={[StyleSheet.absoluteFill, styles.veil]}>
              <Icon
                name="arrow.clockwise"
                size={iconSize.body}
                color={colors.textStrong}
                fallback={<T>↻</T>}
              />
            </View>
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${name}`}
          hitSlop={12}
          onPress={onRemove}
          style={({ pressed }) => [styles.remove, pressed && PRESSED]}
        >
          <Icon
            name="xmark"
            size={iconSize.micro}
            color={colors.textStrong}
            fallback={<T variant="caption">×</T>}
          />
        </Pressable>
      </View>
      <View style={styles.words}>
        <T variant="label" style={styles.name} numberOfLines={1}>
          {name}
        </T>
        <T
          variant="caption"
          color={failed ? colors.accentErrorLight : colors.textSecondary}
          accessibilityLiveRegion="polite"
        >
          {line}
        </T>
        {stage?.phase === 'uploading' && (
          <View style={styles.bar}>
            <View style={[styles.fill, { width: `${Math.max(2, fraction * 100)}%` }]} />
          </View>
        )}
        {failed && canRetry(failed.problem) && onRetry && (
          <Button title="Try again" size="compact" onPress={onRetry} style={styles.retry} />
        )}
      </View>
    </View>
  );
}

/** A sent video: its poster (the first frame), play, and its length. */
export function VideoBubble({
  agentId,
  video,
  poster,
  localUri,
  onError,
}: {
  agentId: string;
  video: Attachment;
  /** The first frame's path on the Mac. */
  poster?: string;
  /** Before the Mac has it: the phone's own copies. */
  localUri?: { video: string; poster?: string };
  onError?: (text: string) => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const [opening, setOpening] = useState(false);
  // Over the relay a picture is fetched as a file: redrawn when it lands.
  useAttachmentSources();
  const source = localUri?.poster
    ? { uri: localUri.poster }
    : poster
      ? attachmentSource(agentId, poster, VIDEO_WIDE)
      : null;
  const play = () => {
    if (opening) return;
    setOpening(true);
    (localUri
      ? preview(localUri.video, video.mime)
      : download({ agentId, path: video.path }).then((uri) => preview(uri, video.mime))
    )
      .catch((e: unknown) => onError?.(describeError(e)))
      .finally(() => setOpening(false));
  };
  const length = video.durationMs ? formatLength(video.durationMs) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Play ${video.name}${length ? `, ${length}` : ''}`}
      onPress={play}
      style={({ pressed }) => [styles.video, pressed && PRESSED]}
      testID="video-bubble"
    >
      {source ? <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" /> : null}
      <View style={styles.play}>
        <Icon name="play" size={iconSize.button} color={colors.textStrong} fallback={<T>▶</T>} />
      </View>
      {length && (
        <View style={styles.length}>
          <T variant="caption" color={colors.onMedia} style={styles.lengthText}>
            {length}
          </T>
        </View>
      )}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingTop: space.tight },
  tile: { width: 64, height: 64 },
  tileBody: {
    flex: 1,
    borderRadius: radius.control,
    overflow: 'hidden',
    backgroundColor: colors.surfaceControl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.cardBorder,
  },
  tileFile: { flex: 1, padding: space.tight, justifyContent: 'space-between' },
  tileExt: { fontSize: type.micro, letterSpacing: 0.4 },
  veil: {
    backgroundColor: alpha(colors.surfaceApp, 0.55),
    alignItems: 'center',
    justifyContent: 'center',
  },
  track: {
    width: 40,
    height: 4,
    borderRadius: radius.pill,
    overflow: 'hidden',
    backgroundColor: alpha(colors.textStrong, 0.25),
  },
  fill: { height: 4, borderRadius: radius.pill, backgroundColor: colors.textStrong },
  remove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceSelected,
    borderWidth: 2,
    borderColor: colors.surfaceApp,
  },
  // Clear of the card's right edge, as the field's words are.
  words: { flex: 1, gap: space['2xs'], paddingTop: space['2xs'], paddingRight: space.md },
  name: { fontWeight: '600' },
  bar: {
    width: '70%',
    height: 4,
    marginTop: space.xs,
    borderRadius: radius.pill,
    overflow: 'hidden',
    backgroundColor: alpha(colors.textStrong, 0.12),
  },
  retry: { alignSelf: 'flex-start', marginTop: space.tight },
  video: {
    width: VIDEO_WIDE,
    aspectRatio: 16 / 10,
    borderRadius: radius.card,
    overflow: 'hidden',
    backgroundColor: colors.surfaceControl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  play: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: alpha(colors.surfaceApp, 0.9),
  },
  length: {
    position: 'absolute',
    left: space.sm,
    bottom: space.sm,
    paddingHorizontal: space.tight,
    paddingVertical: space['2xs'],
    borderRadius: radius.tag,
    backgroundColor: colors.mediaScrim,
  },
  lengthText: { fontSize: type.micro },
}));
