import { useCallback, useEffect, useRef, useState } from 'react';

import { getPlaygroundDefault } from '../lib/curation-catalog';
import {
  getExampleByPath,
  getExamplesList,
  getLoadErrorFor,
  getNestedExamples,
  hasExamplesFor,
  loadExamples,
  onExamplesLoaded,
} from '../lib/example-store';
import { detectRuntimeSupport } from '../lib/runtime-support';
import { channelStorageKey } from '../lib/site-build-info';
import type { Example, ExamplesMap } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { readUrlState, writeUrlState } from '../lib/url-state';
import { getVersionById } from '../lib/versions';
import { BottomSheet } from './BottomSheet';
import styles from './ExampleBrowser.module.scss';
import { Navigation } from './Navigation';
import { ProjectWorkspace } from './ProjectWorkspace';
import { css } from './react-utils';
import { ToastStack } from './ToastStack';

export interface ExampleBrowserProps {
  baseUrl: string;
  locale?: 'en' | 'de';
  projectId?: string;
  externalNotice?: string | null;
  runOnMount?: boolean;
  onBackToGallery?(): void;
  onImportProject?(): void;
  onOpenProject?(id: string): void;
  onExampleOpened?(path: string, version: string): void;
}

const NAVIGATION_KEY = channelStorageKey('playground-navigation');

export const ExampleBrowser = ({
  baseUrl,
  locale = 'en',
  projectId,
  externalNotice,
  runOnMount,
  onBackToGallery,
  onImportProject,
  onOpenProject,
  onExampleOpened,
}: ExampleBrowserProps): JSX.Element => {
  const [examples, setExamples] = useState<ExamplesMap>(() => new Map());
  const [activeExample, setActiveExample] = useState<Example | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [compact, setCompact] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [navigationOpener, setNavigationOpener] = useState<HTMLElement | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const current = getVersionById('current');
  const galleryHref = `${baseUrl}${locale}/playground/`;

  const synchronize = useCallback((): void => {
    setExamples(getNestedExamples('current'));
    setLoaded(hasExamplesFor('current'));
    setLoadError(getLoadErrorFor('current'));

    if (projectId) {
      setActiveExample(null);
      setSelectionError(null);

      return;
    }

    const requested = readUrlState().example;
    const example = requested ? getExampleByPath('current', requested) : getPlaygroundDefault(getExamplesList('current'));
    setActiveExample(example ?? null);
    setSelectionError(
      requested && !example && hasExamplesFor('current')
        ? 'This example is not included in this deployment. Choose another example from the navigation.'
        : null,
    );
  }, [projectId]);

  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
    const initialFrame = requestAnimationFrame(synchronize);
    const stop = onExamplesLoaded(version => {
      if (version === 'current') {
        synchronize();
      }
    });
    void loadExamples('current');
    void detectRuntimeSupport();
    window.addEventListener('popstate', synchronize);
    window.addEventListener('hashchange', synchronize);

    return () => {
      cancelAnimationFrame(initialFrame);
      stop();
      window.removeEventListener('popstate', synchronize);
      window.removeEventListener('hashchange', synchronize);
    };
  }, [baseUrl, synchronize]);

  useEffect(() => {
    if (activeExample) {
      onExampleOpened?.(activeExample.path, 'current');
    }
  }, [activeExample, onExampleOpened]);

  useEffect(() => {
    const phone = window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px)');
    const narrow = window.matchMedia('(max-width: 1119px)');

    const update = (): void => {
      setCompact(phone.matches);
      setDrawer(narrow.matches);
      setMobileNavigationOpen(false);
    };

    const initialFrame = requestAnimationFrame(() => {
      update();

      try {
        setSidebarOpen(localStorage.getItem(NAVIGATION_KEY) !== 'closed');
      } catch {
        /* Optional navigation preference. */
      }
    });

    phone.addEventListener('change', update);
    narrow.addEventListener('change', update);

    return () => {
      cancelAnimationFrame(initialFrame);
      phone.removeEventListener('change', update);
      narrow.removeEventListener('change', update);
    };
  }, []);

  const toggleSidebar = (): void => {
    if (drawer) {
      setNavigationOpener(sidebarToggleRef.current);
      setMobileNavigationOpen(value => !value);

      return;
    }

    const next = !sidebarOpen;
    setSidebarOpen(next);

    try {
      localStorage.setItem(NAVIGATION_KEY, next ? 'open' : 'closed');
    } catch {
      /* Optional preference. */
    }
  };

  const selectExample = (path: string): void => {
    writeUrlState({ version: 'current', example: path });
    synchronize();
    setMobileNavigationOpen(false);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  useEffect(() => {
    const openNavigation = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'e') {
        event.preventDefault();

        if (window.matchMedia('(max-width: 1119px)').matches) {
          setNavigationOpener(document.activeElement as HTMLElement | null);
          setMobileNavigationOpen(true);
        } else {
          setSidebarOpen(true);
        }

        setFocusRequest(value => value + 1);
      }
    };

    document.addEventListener('keydown', openNavigation);

    return () => document.removeEventListener('keydown', openNavigation);
  }, []);

  const navigation = (
    <Navigation
      baseUrl={baseUrl}
      galleryHref={galleryHref}
      onOpenGallery={onBackToGallery}
      focusSearchRequest={focusRequest}
      locale={locale}
      examples={examples}
      activeExample={activeExample}
      selectedVersion={current}
      loaded={loaded}
      loadError={loadError}
      onSelectExample={selectExample}
    />
  );

  return (
    <section className={css(styles, 'root')} data-sidebar={!drawer && sidebarOpen ? 'open' : 'closed'}>
      {!drawer && sidebarOpen && (
        <aside id="playground-navigation" aria-label="Examples" className={css(styles, 'side-content')}>
          {navigation}
        </aside>
      )}
      <div className={css(styles, 'main-content')}>
        <ProjectWorkspace
          projectId={projectId}
          externalNotice={externalNotice}
          onBack={onBackToGallery}
          onImportProject={onImportProject}
          onOpenProject={onOpenProject}
          runOnMount={projectId ? runOnMount : true}
          selectionError={selectionError}
          onSelectStartingExample={() => {
            const first = getPlaygroundDefault(getExamplesList('current'));

            if (first) {
              selectExample(first.path);
            }
          }}
          onRecoverCurrent={() => {
            writeUrlState({ version: 'current', example: null });
            synchronize();
          }}
          onRetryCatalog={() => void loadExamples('current')}
          activeExample={activeExample}
          compact={compact}
          catalogLoadError={loadError}
          selectedVersionId="current"
          showSidebarToggle
          sidebarOpen={drawer ? mobileNavigationOpen : sidebarOpen}
          sidebarToggleRef={sidebarToggleRef}
          onToggleSidebar={toggleSidebar}
        />
      </div>
      {drawer && (
        <BottomSheet open={mobileNavigationOpen} title="Examples" opener={navigationOpener} onOpenChange={setMobileNavigationOpen}>
          <div className={css(styles, 'sheet-navigation')}>{navigation}</div>
        </BottomSheet>
      )}
      <ToastStack />
    </section>
  );
};
