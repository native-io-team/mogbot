/**
 * The one ⋯ beside a working agent's line: the way into its project.
 *
 * @module components/agents/AgentWorkMenu
 */

import { FolderIcon, MoreHorizontalIcon } from '@/components/icons';
import { Dropdown, DropdownItem } from '../primitives/Dropdown';
import { IconButton } from '../primitives/IconButton';
import type { Agent } from '../../lib/agents';
import { useAgentsSelector } from '../../lib/agentsStore';
import { useAgentProjects } from './AgentProject';

const folderOf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

/**
 * The ways into a working agent, one ⋯ beside its working line: its project.
 * Rarely wanted, so never a row of their own under every turn. Nothing to
 * offer: no menu.
 */
export function WorkMenu({ agent: given }: { agent: Agent }) {
  const projects = useAgentProjects();
  const agent = useAgentsSelector((s) => s.agents.find((a) => a.id === given.id)) ?? given;
  const project = agent.project && projects ? agent.project : null;
  const projectName = project
    ? (projects?.projects?.find((p) => p.path === project)?.name ?? folderOf(project))
    : null;
  if (!project || !projectName) return null;
  return (
    <Dropdown
      align="right"
      portal
      className="agent-working__more"
      trigger={(p) => (
        <IconButton
          {...p}
          tabIndex={0}
          variant="ghost"
          size="compact"
          icon={<MoreHorizontalIcon size={14} />}
          aria-label={`More for ${agent.name}`}
          title="More"
        />
      )}
    >
      <DropdownItem icon={<FolderIcon size={12} />} onSelect={() => projects?.openProject(project)}>
        Open in {projectName}
      </DropdownItem>
    </Dropdown>
  );
}
