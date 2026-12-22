/**
 * Settings → Chrome → "Shared agents' browser": shown only while the old
 * shared Chrome is on this computer. Lists the sites it may be signed in to,
 * and deletes it on a confirm that lists them again.
 *
 * @module components/agents/SharedBrowserSettings
 */

import { useCallback, useEffect, useState } from 'react';
import { ProjectActionConfirmModal } from '../dashboard/ProjectActionConfirmModal';
import { Button } from '../primitives/Button';
import { useOptionalToast } from '../../contexts/ToastContext';
import { useAsyncState } from '../../hooks/useAsyncState';
import {
  clearSharedBrowser,
  getSharedBrowser,
  SHARED_BROWSER_TITLE,
  sharedBrowserLine,
  type SharedBrowser,
} from '../../lib/sharedBrowser';

function Sites({ sites }: { sites: string[] }) {
  return (
    <ul className="shared-browser__sites">
      {sites.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ul>
  );
}

export function SharedBrowserSettings() {
  const { showToast } = useOptionalToast();
  const onError = useCallback((e: Error) => showToast(e.message, 'error'), [showToast]);
  const { data: browser, execute: read } = useAsyncState<SharedBrowser, []>(getSharedBrowser, {
    onError,
  });
  const clear = useAsyncState<SharedBrowser, [string[] | null]>(clearSharedBrowser, { onError });
  // The list the confirm shows is the list it deletes: held as it opened.
  const [asking, setAsking] = useState<SharedBrowser | null>(null);

  useEffect(() => void read().catch(() => {}), [read]);

  const confirm = async (seen: SharedBrowser) => {
    try {
      await clear.execute(seen.sites);
      showToast('Shared browser deleted, with its sign-ins', 'success');
    } catch {
      // Said by onError; the list is read again below.
    }
    setAsking(null);
    await read().catch(() => {});
  };

  if (!browser?.exists) return null;
  return (
    <section className="settings-group" aria-labelledby="agents-settings-shared-browser">
      <h3 className="settings-group__title" id="agents-settings-shared-browser">
        {SHARED_BROWSER_TITLE}
      </h3>
      <div className="settings-section">
        <div className="shared-browser">
          <p className="settings-row-description">{sharedBrowserLine(browser)}</p>
          {!!browser.sites?.length && <Sites sites={browser.sites} />}
          <Button variant="secondary" onClick={() => setAsking(browser)}>
            Delete it and its sign-ins…
          </Button>
        </div>
      </div>
      {asking && (
        <ProjectActionConfirmModal
          title="Delete the shared agents’ browser?"
          body={
            asking.sites === null ? (
              <p>
                It’s deleted with every sign-in in it. The sites couldn’t be listed on this
                computer.
              </p>
            ) : asking.sites.length === 0 ? (
              <p>It’s deleted with everything in it. No sites were found.</p>
            ) : (
              <>
                <p>It’s deleted with its sign-ins to these sites, for every agent:</p>
                <Sites sites={asking.sites} />
              </>
            )
          }
          hint="This can't be undone. Your own Chrome isn't touched. A site may still list the old session in its account settings until you end it there."
          loading={clear.isLoading}
          confirmLabel="Delete"
          loadingLabel="Deleting…"
          confirmVariant="danger"
          onCancel={() => setAsking(null)}
          onConfirm={() => void confirm(asking)}
        />
      )}
    </section>
  );
}
