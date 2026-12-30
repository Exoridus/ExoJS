import { chooseTheme, useTheme } from '../lib/theme';
import { Glyph } from './Glyph';
import { css, cx } from './react-utils';
import styles from './ThemeToggle.module.scss';

export const ThemeToggle = (): JSX.Element => {
  const theme = useTheme();

  return (
    <div className={cx(css(styles, 'root'), css(styles, 'theme-toggle'))} role="group" aria-label="Theme selector">
      <button
        type="button"
        aria-label="Use dark theme"
        data-active={theme === 'dark' ? 'true' : 'false'}
        aria-pressed={theme === 'dark'}
        onClick={() => chooseTheme('dark')}
      >
        <Glyph name="moon" size={20} />
      </button>
      <button
        type="button"
        aria-label="Use light theme"
        data-active={theme === 'light' ? 'true' : 'false'}
        aria-pressed={theme === 'light'}
        onClick={() => chooseTheme('light')}
      >
        <Glyph name="sun" size={20} />
      </button>
    </div>
  );
};
