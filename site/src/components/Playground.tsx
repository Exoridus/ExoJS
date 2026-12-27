import { useCallback, useEffect, useRef, useState } from 'react';

import { getExamplesList, getLoadErrorFor, hasExamplesFor, loadExamples, onExamplesLoaded } from '../lib/example-store';
import { continueGalleryView } from '../lib/gallery-view';
import { playgroundDrafts } from '../lib/playground-drafts';
import type { GalleryRecentExample } from '../lib/playground-gallery';
import { isDeployedRuntime, releaseArtifactHref } from '../lib/playground-runtime-policy';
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
import { channelStorageKey } from '../lib/site-build-info';
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { readUrlState, writeUrlState } from '../lib/url-state';
import { ExampleBrowser } from './ExampleBrowser';
import { PlaygroundGallery } from './PlaygroundGallery';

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
  const requestedVersion = state.version ?? 'current';
  const version = isDeployedRuntime(requestedVersion) ? 'current' : requestedVersion;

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

export const Playground = ({ baseUrl }: { baseUrl: string }): JSX.Element => {
  const [route, setRoute] = useState<Route>({ kind: 'gallery', version: 'current' });
  const [examples, setExamples] = useState<readonly Example[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [recents, setRecents] = useState<GalleryRecentExample[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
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
      const next = readRoute();
      setRoute(next);

      // A project created since the gallery was last shown belongs in it.
      if (next.kind === 'gallery') {
        void reloadProjects();
      }
    };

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
    const stopProjects = playgroundProjects.subscribe(() => {
      if (routeRef.current.kind === 'gallery') {
        void reloadProjects();
      }
    });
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
      stopProjects();
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('visibilitychange', save);
    };
  }, [baseUrl, reloadProjects]);
  useEffect(() => {
    if (route.kind !== 'gallery' || !isDeployedRuntime(route.version)) {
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

    void loadExamples(route.version);

    return stop;
  }, [route.kind, route.version]);

  const gallery = useCallback((): void => {
    const version = 'current';
    const url = new URL(`${baseUrl}playground/`, window.location.origin);
    url.hash = `/${version}`;
    window.history.pushState(continueGalleryView(), '', url);
    setRoute({ kind: 'gallery', version });
    void reloadProjects();
  }, [baseUrl, reloadProjects]);

  const openProject = (id: string, run = false): void => {
    const url = new URL(`${baseUrl}playground/`, window.location.origin);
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
      const project = createTemplateProject(template, 'current');
      const session = acquireProjectSession(project);
      openProject(project.id, true);
      releaseProjectSession(session);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };

  if (!isDeployedRuntime(route.version) && route.kind !== 'project') {
    return (
      <section style={{ maxWidth: '42rem', padding: '2rem', margin: '2rem auto' }} aria-label="Historical Playground">
        <h1>This Playground runs the deployed Engine</h1>
        <p>
          This link requests ExoJS {route.version}. Its matching runtime, examples and editor declarations are not included in this
          deployment. Your saved projects have not been changed.
        </p>
        <p>
          <a href={releaseArtifactHref(route.version)}>Find the matching release artifact</a>
        </p>
        <button
          type="button"
          onClick={() => {
            const path = readUrlState().example;
            writeUrlState({ version: 'current', example: path });
            setRoute({ kind: path ? 'example' : 'gallery', version: 'current' });
          }}
        >
          Open this deployment instead
        </button>
      </section>
    );
  }

  return (
    <>
      {notice && (
        <div
          role="status"
          style={{
            padding: '12px 16px',
            color: 'var(--fg)',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--line)',
            ...(route.kind === 'gallery'
              ? {}
              : {
                  position: 'fixed',
                  right: 12,
                  top: 72,
                  maxWidth: 'min(30rem, calc(100vw - 24px))',
                  zIndex: 90,
                  boxShadow: 'var(--shadow-2)',
                }),
          }}
        >
          {notice}{' '}
          <button type="button" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {route.kind === 'gallery' && (
        <>
          <PlaygroundGallery
            baseUrl={baseUrl}
            examples={examples}
            selectedVersion={null}
            loaded={loaded}
            loadError={loadError}
            projects={projects}
            recentExamples={recents}
            onSelectExample={selectExample}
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
          onBackToGallery={gallery}
          externalNotice={notice}
          onImportProject={() => inputRef.current?.click()}
          onOpenProject={openProject}
          onExampleOpened={rememberExample}
        />
      )}
      {route.kind === 'project' && (
        <ExampleBrowser
          baseUrl={baseUrl}
          projectId={route.projectId}
          runOnMount={route.run}
          onBackToGallery={gallery}
          externalNotice={notice}
          onImportProject={() => inputRef.current?.click()}
          onOpenProject={openProject}
          onExampleOpened={rememberExample}
        />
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
