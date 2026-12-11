/**
 * The Chief's live review slot on the phone (designs/needs-you-one/spec.md,
 * "Phone"): at the newest end of the Chief's chat, the one request first in
 * line across the team, "<Agent> asks" and that agent's own card with its
 * normal phone answers; a secret, login or connection offers Open (it is
 * entered on its own screen). "N more in Catch up" opens the rest. Answered,
 * it gives way to the next; nothing is copied into the Chief's chat.
 */

import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useColors } from '../lib/appearance';
import { canCall } from '../lib/session';
import { useApp } from '../lib/store';
import { feedItems } from '../lib/needsYou';
import { moreLine, topRequest } from '../lib/topRequest';
import { useWaitingChats } from '../lib/waitingChats';
import { keySize, space } from '../lib/theme';
import { AgentKey } from './AgentKey';
import { ApprovalCard } from './ApprovalCard';
import { Card, TextAction } from './surfaces';
import { Button, T } from './ui';

export function ChiefTopRequest({
  chiefId,
  onError,
}: {
  chiefId: string;
  onError: (text: string) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const agents = useApp((s) => s.overview?.agents);
  const chats = useApp((s) => s.chats);
  const setup = useApp((s) => s.teamSetup);
  const welcome = useApp((s) => s.welcome);
  // A cold launch opens here without Agents: read the waiting chats this needs.
  useWaitingChats();
  if (!agents) return null;
  const items = feedItems(agents, chats, setup, canCall('agents.import.review', welcome));
  const top = topRequest(items, agents, chats, chiefId);
  if (!top) return null;
  const { agent, message, approval, ownScreen, more } = top;
  const open = () =>
    router.push({ pathname: '/request', params: { agent: agent.id, id: message.id } });
  return (
    <View
      testID="chief-top-request"
      style={{ gap: space.xs, paddingVertical: space.sm }}
      accessibilityLabel={`${agent.name} asks: ${approval.title}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.xs }}>
        <AgentKey id={agent.id} name={agent.name} color={agent.color} size={keySize.xs} />
        <T variant="caption" color={colors.textMuted}>
          {`${agent.name} asks`}
        </T>
      </View>
      {ownScreen ? (
        <Card
          icon={approval.login || approval.secret ? 'lock.fill' : 'square.and.arrow.down'}
          title={approval.title}
          actions={
            <Button
              title="Open"
              size="compact"
              accessibilityLabel={`Open ${agent.name} asks: ${approval.title}`}
              onPress={open}
            />
          }
        />
      ) : (
        <ApprovalCard
          key={message.id}
          message={message}
          approval={approval}
          agent={agent}
          onError={onError}
        />
      )}
      {more > 0 && (
        <TextAction label={moreLine(more)} muted onPress={() => router.navigate('/catch-up')} />
      )}
    </View>
  );
}
