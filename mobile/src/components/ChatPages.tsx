/**
 * A chat's two pages: Chat and Activity. One segmented control under the
 * chat's header (a value that changes in place, so a segmented control, not
 * tabs); Activity carries a small count while cards wait there. The message
 * box stays on both pages, so you can steer without going back to Chat.
 * When it opens by itself is `lib/chatPages.ts`.
 *
 * Also the chat's status line for a header drawn beside other panes (the
 * unfolded screen): "Working · 3m 1s", "Waiting for you", or nothing.
 */

import { formatDuration, type Agent } from '@shipstudio/companion-protocol';
import { View } from 'react-native';
import { runningWork, waitingForYou } from '../lib/activity';
import { makeStyles, useColors } from '../lib/appearance';
import type { ChatPage } from '../lib/chatPages';
import { chromeScale, space } from '../lib/theme';
import { useClockText } from '../lib/useClock';
import { Segmented, T } from './ui';

export function ChatPagesSwitch({
  page,
  count,
  onChange,
  side,
}: {
  page: ChatPage;
  /** Cards waiting in Activity. */
  count: number;
  onChange: (page: ChatPage) => void;
  side?: { left: number; right: number };
}) {
  const styles = useStyles();
  return (
    <View
      style={[
        styles.bar,
        { paddingLeft: space.lg + (side?.left ?? 0), paddingRight: space.lg + (side?.right ?? 0) },
      ]}
      testID="chat-pages"
    >
      <Segmented<ChatPage>
        compact
        value={page}
        options={[
          { value: 'chat', label: 'Chat' },
          { value: 'activity', label: 'Activity', count: count > 0 ? count : undefined },
        ]}
        onChange={onChange}
      />
    </View>
  );
}

/** What an agent's status line says under its name; null when it is at rest. */
export function chatStatusLine(agent: Agent, now: number): string | null {
  if (waitingForYou(agent)) return 'Waiting for you';
  const work = runningWork(agent);
  if (agent.status.state !== 'working') return null;
  const since = work?.startedAt ?? agent.status.since;
  return since != null ? `Working · ${formatDuration(now - since)}` : 'Working';
}

/** Under the name in a chat's own header, ticking only while it works. */
export function ChatStatus({ agent }: { agent: Agent }) {
  const colors = useColors();
  const line = useClockText(agent.status.state === 'working', (now) => chatStatusLine(agent, now));
  if (!line) return null;
  return (
    <T
      variant="caption"
      color={colors.textMuted}
      numberOfLines={1}
      maxFontSizeMultiplier={chromeScale}
      style={{ fontVariant: ['tabular-nums'] }}
      testID="chat-status"
    >
      {line}
    </T>
  );
}

const useStyles = makeStyles(() => ({
  bar: { paddingTop: space.sm, paddingBottom: space.xs },
}));
