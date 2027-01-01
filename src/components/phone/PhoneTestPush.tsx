/**
 * PhoneTestPush — "Send a test notification": one push to each paired phone
 * through the real send path, and what the notification service said, one
 * line per phone. Accepted is not delivered; the lines never say it is.
 *
 * @module components/phone/PhoneTestPush
 */

import { Button } from '../primitives/Button';
import { useAsyncState } from '../../hooks/useAsyncState';
import { asCommandError, formatCommandError } from '../../lib/errors';
import { sendTestPush, testPushLine, TEST_PUSH_COPY } from '../../lib/companion';

export function PhoneTestPush({ disabled = false }: { disabled?: boolean }) {
  const test = useAsyncState(() => sendTestPush());
  const results = test.data;
  return (
    <div className="phone-test-push">
      <div>
        <Button
          variant="secondary"
          size="compact"
          disabled={disabled || test.isLoading}
          onClick={() => void test.execute()}
        >
          {test.isLoading ? TEST_PUSH_COPY.sending : TEST_PUSH_COPY.button}
        </Button>
      </div>
      <p className="phone-footnote">{TEST_PUSH_COPY.hint}</p>
      <div className="phone-test-push__lines" role="status" aria-live="polite">
        {test.error ? (
          <p className="phone-error">{formatCommandError(asCommandError(test.error))}</p>
        ) : results && results.length === 0 ? (
          <p className="phone-footnote">{TEST_PUSH_COPY.none}</p>
        ) : (
          results?.map((r) => (
            <p key={r.deviceId} className="phone-footnote" data-outcome={r.outcome}>
              {testPushLine(r)}
            </p>
          ))
        )}
      </div>
    </div>
  );
}
