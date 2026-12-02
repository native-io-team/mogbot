/**
 * The Agents home's status row (direction B): "Status · At my desk", opening
 * a sheet with At my desk, Away, Auto and Rules. The same status the desk's
 * sidebar shows; a Mac that doesn't serve it shows nothing.
 */
import type { DeskMode } from '@shipstudio/companion-protocol';
import { router } from 'expo-router';
import { Alert, Pressable, View } from 'react-native';
import { makeStyles, useColors } from '../lib/appearance';
import { autoLine, statusWord, useDeskStatus } from '../lib/deskStatus';
import { haptic } from '../lib/haptics';
import { describeError } from '../lib/session';
import { iconSize, PRESSED, radius, space } from '../lib/theme';
import { choose } from './menu';
import { Icon, T, tap } from './ui';

export function DeskStatusRow() {
  const colors = useColors();
  const styles = useStyles();
  const { status, canSet, change } = useDeskStatus();
  if (!status) return null;
  const word = statusWord(status);
  const pick = (mode: DeskMode) =>
    change({ mode, until: null }).then(
      () => haptic.select(),
      (e: unknown) => {
        haptic.error();
        Alert.alert('Couldn’t change your status', describeError(e));
      }
    );
  const tick = (on: boolean) => (on ? '  ✓' : '');
  const open = () => {
    tap();
    choose(
      'Your status',
      [
        { label: `At my desk${tick(status.mode === 'desk')}`, run: () => void pick('desk') },
        { label: `Away${tick(status.mode === 'away')}`, run: () => void pick('away') },
        { label: `Auto${tick(status.mode === 'auto')}`, run: () => void pick('auto') },
        { label: 'Rules…', run: () => router.push('/desk-rules') },
      ],
      `Auto: ${autoLine(status.idleMinutes).toLowerCase()}.`
    );
  };
  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Status: ${word}${status.mode === 'auto' ? ', switching by itself' : ''}`}
        onPress={canSet ? open : undefined}
        style={({ pressed }) => [styles.row, pressed && PRESSED]}
      >
        <View style={styles.grow}>
          <T variant="caption" color={colors.textMuted}>
            Status
          </T>
          <T variant="body" color={colors.textStrong} numberOfLines={1}>
            {word}
          </T>
        </View>
        {canSet && <Icon name="chevron.right" size={iconSize.inline} color={colors.textMuted} />}
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { paddingHorizontal: space.lg, paddingTop: space.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.card,
    backgroundColor: colors.surfacePanel,
  },
  grow: { flex: 1, minWidth: 0 },
}));
