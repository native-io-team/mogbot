/**
 * Status rules: what At my desk and Away each let agents do, the phone's
 * copy of the desk's Settings → Status. Windows and focus at the desk, and
 * asking before spending or sending, are rules, shown Locked.
 */
import type { DeskRules, DeskStatusChange } from '@shipstudio/companion-protocol';
import { Alert, ScrollView, Switch } from 'react-native';
import { SheetTitle } from '../components/SheetTitle';
import { choose } from '../components/menu';
import { Row, Section, SheetPage } from '../components/ui';
import { useNeutralSwitchColors } from '../lib/accent';
import { autoLine, IDLE_CHOICES, useDeskStatus } from '../lib/deskStatus';
import { haptic } from '../lib/haptics';
import { describeError } from '../lib/session';
import { space } from '../lib/theme';

function RuleSwitch({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  const colors = useNeutralSwitchColors(on);
  return (
    <Switch
      value={on}
      onValueChange={onChange}
      accessibilityLabel={label}
      disabled={disabled}
      {...colors}
    />
  );
}

export default function DeskRulesScreen() {
  const { status, canSet, change } = useDeskStatus();
  if (!status) return null;
  const save = (c: DeskStatusChange) =>
    change(c).then(
      () => haptic.select(),
      (e: unknown) => {
        haptic.error();
        Alert.alert('Couldn’t change that rule', describeError(e));
      }
    );
  const desk = (r: Partial<DeskRules>) => void save({ desk: { ...status.desk, ...r } });
  const away = (r: Partial<DeskRules>) => void save({ away: { ...status.away, ...r } });
  const off = !canSet;
  return (
    <SheetPage>
      <ScrollView
        contentContainerStyle={{ padding: space.lg, paddingTop: space.xl, gap: space.md }}
      >
        <SheetTitle>Status rules</SheetTitle>
        <Section title="At my desk" caps>
          <Row
            label="Open visible windows"
            detail="Agents never open windows while you’re here."
            value="Locked"
          />
          <Row
            label="Take focus"
            detail="Agents don’t move your cursor or change apps."
            value="Locked"
          />
          <Row
            label="Welcome me back with a review queue"
            detail="Chief serves one item at a time."
            trailing={
              <RuleSwitch
                on={status.desk.welcomeBack}
                label="Welcome me back with a review queue"
                onChange={(on) => desk({ welcomeBack: on })}
                disabled={off}
              />
            }
          />
          <Row
            label="Ping me for messages"
            detail="Off holds them for your return."
            last
            trailing={
              <RuleSwitch
                on={!status.desk.holdBanners}
                label="Ping me for messages"
                onChange={(on) => desk({ holdBanners: !on })}
                disabled={off}
              />
            }
          />
        </Section>
        <Section title="Auto switch" caps>
          <Row
            label="Auto switch"
            detail={`${autoLine(status.idleMinutes)}. Your pick holds until you change it.`}
            trailing={
              <RuleSwitch
                on={status.mode === 'auto'}
                label="Auto switch"
                onChange={(on) => void save({ mode: on ? 'auto' : status.status, until: null })}
                disabled={off}
              />
            }
          />
          <Row
            label="Idle time"
            value={`${status.idleMinutes} min`}
            last
            onPress={
              off
                ? undefined
                : () =>
                    choose(
                      'Idle time',
                      IDLE_CHOICES.map((m) => ({
                        label: `${m} min`,
                        run: () => void save({ idleMinutes: m }),
                      }))
                    )
            }
          />
        </Section>
        <Section title="When you’re away" caps>
          <Row
            label="Use my screen and Chrome"
            trailing={
              <RuleSwitch
                on={status.away.screen}
                label="Use my screen and Chrome"
                onChange={(on) => away({ screen: on })}
                disabled={off}
              />
            }
          />
          <Row
            label="Hold messages to me, no pings"
            trailing={
              <RuleSwitch
                on={status.away.holdBanners}
                label="Hold messages to me, no pings"
                onChange={(on) => away({ holdBanners: on })}
                disabled={off}
              />
            }
          />
          <Row
            label="Run queued screen work"
            trailing={
              <RuleSwitch
                on={status.away.runQueue}
                label="Run queued screen work"
                onChange={(on) => away({ runQueue: on })}
                disabled={off}
              />
            }
          />
          <Row
            label="Keep the batch for my return"
            trailing={
              <RuleSwitch
                on={status.away.keepBatch}
                label="Keep the batch for my return"
                onChange={(on) => away({ keepBatch: on })}
                disabled={off}
              />
            }
          />
          <Row
            label="Ask before spending or sending"
            detail="Always on. The floor."
            value="Locked"
            last
          />
        </Section>
      </ScrollView>
    </SheetPage>
  );
}

/** A throw while drawing stays on this screen, with the way back. */
export { ScreenError as ErrorBoundary } from '../components/ScreenError';
