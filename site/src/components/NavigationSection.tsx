import { type ReactNode, useEffect, useRef } from 'react';

import { channelStorageKey } from '../lib/site-build-info';
import styles from './NavigationSection.module.scss';
import { css } from './react-utils';

interface SectionState {
  open: boolean;
  activePath: string | null;
}

const readSectionState = (key: string): SectionState | null => {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<SectionState> | null;

    return value && typeof value.open === 'boolean' && (typeof value.activePath === 'string' || value.activePath === null)
      ? { open: value.open, activePath: value.activePath }
      : null;
  } catch {
    return null;
  }
};

const writeSectionState = (key: string, state: SectionState): void => {
  try {
    sessionStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Browsing and native disclosure controls still work when storage is disabled.
  }
};

export interface NavigationSectionProps {
  children: ReactNode;
  headline: string;
  unavailableCount: number;
  activePath?: string;
  initiallyOpen?: boolean;
}

export const NavigationSection = ({
  children,
  headline,
  unavailableCount,
  activePath,
  initiallyOpen = false,
}: NavigationSectionProps): JSX.Element => {
  const sectionRef = useRef<HTMLDetailsElement | null>(null);
  const storageKey = channelStorageKey(`navigation-section:${headline}`);

  useEffect(() => {
    const section = sectionRef.current;

    if (!section) {
      return;
    }

    const saved = readSectionState(storageKey);
    section.open = saved?.open ?? (Boolean(activePath) || initiallyOpen);

    if (activePath && activePath !== saved?.activePath) {
      section.open = true;
    }

    writeSectionState(storageKey, { open: section.open, activePath: activePath ?? null });

    return () => writeSectionState(storageKey, { open: section.open, activePath: activePath ?? null });
  }, [activePath, initiallyOpen, storageKey]);

  return (
    <details
      ref={sectionRef}
      className={css(styles, 'root')}
      onToggle={event => writeSectionState(storageKey, { open: event.currentTarget.open, activePath: activePath ?? null })}
    >
      <summary className={css(styles, 'heading')}>
        <svg className={css(styles, 'chevron')} viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
          <path d="m4 2 4 4-4 4" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <h2 className={css(styles, 'title')}>{headline}</h2>
        {unavailableCount > 0 && (
          <span className={css(styles, 'count')} title={`${unavailableCount} unavailable example${unavailableCount === 1 ? '' : 's'}`}>
            {unavailableCount}
          </span>
        )}
      </summary>
      <div className={css(styles, 'content')}>{children}</div>
    </details>
  );
};
