import paths from '../brand/paths.json';
import { css } from './react-utils';
import styles from './Wordmark.module.scss';

const LETTERS = ['E', 'x', 'o', 'J', 'S'] as const;

interface WordmarkProps {
  /** Letters drawn as lit. Every other one becomes an outline, and the drawing names the count instead of the word. */
  lit?: readonly string[];
  /** The element around it already names the drawing. */
  decorative?: boolean;
}

/**
 * The wordmark in the colour of the surrounding text. `--wordmark-height` is the height of the
 * capitals: the tip of the E rises above it without moving the word.
 */
export const Wordmark = ({ lit, decorative = false }: WordmarkProps): JSX.Element => (
  <svg
    className={css(styles, 'wordmark')}
    viewBox={paths.word.viewBox}
    {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': lit ? `${lit.length} of 5 letters lit` : 'ExoJS' })}
  >
    {LETTERS.map(letter => (
      <path key={letter} d={paths.word.letters[letter]} data-lit={lit?.includes(letter)} />
    ))}
  </svg>
);
