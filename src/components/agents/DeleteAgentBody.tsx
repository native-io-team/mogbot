/**
 * What deleting an agent takes with it, and what it doesn't: the browser the
 * agents shared stays signed in, with the way to clear it.
 *
 * @module components/agents/DeleteAgentBody
 */

import { useEffect } from 'react';
import { TextButton } from '../primitives/TextButton';
import { useAsyncState } from '../../hooks/useAsyncState';
import { getSharedBrowser, staysSignedInLine, type SharedBrowser } from '../../lib/sharedBrowser';

export function DeleteAgentBody({ onOpenChromeSettings }: { onOpenChromeSettings: () => void }) {
  const { data, execute } = useAsyncState<SharedBrowser, []>(getSharedBrowser);
  // Not read: nothing is said about it, and deleting the agent goes on as before.
  useEffect(() => void execute().catch(() => {}), [execute]);
  const stays = staysSignedInLine(data);
  return (
    <>
      <p>Its memory and its whole conversation are deleted with it.</p>
      {stays && (
        <p>
          {stays} <TextButton onClick={onOpenChromeSettings}>Clear it in Settings</TextButton>
        </p>
      )}
    </>
  );
}
