import { useEffect, useState } from 'react';

import { Glyph } from '../components/Glyph';
import { css } from '../components/react-utils';
import styles from './CopyCommand.module.scss';

/** A command for the terminal. The whole line copies it. */
export const CopyCommand = ({ command }: { command: string }): JSX.Element => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = setTimeout(() => setCopied(false), 1800);

    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      // Without permission the text can still be selected by hand.
    }
  };

  return (
    <button type="button" className={css(styles, 'command')} onClick={() => void copy()}>
      <code>{command}</code>
      <span aria-live="polite">
        <Glyph name={copied ? 'check' : 'copy'} size={16} />
        {copied ? 'Copied' : 'Copy'}
      </span>
    </button>
  );
};
