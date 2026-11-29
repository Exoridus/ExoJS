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
        <span className={css(styles, 'unavailable')} aria-label={unavailableReason || 'Unavailable in this browser'}>
          !
        </span>
      )}
    </a>
  );
};
