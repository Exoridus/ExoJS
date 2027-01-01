import { type MouseEvent, useEffect, useRef, useState } from 'react';

import { appInfo } from '../lib/app-info';
import { hasVisibleModal, isGlobalSearchShortcut } from '../lib/search-shortcuts';
import { siteTools } from '../lib/site-tools';
import { publicationHref } from '../lib/version-notice';
import { BottomSheet } from './BottomSheet';
import styles from './ExoHeader.module.scss';
import { GlobalSearch, GlobalSearchPanel } from './GlobalSearch';
import { Glyph } from './Glyph';
import { css, cx, useClientValue } from './react-utils';
import { ThemeToggle } from './ThemeToggle';
import { ToolsMenu } from './ToolsMenu';
import { VersionPicker } from './VersionPicker';
import { Wordmark } from './Wordmark';

export interface ExoHeaderProps {
  baseUrl: string;
  currentPath: string;
  versionLabel: string;
}

export const ExoHeader = ({ baseUrl, currentPath, versionLabel }: ExoHeaderProps): JSX.Element => {
  const [menuOpen, setMenuOpen] = useState(false);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sheetOpener, setSheetOpener] = useState<HTMLElement | null>(null);
  // Stable 0.22 uses localized routes. Later builds redirect these bookmarks.
  const navigationBase = useClientValue(() => (location.pathname.startsWith('/ExoJS/blog/') ? '/ExoJS/' : baseUrl), baseUrl);
  const homeHref = navigationBase;
  const guideHref = `${navigationBase}guide/`;
  const playgroundHref = `${navigationBase}playground/`;
  const apiHref = `${navigationBase}api/`;
  const benchmarksHref = `${navigationBase}benchmarks/`;
  const blogHref = useClientValue(() => publicationHref(baseUrl, location.pathname, `${baseUrl}blog/`), `${baseUrl}blog/`);
  const npmUrl = appInfo.packageName ? `https://www.npmjs.com/package/${appInfo.packageName}` : '';

  const openMenu = (event: MouseEvent<HTMLButtonElement>): void => {
    setSheetOpener(event.currentTarget);
    setSearchOpen(false);
    setMenuOpen(true);
  };

  const openSearch = (event: MouseEvent<HTMLButtonElement>): void => {
    setSheetOpener(event.currentTarget);
    setMenuOpen(false);
    setSearchOpen(true);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const trigger = searchTriggerRef.current;

      if (event.defaultPrevented || event.isComposing || !trigger?.getClientRects().length || trigger.closest('[inert]')) {
        return;
      }

      if (isGlobalSearchShortcut(event) && !hasVisibleModal()) {
        event.preventDefault();
        setSheetOpener(trigger);
        setMenuOpen(false);
        setSearchOpen(true);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const dismissSheets = (): void => {
    setMenuOpen(false);
    setSearchOpen(false);
  };

  return (
    <div className={css(styles, 'root')} data-app-header>
      <header className={css(styles, 'header')} role="banner">
        <button
          className={cx(css(styles, 'mobile-tool'), css(styles, 'mobile-menu'))}
          type="button"
          aria-label="Open menu"
          aria-haspopup="dialog"
          aria-controls="global-menu-sheet"
          aria-expanded={menuOpen}
          onClick={openMenu}
        >
          <Glyph name="menu" size={20} />
        </button>
        <a className={css(styles, 'brand')} href={homeHref} aria-label="ExoJS home">
          <Wordmark decorative />
        </a>
        {currentPath.startsWith(playgroundHref) && <div id="playground-context" className={css(styles, 'context')} />}
        <nav className={css(styles, 'nav')} aria-label="Primary">
          <a href={playgroundHref} data-active={currentPath.startsWith(playgroundHref) ? 'true' : 'false'}>
            Playground
          </a>
          <a href={guideHref} data-active={currentPath.startsWith(guideHref) ? 'true' : 'false'}>
            Guide
          </a>
          <a href={apiHref} data-active={currentPath.startsWith(apiHref) ? 'true' : 'false'}>
            API
          </a>
          <a href={benchmarksHref} data-active={currentPath.startsWith(benchmarksHref) ? 'true' : 'false'}>
            Benchmarks
          </a>
          <ToolsMenu baseUrl={navigationBase} currentPath={currentPath} />
          <a href={blogHref} data-active={currentPath.startsWith(`${baseUrl}blog/`) ? 'true' : 'false'}>
            Blog
          </a>
        </nav>
        <div className={css(styles, 'spacer')} />
        <div className={css(styles, 'tools')}>
          <div className={css(styles, 'search-slot')}>
            <GlobalSearch baseUrl={baseUrl} />
          </div>
          <VersionPicker baseUrl={baseUrl} currentPath={currentPath} label={versionLabel} />
          <ThemeToggle />
        </div>
        <div className={css(styles, 'mobile-tools')}>
          <button
            className={css(styles, 'mobile-tool')}
            type="button"
            ref={searchTriggerRef}
            aria-label="Open search"
            aria-haspopup="dialog"
            aria-controls="global-search-sheet"
            aria-expanded={searchOpen}
            onClick={openSearch}
          >
            <Glyph name="search" size={20} />
          </button>
        </div>
      </header>
      <BottomSheet open={searchOpen} title="Search" opener={sheetOpener} onOpenChange={setSearchOpen}>
        <div id="global-search-sheet" className={css(styles, 'sheet-block')}>
          {searchOpen && <GlobalSearchPanel baseUrl={baseUrl} onNavigate={dismissSheets} />}
        </div>
      </BottomSheet>
      <BottomSheet open={menuOpen} title="Menu" opener={sheetOpener} onOpenChange={setMenuOpen}>
        <div id="global-menu-sheet" className={css(styles, 'sheet-grid')}>
          <section className={css(styles, 'sheet-block')}>
            <h3>NAVIGATE</h3>
            <VersionPicker baseUrl={baseUrl} currentPath={currentPath} label={versionLabel} />
            <div className={css(styles, 'sheet-links')}>
              <a href={homeHref} aria-current={currentPath === homeHref ? 'page' : undefined} onClick={dismissSheets}>
                Home
              </a>
              <a href={playgroundHref} aria-current={currentPath.startsWith(playgroundHref) ? 'page' : undefined} onClick={dismissSheets}>
                Playground
              </a>
              <a href={guideHref} aria-current={currentPath.startsWith(guideHref) ? 'page' : undefined} onClick={dismissSheets}>
                Guide
              </a>
              <a href={apiHref} aria-current={currentPath.startsWith(apiHref) ? 'page' : undefined} onClick={dismissSheets}>
                API
              </a>
              <a href={benchmarksHref} aria-current={currentPath.startsWith(benchmarksHref) ? 'page' : undefined} onClick={dismissSheets}>
                Benchmarks
              </a>
              <a href={blogHref} aria-current={currentPath.startsWith(`${baseUrl}blog/`) ? 'page' : undefined} onClick={dismissSheets}>
                Blog
              </a>
            </div>
          </section>
          <section className={css(styles, 'sheet-block')}>
            <h3>TOOLS</h3>
            <div className={css(styles, 'sheet-links')}>
              {siteTools(navigationBase).map(({ href, title }) => (
                <a key={href} href={href} onClick={dismissSheets}>
                  {title}
                </a>
              ))}
            </div>
          </section>
          <section className={css(styles, 'sheet-block')}>
            <h3>THEME</h3>
            <ThemeToggle />
          </section>
          <section className={css(styles, 'sheet-block')}>
            <h3>PROJECT</h3>
            <div className={css(styles, 'sheet-links')}>
              {appInfo.repositoryUrl && (
                <a href={appInfo.repositoryUrl} rel="noopener noreferrer" target="_blank">
                  GitHub
                </a>
              )}
              {npmUrl && (
                <a href={npmUrl} rel="noopener noreferrer" target="_blank">
                  npm
                </a>
              )}
            </div>
          </section>
          <section className={css(styles, 'sheet-block')}>
            <h3>VERSION</h3>
            <p className={css(styles, 'sheet-note')}>v{appInfo.version}</p>
          </section>
        </div>
      </BottomSheet>
    </div>
  );
};
