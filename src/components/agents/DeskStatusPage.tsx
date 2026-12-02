/**
 * Settings → Status: At my desk / Away and the rules each keeps
 * (`agents::presence`). At the desk agents never open windows or take focus:
 * those two are rules, shown locked. Asking before spending or sending is
 * the floor, locked too. Everything else is the user's to switch, and
 * applies at once.
 *
 * @module components/agents/DeskStatusPage
 */
import { Row, Toggle } from './AgentSettingsRows';
import { Dropdown, DropdownItem } from '../primitives/Dropdown';
import { ChevronIcon } from '@/components/icons';
import { useOptionalToast } from '../../contexts/ToastContext';
import { useDeskStatus } from '../../hooks/useDeskStatus';
import { toastFailure } from '../../lib/toastFailure';
import { IDLE_CHOICES, type DeskRules, type DeskStatusChange } from '../../lib/deskStatus';

function Locked() {
  return <span className="desk-rules__locked">Locked</span>;
}

export function DeskStatusPage() {
  const { status, change } = useDeskStatus();
  const { showToast } = useOptionalToast();
  if (!status) return null;
  const save = (c: DeskStatusChange) => change(c).catch((e: unknown) => toastFailure(showToast, e));
  const desk = (r: Partial<DeskRules>) => save({ desk: { ...status.desk, ...r } });
  const away = (r: Partial<DeskRules>) => save({ away: { ...status.away, ...r } });
  const auto = status.mode === 'auto';
  return (
    <div className="agents-settings desk-rules">
      <section className="settings-group" aria-labelledby="desk-rules-desk">
        <h3 className="settings-group__title" id="desk-rules-desk">
          At my desk
        </h3>
        <div className="settings-section">
          <Row
            label="Open visible windows"
            description="Agents never open windows while you’re here."
          >
            <Locked />
          </Row>
          <Row label="Take focus" description="Agents don’t move your cursor or change apps.">
            <Locked />
          </Row>
          <Row
            label="Welcome me back with a review queue"
            description="Chief serves one item at a time."
          >
            <Toggle
              on={status.desk.welcomeBack}
              label="Welcome me back with a review queue"
              onChange={(on) => void desk({ welcomeBack: on })}
            />
          </Row>
          <Row label="Ping me for messages" description="Off holds them for your return.">
            <Toggle
              on={!status.desk.holdBanners}
              label="Ping me for messages"
              onChange={(on) => void desk({ holdBanners: !on })}
            />
          </Row>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="desk-rules-auto">
        <h3 className="settings-group__title" id="desk-rules-auto">
          Auto switch
        </h3>
        <div className="settings-section">
          <Row
            label="Auto switch"
            description={`Away when locked or idle ${status.idleMinutes} min. Your pick holds until you change it.`}
          >
            <Toggle
              on={auto}
              label="Auto switch"
              // Off keeps what holds now, as a pick.
              onChange={(on) => void save({ mode: on ? 'auto' : status.status, until: null })}
            />
          </Row>
          <Row label="Idle time">
            <Dropdown
              align="right"
              trigger={(p) => (
                <button type="button" className="desk-rules__value" {...p}>
                  {status.idleMinutes} min
                  <ChevronIcon size={10} className="desk-rules__chevron" />
                </button>
              )}
            >
              {IDLE_CHOICES.map((m) => (
                <DropdownItem
                  key={m}
                  active={m === status.idleMinutes}
                  onSelect={() => void save({ idleMinutes: m })}
                >
                  {m} min
                </DropdownItem>
              ))}
            </Dropdown>
          </Row>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="desk-rules-away">
        <h3 className="settings-group__title" id="desk-rules-away">
          When you’re away
        </h3>
        <div className="settings-section">
          <Row label="Use my screen and Chrome">
            <Toggle
              on={status.away.screen}
              label="Use my screen and Chrome"
              onChange={(on) => void away({ screen: on })}
            />
          </Row>
          <Row label="Hold messages to me, no pings">
            <Toggle
              on={status.away.holdBanners}
              label="Hold messages to me, no pings"
              onChange={(on) => void away({ holdBanners: on })}
            />
          </Row>
          <Row label="Run queued screen work">
            <Toggle
              on={status.away.runQueue}
              label="Run queued screen work"
              onChange={(on) => void away({ runQueue: on })}
            />
          </Row>
          <Row
            label="Keep the batch for my return"
            description="Off sends one notification when you’re back."
          >
            <Toggle
              on={status.away.keepBatch}
              label="Keep the batch for my return"
              onChange={(on) => void away({ keepBatch: on })}
            />
          </Row>
          <Row label="Ask before spending or sending" description="Always on. The floor.">
            <Locked />
          </Row>
        </div>
      </section>
    </div>
  );
}
