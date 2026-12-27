import { useRef } from 'react';

import { siteTools } from '../lib/site-tools';
import { Glyph } from './Glyph';
import { css } from './react-utils';
import styles from './ToolsMenu.module.scss';
import { usePopover } from './usePopover';

/** Tools have no order to read them in, so they open from a menu that says what each one is for. */
export const ToolsMenu = ({ baseUrl, currentPath }: { baseUrl: string; currentPath: string }): JSX.Element => {
  const menuRef = useRef<HTMLDetailsElement>(null);
  const closeOnEscape = usePopover(menuRef);

  return (
    <details ref={menuRef} className={css(styles, 'menu')} onKeyDown={closeOnEscape}>
      <summary data-active={currentPath.startsWith(`${baseUrl}tools/`)}>
        Tools <Glyph name="down" size={14} />
      </summary>
      <div className={css(styles, 'panel')}>
        {siteTools(baseUrl).map(({ href, icon, text, title }) => (
          <a key={href} href={href} aria-current={currentPath === href ? 'page' : undefined}>
            <Glyph name={icon} size={24} />
            <strong>{title}</strong>
            <span>{text}</span>
          </a>
        ))}
      </div>
    </details>
  );
};
