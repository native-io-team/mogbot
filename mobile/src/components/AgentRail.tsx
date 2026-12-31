/**
 * The unfolded screen's left edge (`app/(tabs)/agents`, layout A): a rail of
 * agent keys, as the desk's collapsed sidebar. Each key is its agent; a blue
 * dot on its corner says it is working, an amber one that it needs you, and
 * a ring that its chat is the one on screen. Rooms follow the agents. The
 * button at the top opens the whole list over the left half.
 *
 * A key says its state in words for VoiceOver and TalkBack ("QA 2,
 * working"), and every one is a 44pt target.
 */

import type { Agent, RoomView } from '@shipstudio/companion-protocol';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { agentKeyState, needsYou } from '../lib/agents';
import { makeStyles, useColors } from '../lib/appearance';
import { askingHere, membersOf, workingHere } from '../lib/rooms';
import { useApp } from '../lib/store';
import { keySize, PRESSED, radius, space, zones } from '../lib/theme';
import { AgentKey } from './AgentKey';
import { StackedKeys } from './RoomRow';
import { Dot, IconButton } from './ui';

const NO_AGENTS: Agent[] = [];

export type RailState = 'needs you' | 'working' | 'idle';

/** What a key's dot says: needing you outranks working, as the list's row does. */
export function railState(agent: Agent, quiet = false): RailState {
  if (!quiet && needsYou(agent)) return 'needs you';
  return agent.status.state === 'working' && !agent.takeover ? 'working' : 'idle';
}

/** What a key says aloud: "QA 2, working". */
export const railLabel = (name: string, state: RailState) => `${name}, ${state}`;

export function AgentRail({
  agents,
  quiet,
  rooms,
  selected,
  live,
  width,
  onPick,
  onRoom,
  onOpenList,
}: {
  /** In the list's own order. */
  agents: Agent[];
  /** Still being set up after an import: no amber (lib/home). */
  quiet?: ReadonlySet<string>;
  rooms?: RoomView[];
  selected: string | null;
  /** Connected: what the keys show is current. */
  live: boolean;
  width: number;
  onPick: (agentId: string) => void;
  onRoom: (roomId: string) => void;
  onOpenList: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const everyone = useApp((s) => s.overview?.agents ?? NO_AGENTS);
  const dot = (state: RailState) =>
    state === 'idle' || !live ? null : (
      <View style={[styles.dot, { borderColor: colors.surfaceApp }]}>
        <Dot
          color={state === 'working' ? colors.statusRunning : colors.accentWarning}
          size={zones.dot}
        />
      </View>
    );
  return (
    <View style={[styles.rail, { width }]} testID="agent-rail">
      <View style={styles.top}>
        <IconButton
          name="list.bullet"
          label="Show all agents"
          fallback="≡"
          onPress={onOpenList}
        />
      </View>
      <ScrollView contentContainerStyle={styles.keys} showsVerticalScrollIndicator={false}>
        {agents.map((agent) => {
          const state = railState(agent, quiet?.has(agent.id));
          const on = agent.id === selected;
          return (
            <Pressable
              key={agent.id}
              onPress={() => onPick(agent.id)}
              accessibilityRole="button"
              accessibilityLabel={railLabel(agent.name, live ? state : 'idle')}
              accessibilityState={{ selected: on }}
              style={({ pressed }) => [styles.key, on && styles.keyOn, pressed && PRESSED]}
              testID={`rail-${agent.id}`}
            >
              <AgentKey
                id={agent.id}
                name={agent.name}
                color={agent.color}
                state={live ? agentKeyState(agent) : 'idle'}
                size={keySize.md}
              />
              {dot(state)}
            </Pressable>
          );
        })}
        {!!rooms?.length && <View style={styles.rule} />}
        {rooms?.map((room) => {
          const members = membersOf(room, everyone);
          const state: RailState = askingHere(members, room.id).length
            ? 'needs you'
            : workingHere(members, room.id).length
              ? 'working'
              : 'idle';
          return (
            <Pressable
              key={room.id}
              onPress={() => onRoom(room.id)}
              accessibilityRole="button"
              accessibilityLabel={railLabel(`Room ${room.name}`, live ? state : 'idle')}
              style={({ pressed }) => [styles.key, pressed && PRESSED]}
              testID={`rail-room-${room.id}`}
            >
              <StackedKeys members={members} />
              {dot(state)}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  rail: {
    alignItems: 'flex-end',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.borderDefault,
  },
  top: { width: zones.rail, alignItems: 'center', paddingTop: space.xs },
  keys: { width: zones.rail, alignItems: 'center', gap: space.xs, paddingVertical: space.sm },
  key: {
    width: zones.target,
    height: zones.target,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    borderWidth: zones.ring,
    borderColor: 'transparent',
  },
  // The chat on screen: a ring in ink, never the accent.
  keyOn: { borderColor: colors.textStrong, backgroundColor: colors.surfaceSelected },
  // On the key's corner, ringed in the page so it reads on any colourway.
  dot: {
    position: 'absolute',
    top: space['2xs'],
    right: space['2xs'],
    borderRadius: radius.pill,
    borderWidth: zones.ring,
  },
  rule: {
    width: space.xl,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderDefault,
    marginVertical: space.xs,
  },
}));
