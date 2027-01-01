/**
 * Agents | Projects side by side, beside the bell in the Agents top row. It is
 * always there: off, it turns the split on (Agents left, the project right);
 * on, it shows as pressed and turns the split back off. The same switch is
 * ⌘K, "Show Agents and Projects side by side".
 *
 * Julian removed the permanent button on 19 Nov because it cluttered the row;
 * Eldar asked for it back on 29 Dec, since the split is the layout he uses
 * all day. Kept as one icon in the same row, so it costs no extra space.
 *
 * @module components/workspace/SideBySideToggle
 */

import { SplitViewIcon } from '@/components/icons';
import { ToggleButton } from '../primitives/ToggleButton';
import { Tooltip } from '../primitives/Tooltip';
import { toggleSideBySide, useSideBySide } from '../../lib/sideBySide';

export function SideBySideToggle() {
  const { on } = useSideBySide();
  const words = on ? 'Show one side at a time' : 'Show Projects beside Agents';
  return (
    <Tooltip content={words}>
      <ToggleButton
        pressed={on}
        variant="ghost"
        size="compact"
        className="side-by-side-toggle button--icon-only"
        leftIcon={<SplitViewIcon size={14} />}
        onClick={toggleSideBySide}
        aria-label={words}
      />
    </Tooltip>
  );
}
