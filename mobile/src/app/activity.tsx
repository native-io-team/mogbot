/**
 * Activity as a sheet over the chat: the same pane a chat's Activity page
 * and the unfolded screen's right half draw (`components/ActivityPane.tsx`),
 * for where there is no page to turn to: a room's working line, and links.
 * Opened on a turn it shows that agent with that turn open:
 *
 *   [key] Acme Site                    Stop   ×
 *         Working · 3m 1s
 *   ---------------------------------------------
 *   Needs you · Now · Done
 *
 * It stays open when the turn ends (then shows the finished turn), and
 * closes on a swipe down or ×. It never opens by itself.
 */

import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActivityPane } from '../components/ActivityPane';
import { SheetPage } from '../components/ui';
import { withAgentAccent } from '../lib/accentScreen';
import { jumpToFirstCard } from '../lib/chatJump';

export { ScreenError as ErrorBoundary } from '../components/ScreenError';

export default withAgentAccent(ActivitySheet, 'agentId');

function ActivitySheet() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ agentId: string; startedAt?: string; chat?: string }>();
  const agentId = params.agentId;
  const startedAt = params.startedAt ? Number(params.startedAt) : null;
  const turn = useMemo(
    () => (startedAt !== null ? { agentId, startedAt } : null),
    [agentId, startedAt]
  );
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/chat/[id]', params: { id: agentId } });
  };
  return (
    <SheetPage>
      <ActivityPane
        agentId={agentId}
        chatKey={params.chat}
        turn={turn}
        header
        onClose={close}
        bottom={insets.bottom}
        onReview={(id) => {
          close();
          jumpToFirstCard(id);
        }}
      />
    </SheetPage>
  );
}
