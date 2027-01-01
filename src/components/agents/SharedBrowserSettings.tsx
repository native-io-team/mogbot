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
  alsoLeftLine,
  clearSharedBrowser,
  getSharedBrowser,
  SHARED_BROWSER_TITLE,
  sharedBrowserHere,
  sharedBrowserLine,
  type SharedBrowser,
} from '../../lib/sharedBrowser';

function Sites({ sites }: { sites: string[] }) {
  return (
    <ul className="shared-browser__sites" tabIndex={0} aria-label="Sites signed in there">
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
  const clear = useAsyncState<SharedBrowser, [SharedBrowser]>(clearSharedBrowser, { onError });
  // The list the confirm shows is the list it deletes: held as it opened.
  const [asking, setAsking] = useState<SharedBrowser | null>(null);

  useEffect(() => void read().catch(() => {}), [read]);

  const confirm = async (shown: SharedBrowser) => {
    try {
      await clear.execute(shown);
      showToast('Shared browser deleted, with its sign-ins', 'success');
    } catch {
      // Said by onError; the list is read again below.
    }
    setAsking(null);
    await read().catch(() => {});
  };

  if (!sharedBrowserHere(browser)) return null;
  return (
    <section className="settings-group" aria-labelledby="agents-settings-shared-browser">
      <h3 className="settings-group__title" id="agents-settings-shared-browser">
        {SHARED_BROWSER_TITLE}
      </h3>
      <div className="settings-section">
        <div className="shared-browser">
          <p className="settings-row-description">{sharedBrowserLine(browser)}</p>
          {!!browser.sites?.length && <Sites sites={browser.sites} />}
          {alsoLeftLine(browser) && (
            <p className="settings-row-description">{alsoLeftLine(browser)}</p>
          )}
          <Button variant="secondary" onClick={() => setAsking(browser)}>
            {browser.exists ? 'Delete it and its sign-ins…' : 'Finish deleting it…'}
          </Button>
        </div>
      </div>
      {asking && (
        <ProjectActionConfirmModal
          title="Delete the shared agents’ browser?"
          body={
            !asking.exists ? (
              <p>What’s left of it is deleted, with any sign-ins still in it.</p>
            ) : asking.sites === null ? (
              <p>
                It’s deleted with everything in it, including every sign-in. The sites couldn’t be
                listed on this computer.
              </p>
            ) : asking.sites.length === 0 ? (
              <p>
                It’s deleted with everything in it. No sites were found, but there may be sign-ins
                we couldn’t list.
              </p>
            ) : (
              <>
                <p>
                  It’s deleted with everything in it, including any sign-ins to these sites, for
                  every agent:
                </p>
                <Sites sites={asking.sites} />
                <p>There may be others we couldn’t list.</p>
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
