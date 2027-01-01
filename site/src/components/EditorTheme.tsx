import { useState, useSyncExternalStore } from 'react';

import styles from './EditorCode.module.scss';
import { css } from './react-utils';

const key = 'exo-editor-theme';
const siteTheme = (): string => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');

const observeTheme = (notify: () => void): (() => void) => {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return () => observer.disconnect();
};

export const useEditorTheme = () => {
  const site = useSyncExternalStore(observeTheme, siteTheme, () => 'dark');
  const [choice, setChoice] = useState(() => {
    try {
      const saved = localStorage.getItem(key);

      if (saved === 'light' || saved === 'dark') {
        return saved;
      }
    } catch {
      // Storage is optional for the editor.
    }

    return 'auto';
  });
  const selector = (
    <select
      aria-label="Editor theme"
      title="Editor theme"
      className={css(styles, 'theme')}
      value={choice}
      onChange={event => {
        const value = event.currentTarget.value;
        setChoice(value);

        try {
          localStorage.setItem(key, value);
        } catch {
          // Keep the selection until the editor is closed.
        }
      }}
    >
      <option value="auto">Auto</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );

  return { selector, theme: `sundial-${choice === 'auto' ? site : choice}` };
};
