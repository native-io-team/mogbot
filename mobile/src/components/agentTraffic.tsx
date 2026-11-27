/**
 * An agent's answer to another agent, in your chat with it (1.1.3, Designer's
 * spec-agent-traffic.md): never a bubble to you. A small centred pill,
 * "Replied to Lead Gen ›", under that agent's message; a tap opens the words
 * in place as a quiet line behind a rule (a long one shows two lines, then
 * Show more); What it did for it sits under the pill. Cards it raised for
 * you are their own rows, in full, below.
 */

import type { AgentMessage } from '@shipstudio/companion-protocol';
import { MOTION_DURATION } from '@shipstudio/companion-protocol';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { isLongReply, repliedTo, SHOW_LESS, SHOW_MORE } from '../lib/agentTraffic';
import { makeStyles, useColors } from '../lib/appearance';
import { useApp } from '../lib/store';
import { fonts, iconSize, keySize, space, PRESSED } from '../lib/theme';
import { AgentKey } from './AgentKey';
import { WorkLine } from './work';
import { Icon, T } from './ui';

/** The pill's height (the spec's 28 pt small tag). */
const PILL = 28;

// Entering animations follow the system's Reduce Motion by default: instant there.
const OPEN = FadeIn.duration(MOTION_DURATION.quick);

export function RepliedRow({
  message,
  onError,
}: {
  message: AgentMessage;
  onError: (text: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const peer = message.peer!;
  const color = useApp(
    (s) => s.overview?.agents.find((a) => a.id === peer.id)?.color ?? colors.textMuted
  );
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const long = isLongReply(message.text);
  const label = repliedTo(peer.name);
  return (
    <View style={styles.wrap} testID="replied-row">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 8, bottom: 8 }}
        onPress={() => setOpen((o) => !o)}
        style={({ pressed }) => [styles.pill, pressed && PRESSED]}
        testID="replied-pill"
      >
        <AgentKey id={peer.id} name={peer.name} color={color} size={keySize.xs} />
        <T variant="caption" color={colors.textSecondary} style={styles.label} numberOfLines={1}>
          {label}
        </T>
        <Icon
          name={open ? 'chevron.down' : 'chevron.right'}
          size={iconSize.inline}
          color={colors.textMuted}
        />
      </Pressable>
      {open && (
        <Animated.View entering={OPEN} style={styles.said} testID="replied-text">
          <T
            variant="small"
            color={colors.textSecondary}
            numberOfLines={long && !all ? 2 : undefined}
            selectable
          >
            {message.text}
          </T>
          {long && (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setAll((a) => !a)}
              style={({ pressed }) => pressed && PRESSED}
            >
              <T variant="caption" color={colors.textMuted} style={styles.more}>
                {all ? SHOW_LESS : SHOW_MORE}
              </T>
            </Pressable>
          )}
        </Animated.View>
      )}
      {/* What it did for this answer, under the pill (as under a reply). */}
      {message.work && (
        <View style={styles.work}>
          <WorkLine message={message} work={message.work} onError={onError} />
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  wrap: { alignItems: 'center', gap: space.sm, paddingVertical: space['2xs'] },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.tight,
    height: PILL,
    paddingHorizontal: space.md,
    borderRadius: PILL / 2,
    backgroundColor: colors.surfaceControl,
    maxWidth: '100%',
  },
  label: { flexShrink: 1, fontFamily: fonts.medium },
  // The words as a quiet line: full width, a 2 pt rule on the left.
  said: {
    alignSelf: 'stretch',
    gap: space['2xs'],
    paddingLeft: space.md,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderDefault,
  },
  more: { fontFamily: fonts.medium },
  work: { alignSelf: 'stretch' },
}));
