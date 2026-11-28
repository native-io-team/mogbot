/**
 * The Chief's "N agents reported" row (1.1.3, "Chief is the one voice"):
 * one quiet centred pill, the agents' keys stacked, the count and a chevron.
 * Tapped, it opens to a line per agent, its name and a few words on what it
 * reported; a line opens that agent's chat. The desk's `AgentReportsRow`.
 */

import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { makeStyles, useColors } from '../lib/appearance';
import { reportLines, reportsLabel, type ReportsFold } from '../lib/reports';
import { useApp } from '../lib/store';
import { fonts, iconSize, keySize, PRESSED, radius, space } from '../lib/theme';
import { AgentKey } from './AgentKey';
import { Icon, T } from './ui';

/** Keys shown stacked on the closed row; more agents still count. */
const STACK = 5;
/** How far each stacked key tucks under the one before it. */
const TUCK = 4;

export function ReportsRow({ fold }: { fold: ReportsFold }) {
  const colors = useColors();
  const styles = useStyles();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const agents = useApp((s) => s.overview?.agents);
  const lines = reportLines(fold.reports);
  const label = reportsLabel(lines);
  const colorOf = (id: string) => agents?.find((a) => a.id === id)?.color;
  return (
    <View style={styles.wrap} testID="reports-row">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        accessibilityHint={
          open ? 'Hides what each agent reported' : 'Shows what each agent reported'
        }
        onPress={() => setOpen((o) => !o)}
        hitSlop={{ top: 8, bottom: 8 }}
        style={({ pressed }) => [styles.pill, pressed && PRESSED]}
        testID="reports-toggle"
      >
        <View style={styles.keys}>
          {lines.slice(0, STACK).map((l, i) => (
            <View key={l.peer.id} style={i > 0 && { marginLeft: -TUCK }}>
              <AgentKey
                id={l.peer.id}
                name={l.peer.name}
                color={colorOf(l.peer.id)}
                size={keySize.xs}
              />
            </View>
          ))}
        </View>
        <T variant="caption" color={colors.textSecondary}>
          {label}
        </T>
        <Icon
          name={open ? 'chevron.down' : 'chevron.right'}
          size={iconSize.micro}
          color={colors.textMuted}
        />
      </Pressable>
      {open && (
        <View style={styles.list} testID="reports-list">
          {lines.map((l) => {
            const exists = !!agents?.some((a) => a.id === l.peer.id);
            return (
              <Pressable
                key={l.peer.id}
                accessibilityRole="button"
                accessibilityLabel={`${l.peer.name}: ${l.summary}`}
                accessibilityHint={exists ? `Opens ${l.peer.name}` : undefined}
                disabled={!exists}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: l.peer.id } })}
                style={({ pressed }) => [styles.line, pressed && PRESSED]}
                testID="reports-line"
              >
                <AgentKey
                  id={l.peer.id}
                  name={l.peer.name}
                  color={colorOf(l.peer.id)}
                  size={keySize.xs}
                />
                <T variant="small" color={colors.textStrong} numberOfLines={1} style={styles.name}>
                  {l.peer.name}
                </T>
                <T
                  variant="small"
                  color={colors.textSecondary}
                  numberOfLines={1}
                  style={styles.summary}
                >
                  {l.summary}
                </T>
              </Pressable>
            );
          })}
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
    paddingVertical: space['2xs'],
    // The same visible inset either side (8 pt): the keys sit 8 in, and the
    // chevron's own glyph carries about 2 pt of side bearing, so 6 pads it.
    paddingLeft: space.sm,
    paddingRight: space.tight,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceControl,
  },
  keys: { flexDirection: 'row', alignItems: 'center' },
  // A rule down the left, as the mock: the lines belong to the row above.
  list: {
    alignSelf: 'stretch',
    marginHorizontal: space.xl,
    paddingLeft: space.md,
    borderLeftWidth: StyleSheet.hairlineWidth * 2,
    borderLeftColor: colors.borderSubtle,
    gap: space['2xs'],
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 32,
  },
  name: { width: 84, fontFamily: fonts.medium },
  summary: { flex: 1 },
}));
