/**
 * Pictures, full screen, on black. Opened from a chat it is a gallery of
 * every picture in that chat (`galleryOf`, the desk's order too), starting
 * at the one tapped. Pinch (to 5×) or double-tap to zoom where the fingers
 * are, drag to look around; at fit, swipe sideways for the next and down (or
 * Done) to close; one tap hides "3 of 8", the caption and Share (to send or
 * save the one shown). The gestures run on the UI thread (`ZoomGallery`). An attachment shows the Mac's thumbnail
 * at once and swaps in the full file when that has loaded; a file already
 * on the phone (`uri`, such as a preview screenshot) shows as it is. Only the
 * picture shown is fetched, then the one either side of it: a chat can hold
 * hundreds, and they used to be asked for all at once.
 */

import { galleryCounter, galleryKey, type GalleryImage } from '@shipstudio/companion-protocol';
import { StatusBar } from 'expo-status-bar';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Spinner } from '../components/agent';
import { T } from '../components/ui';
import { ZoomGallery, type ZoomPage } from '../components/ZoomGallery';
import { share } from '../lib/files';
import { getGallery, viewerStart } from '../lib/gallery';
import { attachmentSource, describeError, download, retryAttachmentSource } from '../lib/session';
import { useAttachmentSources } from '../lib/relayImages';
import { IMAGE_UNAVAILABLE } from '../components/attachments';
import { alpha, iconSize, radius, space, PRESSED } from '../lib/theme';
import { makeStyles, useColors } from '../lib/appearance';

/** A picture that didn't load (it's fetched again every few seconds while shown). */
export const PICTURE_RETRYING = 'This picture didn’t load. Trying again…';

/** A page whose picture hasn't been asked for. */
const NOT_YET: ZoomPage['source'] = {};
const uriOf = (source: ZoomPage['source']) => (source && 'uri' in source ? source.uri : undefined);

export default function Viewer() {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const params = useLocalSearchParams<{
    agentId?: string;
    path?: string;
    name: string;
    mime: string;
    uri?: string;
    gallery?: string;
    thumb?: string;
  }>();
  const { agentId, path, name, mime, uri } = params;

  // The chat's pictures when it handed them over, else just the one opened.
  const images = useMemo<GalleryImage[]>(() => {
    const kept = getGallery(params.gallery);
    if (kept?.length) return kept;
    if (!agentId || !path) return [];
    return [
      {
        key: galleryKey(agentId, path),
        agentId,
        messageId: '',
        file: { name, path, mime, size: 0 },
        caption: name,
      },
    ];
  }, [params.gallery, agentId, path, name, mime]);
  const start = useMemo(() => viewerStart(images, agentId, path), [images, agentId, path]);
  const [index, setIndex] = useState(start);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = images[index] ?? null;
  const counter = galleryCounter(index, images.length);
  const caption = shown?.caption ?? name;
  const close = useCallback(() => router.back(), [router]);
  const turned = useCallback((at: number) => {
    setIndex(at);
    setError(null);
  }, []);

  // Over the relay pictures arrive as files: redraw the pages as each one does.
  const fetched = useAttachmentSources();
  // A file already on the phone is one page; a chat's pictures, one each.
  const pages = useMemo<ZoomPage[]>(() => {
    if (uri) {
      return [
        {
          key: uri,
          source: { uri },
          label: name,
          onError: () => setError(`${IMAGE_UNAVAILABLE}: ${name}`),
        },
      ];
    }
    // The picture tapped starts from the very thumbnail the chat drew (already
    // on the phone, so it shows at once); the others from a small one.
    const tapped = Number(params.thumb) || 0;
    const sourceOf = (i: number) =>
      attachmentSource(images[i].agentId, images[i].file.path) as ZoomPage['source'];
    const current = images[index] ? sourceOf(index) : null;
    // The neighbours wait for the one being looked at (or for it to fail).
    const settled = !current || !!uriOf(current);
    return images.map((image, i) => {
      const wanted = i === index || (settled && Math.abs(i - index) === 1);
      // Not asked for yet: still coming, which isn't the same as failed.
      const source = !wanted ? NOT_YET : i === index ? current : sourceOf(i);
      const own = tapped > 0 && image.agentId === agentId && image.file.path === path;
      return {
        key: image.key,
        source,
        placeholder: wanted
          ? attachmentSource(image.agentId, image.file.path, own ? tapped : 232)
          : null,
        retry: () => retryAttachmentSource(image.agentId, image.file.path),
        label: image.caption ?? image.file.name,
        // Over the relay a picture with no address yet is still coming, not broken.
        onError: () => {
          if (uriOf(source)) setError(`${IMAGE_UNAVAILABLE}: ${image.file.name}`);
        },
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `fetched` is the redraw
  }, [uri, name, images, index, fetched, params.thumb, agentId, path]);

  const doShare = async () => {
    setSharing(true);
    try {
      const file = uri ?? (await download({ agentId: shown.agentId, path: shown.file.path }));
      await share(file, shown?.file.mime ?? mime);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSharing(false);
    }
  };

  const overlay = (
    <>
      <View style={[styles.bar, { paddingTop: insets.top + space.xs }]} pointerEvents="box-none">
        <Pressable
          onPress={close}
          hitSlop={10}
          accessibilityRole="button"
          style={({ pressed }) => [styles.pill, pressed && PRESSED]}
        >
          <T variant="subhead" color={colors.onMedia}>
            Done
          </T>
        </Pressable>
        <View style={styles.nameWrap}>
          {counter && (
            <T
              variant="small"
              color={colors.onMedia}
              style={styles.name}
              accessibilityLiveRegion="polite"
              testID="viewer-counter"
            >
              {counter}
            </T>
          )}
        </View>
        <Pressable
          onPress={() => void doShare()}
          disabled={sharing}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Share"
          style={({ pressed }) => [styles.pill, pressed && PRESSED]}
        >
          {sharing ? (
            <Spinner size={iconSize.body} color={colors.onMedia} />
          ) : (
            <T variant="subhead" color={colors.onMedia}>
              Share
            </T>
          )}
        </Pressable>
      </View>
      {!!caption && !error && (
        <View
          style={[styles.captionWrap, { bottom: 0, paddingBottom: insets.bottom + space.lg }]}
          pointerEvents="none"
        >
          <T
            variant="small"
            color={colors.onMedia}
            numberOfLines={2}
            style={styles.caption}
            testID="viewer-caption"
          >
            {caption}
          </T>
        </View>
      )}
    </>
  );

  return (
    <GestureHandlerRootView style={styles.root} testID="viewer">
      <ZoomGallery
        pages={pages}
        start={uri ? 0 : start}
        width={width}
        height={height}
        onIndex={turned}
        onClose={close}
        overlay={overlay}
        renderState={(failed) =>
          failed ? (
            <T variant="small" color={colors.onMedia} style={styles.retrying}>
              {PICTURE_RETRYING}
            </T>
          ) : (
            <Spinner color={colors.onMedia} />
          )
        }
      />
      {/* A photo sits on black in either appearance, so the clock is white over it. */}
      <StatusBar style="light" />
      {error && (
        <Pressable
          onPress={() => setError(null)}
          accessibilityRole="alert"
          accessibilityHint="Hides this"
          style={[styles.error, { bottom: insets.bottom + space.lg }]}
        >
          <T variant="small" color={colors.onMedia}>
            {error}
          </T>
        </Pressable>
      )}
    </GestureHandlerRootView>
  );
}

const useStyles = makeStyles((colors) => ({
  root: { flex: 1, backgroundColor: colors.black },
  retrying: { textAlign: 'center', paddingHorizontal: space.xl },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
  },
  nameWrap: { flex: 1, alignItems: 'center' },
  name: {
    maxWidth: '100%',
    paddingHorizontal: space.md,
    paddingVertical: space.tight,
    borderRadius: radius.pill,
    overflow: 'hidden',
    backgroundColor: colors.mediaScrim,
    fontVariant: ['tabular-nums'],
  },
  captionWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    backgroundColor: colors.mediaScrim,
    alignItems: 'center',
  },
  caption: { textAlign: 'center' },
  pill: {
    minWidth: 64,
    height: 34,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.mediaScrim,
  },
  error: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    padding: space.md,
    borderRadius: radius.card,
    backgroundColor: colors.mediaScrim,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: alpha(colors.onMedia, 0.2),
  },
}));

/** A throw while drawing stays on this screen, with the way back. */
export { ScreenError as ErrorBoundary } from '../components/ScreenError';
