/**
 * At my desk / Away, at the top of the Agents sidebar: one
 * row saying what holds now, opening a menu with At my desk, Away and Auto.
 * Auto follows the lock and idle time; a pick holds until changed (a locked
 * screen is still away). Rules… opens Settings → Status.
 *
 * @module components/agents/DeskStatusRow
 */
import { Dropdown, DropdownDivider, DropdownItem } from '../primitives/Dropdown';
import { CheckIcon, ChevronIcon } from '@/components/icons';
import { useOpenModal } from '../../contexts/ModalContext';
import { useOptionalToast } from '../../contexts/ToastContext';
import { useDeskStatus } from '../../hooks/useDeskStatus';
import { requestSettingsTabOnOpen } from '../../lib/settings';
import { toastFailure } from '../../lib/toastFailure';
import { autoMenuDetail, statusDetail, statusLabel, type DeskMode } from '../../lib/deskStatus';

export function DeskStatusRow({
  collapsed,
  grouped = false,
}: {
  collapsed: boolean;
  /** Inside the sidebar's top group: "Status" on the left, what holds on the right. */
  grouped?: boolean;
}) {
  const { status, change } = useDeskStatus();
  const openModal = useOpenModal();
  const { showToast } = useOptionalToast();
  if (!status) return null;
  const pick = (mode: DeskMode) =>
    change({ mode, until: null }).catch((e: unknown) => toastFailure(showToast, e));
  const label = statusLabel(status);
  const detail = statusDetail(status);
  const mark = (on: boolean) =>
    on ? <CheckIcon size={14} className="desk-status-menu__check" /> : null;
  return (
    <Dropdown
      className="desk-status"
      menuClassName="desk-status-menu"
      ariaLabel="Your status"
      trigger={(p) =>
        grouped ? (
          <button type="button" className="top-group__row" aria-label={`Status: ${label}`} {...p}>
            <span className="top-group__name">Status</span>
            <span className="top-group__value">
              <span
                className={`desk-status__dot desk-status__dot--mode-${status.mode}`}
                aria-hidden
              />
              <span className="top-group__status-copy">
                <span className="desk-status__label">{label}</span>
                {detail && <span className="desk-status__detail">{detail}</span>}
              </span>
              <ChevronIcon size={14} strokeWidth={1.25} className="top-group__chevron" />
            </span>
          </button>
        ) : (
          <button
            type="button"
            className={`desk-status__row${collapsed ? ' is-collapsed' : ''}`}
            aria-label={`Status: ${label}`}
            {...p}
          >
            <span className={`desk-status__dot desk-status__dot--${status.status}`} aria-hidden />
            {!collapsed && (
              <>
                <span className="desk-status__label">{label}</span>
                {detail && <span className="desk-status__detail">{detail}</span>}
                <ChevronIcon size={10} className="desk-status__chevron" />
              </>
            )}
          </button>
        )
      }
    >
      <DropdownItem active={status.mode === 'desk'} onSelect={() => void pick('desk')}>
        <span className="desk-status-menu__label">At my desk</span>
        {mark(status.mode === 'desk')}
      </DropdownItem>
      <DropdownItem active={status.mode === 'away'} onSelect={() => void pick('away')}>
        <span className="desk-status-menu__label">Away</span>
        {mark(status.mode === 'away')}
      </DropdownItem>
      <DropdownItem active={status.mode === 'auto'} onSelect={() => void pick('auto')}>
        <span className="desk-status-menu__label">
          Auto
          <span className="desk-status-menu__detail">{autoMenuDetail(status)}</span>
        </span>
        {mark(status.mode === 'auto')}
      </DropdownItem>
      <DropdownDivider />
      <DropdownItem
        onSelect={() => {
          requestSettingsTabOnOpen('status');
          openModal('settings');
        }}
      >
        Rules…
      </DropdownItem>
    </Dropdown>
  );
}
