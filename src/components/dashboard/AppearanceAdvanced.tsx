/**
 * Settings → Appearance → Advanced: settings few people need, folded away.
 * It holds the Chat width and the next-message suggestions; closed by default so the page stays short.
 *
 * @module components/dashboard/AppearanceAdvanced
 */

import { useState } from 'react';
import { TextButton } from '../primitives/TextButton';
import { ChatWidthSetting } from './ChatWidthSetting';
import { Row, Toggle } from '../agents/AgentSettingsRows';
import { useOptionalToast } from '../../contexts/ToastContext';
import {
  setComposerSuggestionsEnabled,
  useComposerSuggestionsEnabled,
} from '../../lib/composerSuggestionSetting';

export function AppearanceAdvanced() {
  const { showToast } = useOptionalToast();
  const suggestions = useComposerSuggestionsEnabled();
  const [open, setOpen] = useState(false);
  return (
    <section className="settings-group" aria-label="Advanced appearance">
      <TextButton
        className="settings-advanced-toggle"
        aria-expanded={open}
        aria-controls="appearance-advanced-body"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Hide advanced' : 'Advanced'}
      </TextButton>
      {open && (
        <div className="settings-section" id="appearance-advanced-body">
          <ChatWidthSetting />
          <Row
            label="Suggest what to say next"
            description="After a reply, Claude Code guesses your next message and shows it in the empty message box with a Tab hint. Claude Code stays open a moment longer after each reply while this is on."
          >
            <Toggle
              on={suggestions}
              label="Suggest what to say next"
              onChange={(next) => {
                setComposerSuggestionsEnabled(next).catch(() => {
                  showToast("Couldn't save that setting", 'error');
                });
              }}
            />
          </Row>
        </div>
      )}
    </section>
  );
}
