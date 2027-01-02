import type { AnchorHTMLAttributes, MouseEvent } from 'react';

import styles from './NavigationLink.module.scss';
import { css } from './react-utils';

export interface NavigationLinkProps {
  active: boolean;
  description: string;
  href: string;
  path: string;
  title: string;
  unavailable: boolean;
  unavailableReason: string;
  onSelectExample(path: string): void;
  previewBindings?: Pick<AnchorHTMLAttributes<HTMLAnchorElement>, 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur' | 'onKeyDown'>;
}

export const NavigationLink = ({
  active,
  description,
  href,
  path,
  title,
  unavailable,
  unavailableReason,
  onSelectExample,
  previewBindings,
}: NavigationLinkProps): JSX.Element => {
  const tooltip = unavailable ? `${title}\n${unavailableReason || 'Unavailable in this browser.'}` : description || title;

  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!path) {
      return;
    }

    if (event.button !== 0) {
      return;
    }

    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    event.preventDefault();
    onSelectExample(path);
  };

  return (
    <a
      href={href}
      className={css(styles, 'link')}
      aria-description={tooltip}
      data-active={active ? 'true' : undefined}
      data-unavailable={unavailable ? 'true' : undefined}
      aria-current={active ? 'page' : undefined}
      data-modal-initial-focus={active ? '' : undefined}
      {...previewBindings}
      onClick={onClick}
    >
      <span className={css(styles, 'title')}>{title}</span>
      {unavailable && (
        <svg
          className={css(styles, 'unavailable')}
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          role="img"
          aria-label={unavailableReason || 'Unavailable in this browser'}
        >
          <circle cx="8" cy="8" r="6" />
          <path d="m4 12 8-8" />
        </svg>
      )}
    </a>
  );
};
