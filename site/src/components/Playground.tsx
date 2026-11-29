import { useCallback, useEffect, useRef, useState } from 'react';

import { getExamplesList, getLoadErrorFor, hasExamplesFor, loadExamples, onExamplesLoaded } from '../lib/example-store';
import { playgroundDrafts } from '../lib/playground-drafts';
import type { GalleryRecentExample } from '../lib/playground-gallery';
import { importProjectArchive } from '../lib/project-archive';
import { duplicateProject } from '../lib/project-files';
import {
  acquireProjectSession,
  discardProjectSession,
  flushProjectSessions,
  getRetainedProject,
  getRetainedProjects,
  hasUnsavedProjects,
  releaseProjectSession,
} from '../lib/project-session';
import { playgroundProjects } from '../lib/project-store';
import { createTemplateProject } from '../lib/project-templates';
import type { ProjectSummary } from '../lib/project-types';
import { detectRuntimeSupport } from '../lib/runtime-support';
import { channelStorageKey } from '../lib/site-build-info';
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { loadStoredVersion, readUrlState, storeSelectedVersion, writeUrlState } from '../lib/url-state';
import { getVersionById, getVersions, loadVersionCatalog, onVersionsLoaded, type VersionInfo } from '../lib/versions';
import { ExampleBrowser } from './ExampleBrowser';
import { PlaygroundGallery } from './PlaygroundGallery';
import { ProjectWorkspace } from './ProjectWorkspace';

type Route = { kind: 'gallery' | 'example'; version: string } | { kind: 'project'; version: string; projectId: string; run: boolean };
const RECENTS_KEY = channelStorageKey('playground-recents');
const summaryOf = ({ id, name, updatedAt, engine }: ProjectSummary): ProjectSummary => ({
  id,
  name,
  updatedAt,
  engine: { versionId: engine.versionId, packageVersion: engine.packageVersion, sourceSha: engine.sourceSha },
});

const readRoute = (): Route => {
  const id = new URL(window.location.href).searchParams.get('project');
  const state = readUrlState();
  const version = state.version ?? loadStoredVersion() ?? 'current';

  if (id && /^[a-zA-Z0-9_-]{1,160}$/.test(id)) {
    return { kind: 'project', projectId: id, version, run: false };
  }

  return { kind: state.example ? 'example' : 'gallery', version };
};

const readRecents = (): GalleryRecentExample[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]');

    return Array.isArray(value)
      ? value
          .filter(
            (entry): entry is GalleryRecentExample =>
              typeof entry?.path === 'string' && typeof entry?.version === 'string' && typeof entry?.lastOpenedAt === 'number',
          )
          .slice(0, 40)
      : [];
  } catch {
    return [];
  }
};

export const Playground = ({ baseUrl, locale = 'en' }: { baseUrl: string; locale?: 'en' | 'de' }): JSX.Element => {
  const [route, setRoute] = useState<Route>({ kind: 'gallery', version: 'current' });
  const [versions, setVersions] = useState<readonly VersionInfo[]>(() => getVersions());
  const [examples, setExamples] = useState<readonly Example[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [recents, setRecents] = useState<GalleryRecentExample[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sidebarRef = useRef<HTMLButtonElement | null>(null);
  const routeRef = useRef(route);
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  const rememberExample = useCallback((path: string, version: string): void => {
    const next = [
      { path, version, lastOpenedAt: Date.now() },
      ...readRecents().filter(entry => entry.path !== path || entry.version !== version),
    ].slice(0, 40);
    setRecents(next);

    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    } catch {
      /* Recent history is optional; projects remain independently durable. */
    }
  }, []);
  const reloadProjects = useCallback(async (): Promise<void> => {
    try {
      const result = await playgroundProjects.list();
      setProjects(
        [...new Map([...result.projects, ...getRetainedProjects()].map(project => [project.id, summaryOf(project)])).values()].sort(
          (a, b) => b.updatedAt - a.updatedAt,
        ),
      );

      if (result.issues.length) {
        setNotice(
          `${result.issues.length} stored project record(s) could not be read. Their data has been preserved. ${result.issues[0].message}`,
        );
      }
    } catch (error) {
      setProjects(getRetainedProjects().map(summaryOf));
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, []);
  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
    // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- Read browser-owned URL state after hydration; hashes are unavailable to the server.
    setRoute(readRoute());
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- Synchronize browser-owned recent history after hydration.
    setRecents(readRecents());

    const syncRoute = (): void => {
      setRoute(readRoute());
    };

    const media = window.matchMedia('(max-width: 760px)');
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- Subscribe to the browser media query, including its initial value.
    const syncCompact = (): void => setCompact(media.matches);
    syncCompact();

    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (hasUnsavedProjects()) {
        event.preventDefault();
      }
    };

    const save = (): void => {
      if (document.visibilityState === 'hidden') {
        void flushProjectSessions();
      }
    };

    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('visibilitychange', save);
    media.addEventListener('change', syncCompact);
    const stopVersions = onVersionsLoaded(() => setVersions(getVersions()));
    const stopProjects = playgroundProjects.subscribe(() => {
      if (routeRef.current.kind === 'gallery') {
        void reloadProjects();
      }
    });
    void loadVersionCatalog();
    void detectRuntimeSupport();
    void playgroundProjects
      .migrateDrafts(playgroundDrafts.entries())
      .then(result => {
        if (result.issues.length) {
          setNotice('Some session drafts could not be migrated. The original drafts were preserved.');
        }

        return reloadProjects();
      })
      .catch(error => setNotice(error instanceof Error ? error.message : String(error)));

    return () => {
      stopVersions();
      stopProjects();
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', save);
      media.removeEventListener('change', syncCompact);
    };
  }, [baseUrl, reloadProjects]);
  useEffect(() => {
    if (route.kind !== 'gallery') {
      return;
    }

    const update = (): void => {
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- Read the versioned external catalog before subscribing to its load events.
      setExamples(getExamplesList(route.version));
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- Read the same catalog snapshot's loading state.
      setLoaded(hasExamplesFor(route.version));
      // eslint-disable-next-line @eslint-react/set-state-in-effect -- Read the same catalog snapshot's error state.
      setLoadError(getLoadErrorFor(route.version));
    };

    update();
    const stop = onExamplesLoaded(version => {
      if (version === route.version) {
        update();
      }
    });

    if (!getVersionById(route.version)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- The browser URL is validated against the external version registry.
      setLoadError(`The requested version "${route.version}" is not recognized.`);
    } else {
      void loadExamples(route.version);
    }

    return stop;
  }, [route.kind, route.version]);

  const gallery = useCallback((): void => {
    const version = readUrlState().version ?? route.version;
    const url = new URL(`${baseUrl}${locale}/playground/`, window.location.origin);
    url.hash = `/${version}`;
    window.history.pushState(null, '', url);
    setRoute({ kind: 'gallery', version });
    void reloadProjects();
  }, [baseUrl, locale, reloadProjects, route.version]);

  const openProject = (id: string, run = false): void => {
    const url = new URL(`${baseUrl}${locale}/playground/`, window.location.origin);
    url.searchParams.set('project', id);
    window.history.pushState(null, '', url);
    setRoute({ kind: 'project', version: route.version, projectId: id, run });
  };

  const selectExample = (path: string): void => {
    writeUrlState({ version: route.version, example: path });
    const next = [
      { path, version: route.version, lastOpenedAt: Date.now() },
      ...recents.filter(entry => entry.path !== path || entry.version !== route.version),
    ].slice(0, 40);
    setRecents(next);

    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
    } catch {
      /* Recent history is optional. */
    }

    setRoute({ kind: 'example', version: route.version });
  };

  const create = (template = 'blank'): void => {
    try {
      if (template === 'tsx' && route.version !== 'current' && /^0\.(?:[0-9]|1[0-9]|20)\./.test(route.version)) {
        throw new Error('Native ExoJS TSX is unavailable in this release. Choose Current / Next to use the native TSX template.');
      }

      const project = createTemplateProject(template, route.version);
      const session = acquireProjectSession(project);
      openProject(project.id, true);
      releaseProjectSession(session);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <>
      {route.kind === 'gallery' && (
        <>
          {notice && (
            <div role="status" style={{ padding: '16px', color: 'var(--fg)', background: 'var(--bg-panel)' }}>
              {notice}{' '}
              <button type="button" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </div>
          )}
          <PlaygroundGallery
            baseUrl={baseUrl}
            locale={locale}
            examples={examples}
            selectedVersion={getVersionById(route.version)}
            versions={versions}
            loaded={loaded}
            loadError={loadError}
            projects={projects}
            recentExamples={recents}
            onSelectExample={selectExample}
            onSelectVersion={version => {
              storeSelectedVersion(version);
              writeUrlState({ version, example: null });
              setRoute({ kind: 'gallery', version });
            }}
            onRetryCatalog={() => void loadExamples(route.version)}
            onNewProject={template => void create(template)}
            onImportProject={() => inputRef.current?.click()}
            onOpenProject={openProject}
            onDuplicateProject={id => {
              void Promise.resolve(getRetainedProject(id) ?? playgroundProjects.load(id))
                .then(async project => {
                  if (project) {
                    const copy = await playgroundProjects.save(duplicateProject(project), 0);
                    openProject(copy.id);
                  }
                })
                .catch(error => setNotice(String(error)));
            }}
            onDeleteProject={id => {
              const item = projects.find(project => project.id === id);

              if (window.confirm(`Delete "${item?.name ?? 'this project'}" from this browser?`)) {
                void Promise.resolve(getRetainedProject(id) ?? playgroundProjects.load(id))
                  .then(async project => {
                    if (project) {
                      if (project.revision > 0) {
                        await playgroundProjects.remove(id, project.revision);
                      }

                      await discardProjectSession(id);
                      await reloadProjects();
                    }
                  })
                  .catch(error => setNotice(String(error)));
              }
            }}
          />
        </>
      )}
      {route.kind === 'example' && (
        <ExampleBrowser
          baseUrl={baseUrl}
          locale={locale}
          onBackToGallery={gallery}
          onOpenProject={openProject}
          onExampleOpened={rememberExample}
        />
      )}
      {route.kind === 'project' && (
        <div style={{ padding: compact ? '8px' : '16px 24px' }}>
          <ProjectWorkspace
            projectId={route.projectId}
            activeExample={null}
            catalogLoadError={null}
            selectedVersionId={route.version}
            showSidebarToggle={false}
            sidebarOpen={false}
            sidebarToggleRef={sidebarRef}
            onToggleSidebar={() => undefined}
            compact={compact}
            onBack={gallery}
            onOpenProject={openProject}
            runOnMount={route.run}
          />
        </div>
      )}
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';

          if (file) {
            void importProjectArchive(file)
              .then(project => {
                const session = acquireProjectSession(project);
                openProject(project.id, false);
                releaseProjectSession(session);
              })
              .catch(error => setNotice(error instanceof Error ? error.message : String(error)));
          }
        }}
      />
    </>
  );
};
