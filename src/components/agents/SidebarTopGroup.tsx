/**
 * The Agents sidebar's top: Catch up and your status as two rows in one
 * bordered group (Julian's pick, "B: grouped pair", 2 Dec). Each row's hover
 * sits 4px inside the group, never on its border. A hidden (rail) sidebar
 * keeps the compact Catch up tile and the status dot instead.
 *
 * @module components/agents/SidebarTopGroup
 */
import { CatchUpRow } from './AgentsSidebar';
import { DeskStatusRow } from './DeskStatusRow';

export function SidebarTopGroup({
  count,
  waiting,
  open,
  collapsed,
  onOpen,
}: {
  count: number;
  waiting: readonly { name: string }[];
  open: boolean;
  collapsed: boolean;
  onOpen: () => void;
}) {
  if (collapsed) {
    return (
      <>
        <DeskStatusRow collapsed />
        <CatchUpRow count={count} waiting={waiting} open={open} collapsed onOpen={onOpen} />
      </>
    );
  }
  const shown = count > 99 ? '99+' : String(count);
  return (
    <div className="top-group">
      <button
        type="button"
        className={`top-group__row${open ? ' is-current' : ''}`}
        aria-current={open ? 'page' : undefined}
        onClick={onOpen}
      >
        <span className="top-group__name">Catch up</span>
        {count > 0 ? (
          <span className="top-group__chip">
            {shown} {count === 1 ? 'needs' : 'need'} you
          </span>
        ) : (
          <span className="top-group__value">All clear</span>
        )}
      </button>
      <DeskStatusRow collapsed={false} grouped />
    </div>
  );
}
