/**
 * Settings → Appearance → Advanced: settings few people need, folded away.
 * Today it holds the Chat width; closed by default so the page stays short.
 *
 * @module components/dashboard/AppearanceAdvanced
 */

import { useState } from 'react';
import { TextButton } from '../primitives/TextButton';
import { ChatWidthSetting } from './ChatWidthSetting';

export function AppearanceAdvanced() {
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
        </div>
      )}
    </section>
  );
}
