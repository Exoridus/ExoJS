import { useCallback, useEffect, useRef, useState } from 'react';

import { getExamplesList, getLoadErrorFor, hasExamplesFor, loadExamples, onExamplesLoaded } from '../lib/example-store';
import { continueGalleryView } from '../lib/gallery-view';
import { playgroundDrafts } from '../lib/playground-drafts';
import { isDeployedRuntime, releaseArtifactHref } from '../lib/playground-runtime-policy';
import { importProjectArchive } from '../lib/project-archive';
import { duplicateProject } from '../lib/project-files';
import { listSavedWork } from '../lib/project-library';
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
import type { Example } from '../lib/types';
import { configureUrlsFromLocation } from '../lib/url-builder';
import { readUrlState, writeUrlState } from '../lib/url-state';
import { ExampleBrowser } from './ExampleBrowser';
import { PlaygroundGallery } from './PlaygroundGallery';

type Route = { kind: 'gallery' | 'example'; version: string } | { kind: 'project'; version: string; projectId: string; run: boolean };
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

export const Playground = ({ baseUrl }: { baseUrl: string }): JSX.Element => {
  const [route, setRoute] = useState<Route>({ kind: 'gallery', version: 'current' });
  const [examples, setExamples] = useState<readonly Example[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);
  const [savedWorkReady, setSavedWorkReady] = useState(false);
  const [unsaved, setUnsaved] = useState<readonly ProjectSummary[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const routeRef = useRef(route);
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  const listingRef = useRef(0);
  const reloadProjects = useCallback(async (): Promise<void> => {
    const listing = ++listingRef.current;
    setSavedWorkReady(false);
    // An edit made just before leaving the workspace is still on its way to storage.
    await flushProjectSessions();
    let saved: readonly ProjectSummary[] = [];
    let problem: string | null = null;

    try {
      const { projects: own, issues } = await listSavedWork();
      saved = own;

      if (issues.length) {
        problem = `${issues.length} stored project record(s) could not be read. Their data has been preserved. ${issues[0].message}`;
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }

    // A later request knows more than this one.
    if (listing !== listingRef.current) {
      return;
    }

    setProjects(saved);
    setUnsaved(getRetainedProjects().map(summaryOf));
    setSavedWorkReady(problem === null);

    if (problem) {
      setNotice(problem);
    }
  }, []);
  useEffect(() => {
    configureUrlsFromLocation(baseUrl);
    // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- Read browser-owned URL state after hydration; hashes are unavailable to the server.
    setRoute(readRoute());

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

        // Other routes list them when the visitor comes to the gallery.
        return readRoute().kind === 'gallery' ? reloadProjects() : undefined;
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
            void reloadProjects();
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
            savedWorkReady={savedWorkReady}
            unsavedProjects={unsaved}
            onSelectExample={selectExample}
            onRetryCatalog={() => void loadExamples(route.version).then(reloadProjects)}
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
              const confirmed = window.confirm(`Delete "${item?.name ?? 'this project'}" from this browser?`);

              if (confirmed) {
                void Promise.resolve(getRetainedProject(id) ?? playgroundProjects.load(id))
                  .then(async project => {
                    if (project) {
                      await playgroundProjects.remove(id, project.revision);
                      await discardProjectSession(id);
                      await reloadProjects();
                    }
                  })
                  .catch(error => setNotice(String(error)));
              }

              return confirmed;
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
