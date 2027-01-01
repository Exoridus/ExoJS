import { type Ref, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { findExampleCompanions } from '../lib/example-companions';
import { getExampleByPath, hasExamplesFor, loadExamples, loadExampleSource } from '../lib/example-store';
import { isProjectRuntimeCompatible, releaseArtifactHref } from '../lib/playground-runtime-policy';
import { prepareExampleAssets } from '../lib/project-example-assets';
import { downloadProject } from '../lib/project-export';
import { duplicateProject } from '../lib/project-files';
import { acquireStoredProjectSession, discardProjectSession, type ProjectSession } from '../lib/project-session';
import { loadExampleProjectSession, projectEngine } from '../lib/project-source';
import { playgroundProjects } from '../lib/project-store';
import type { PlaygroundProject } from '../lib/project-types';
import { siteBuild } from '../lib/site-build-info';
import { buildPublicUrl } from '../lib/url-builder';
import { Editor, type EditorProps } from './Editor';
import styles from './ProjectWorkspace.module.scss';
import { css } from './react-utils';

export interface ProjectWorkspaceProps extends EditorProps {
  projectId?: string;
  showSidebarToggle: boolean;
  sidebarOpen: boolean;
  sidebarToggleRef: Ref<HTMLButtonElement>;
  onToggleSidebar(): void;
  onBack?(): void;
  onImportProject?(): void;
  onOpenProject?(id: string): void;
  runOnMount?: boolean;
}

export const ProjectWorkspace = (props: ProjectWorkspaceProps): JSX.Element => {
  const example = props.activeExample;
  const sourcePath = example?.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example?.path;
  const identity = props.projectId ? `project:${props.projectId}` : `example:${props.selectedVersionId}/${sourcePath ?? ''}`;

  // Back to an example starts a new acquisition, never an earlier result for its id.
  return <WorkspaceAcquisition key={identity} identity={identity} {...props} />;
};

const WorkspaceAcquisition = ({ identity, ...props }: ProjectWorkspaceProps & { identity: string }): JSX.Element => {
  const [result, setResult] = useState<{
    identity: string;
    retry: number;
    project: PlaygroundProject | null;
    session: ProjectSession | null;
    error: string | null;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const example = props.activeExample;
  const acquisitionRef = useRef({ example, projectId: props.projectId, versionId: props.selectedVersionId });
  // Catalog refreshes replace metadata objects without changing the source.
  // Keep the latest committed metadata for a real selection change or Retry.
  useEffect(() => {
    acquisitionRef.current = { example, projectId: props.projectId, versionId: props.selectedVersionId };
  }, [example, props.projectId, props.selectedVersionId]);
  useEffect(() => {
    let cancelled = false;
    let acquired: ProjectSession | null = null;
    const controller = new AbortController();
    const { example: selectedExample, projectId, versionId } = acquisitionRef.current;

    if (!projectId && !selectedExample) {
      return;
    }

    void (
      projectId
        ? acquireStoredProjectSession(projectId, controller.signal)
        : loadExampleProjectSession(selectedExample!, versionId, controller.signal)
    )
      .then(session => {
        if (cancelled) {
          session?.dispose();

          return;
        }

        acquired = session;

        if (!session) {
          setResult({
            identity,
            retry,
            project: null,
            session: null,
            error: 'This local project could not be found in this browser. Import its archive or return to the gallery.',
          });
        } else {
          setResult({ identity, retry, project: session.getSnapshot().project, session, error: null });
        }
      })
      .catch(error => {
        if (!cancelled) {
          setResult({ identity, retry, project: null, session: null, error: error instanceof Error ? error.message : String(error) });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
      acquired?.dispose();
    };
  }, [identity, retry]);

  const initial = result?.identity === identity && result.retry === retry ? result.project : null;
  const session = result?.identity === identity && result.retry === retry ? result.session : null;
  const failure = result?.identity === identity && result.retry === retry ? result.error : null;

  if (!props.projectId && !example) {
    return <Editor {...props} />;
  }

  if (failure) {
    return (
      <section className={css(styles, 'loading')}>
        <h1>Project unavailable</h1>
        <p role="alert">{failure}</p>
        <button type="button" onClick={() => setRetry(value => value + 1)}>
          Retry
        </button>
        {!props.projectId && props.selectedVersionId !== 'current' && props.onRecoverCurrent && (
          <button type="button" onClick={props.onRecoverCurrent}>
            Open current Playground
          </button>
        )}
        <button type="button" onClick={props.onBack}>
          Back to gallery
        </button>
      </section>
    );
  }

  return initial && session ? (
    <LoadedWorkspace key={initial.id} {...props} initial={initial} session={session} onReload={() => setRetry(value => value + 1)} />
  ) : (
    <section className={css(styles, 'loading')} role="status">
      Opening your workspace...
    </section>
  );
};

// The Astro header hydrates independently of the Playground island.
const contextSlot = () => document.getElementById('playground-context');

const observeSlot = (notify: () => void): (() => void) => {
  if (contextSlot()) {
    return () => undefined;
  }

  const observer = new MutationObserver(() => {
    if (contextSlot()) {
      observer.disconnect();
      notify();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  return () => observer.disconnect();
};

const LoadedWorkspace = ({
  initial,
  session,
  onReload,
  sidebarToggleRef,
  ...props
}: ProjectWorkspaceProps & { initial: PlaygroundProject; session: ProjectSession; onReload(): void }): JSX.Element => {
  const slot = useSyncExternalStore(observeSlot, contextSlot, () => null);
  const { project, status, error } = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const workspaceActiveRef = useRef(true);
  const galleryUrl = buildPublicUrl(`playground/`);
  // Without an edit nothing is at stake, so the message can be put away.
  const sessionError = status === 'pristine' && error === dismissedError ? null : error;
  useEffect(() => {
    workspaceActiveRef.current = true;

    return () => {
      workspaceActiveRef.current = false;
    };
  }, [session]);
  const update = useCallback((next: PlaygroundProject) => session.update(next), [session]);
  const selectFile = useCallback(
    (path: string) => {
      const current = session.getSnapshot().project;
      update({
        ...current,
        activeFile: path,
        openFiles: current.openFiles.includes(path) ? current.openFiles : [...current.openFiles, path],
      });
    },
    [session, update],
  );
  const incompatible = !isProjectRuntimeCompatible(project.engine);
  const example = useMemo(
    () =>
      props.activeExample ?? {
        path: project.entryPath,
        slug: project.id,
        title: project.name,
        description: 'Edit your files, then Run to update the preview.',
        section: 'Local projects',
        backend: 'core' as const,
        language: /\.tsx?$/.test(project.entryPath) ? 'typescript' : 'javascript',
      },
    [props.activeExample, project.entryPath, project.id, project.name],
  );

  const saveCopy = async (adoptCurrentBuild = false): Promise<void> => {
    try {
      const copy = duplicateProject(session.getSnapshot().project);

      if (adoptCurrentBuild) {
        copy.engine = projectEngine('current');
        copy.preferences = { ...copy.preferences, autoRun: true };
      }

      const saved = await playgroundProjects.save(copy, 0);
      props.onOpenProject?.(saved.id);
    } catch (failure) {
      setOperationError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const exportArchive = async (recoveryOnly = false): Promise<void> => {
    setExporting(true);
    setOperationError(null);

    try {
      await downloadProject(session.getSnapshot().project, recoveryOnly);
    } catch (failure) {
      setOperationError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setExporting(false);
    }
  };

  const resetFile = async (): Promise<void> => {
    if (incompatible) {
      return;
    }

    const current = session.getSnapshot().project;
    const path = current.activeFile;
    const file = current.files[path];

    if (file?.kind !== 'text' || file.ownership === 'version' || file.ownership === 'generated') {
      return;
    }

    setResetting(true);
    setOperationError(null);

    try {
      const original = initial.files[path];
      let source = original?.kind === 'text' ? original.content : '';
      let fromExample = false;

      if (current.origin?.examplePath) {
        if (!hasExamplesFor('current')) {
          await loadExamples('current');
        }

        const example = getExampleByPath('current', current.origin.examplePath);

        if (!example) {
          throw new Error('The original example is unavailable in this deployment. Your file has not been changed.');
        }

        const pending = [example.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example.path];
        const seen = new Set<string>();

        while (pending.length && workspaceActiveRef.current) {
          const originalPath = pending.shift()!;

          if (seen.has(originalPath)) {
            continue;
          }

          seen.add(originalPath);

          if (seen.size > 100) {
            throw new Error('The original example has too many companion files to reset safely.');
          }

          const originalSource = await loadExampleSource('current', originalPath);

          if (originalPath === path) {
            source = prepareExampleAssets(path, originalSource).source;
            fromExample = true;
            break;
          }

          pending.push(...findExampleCompanions(originalSource, originalPath));
        }
      }

      const latest = session.getSnapshot().project;
      const latestFile = latest.files[path];

      if (
        !workspaceActiveRef.current ||
        !isProjectRuntimeCompatible(latest.engine) ||
        latestFile?.kind !== 'text' ||
        latestFile.ownership === 'version' ||
        latestFile.ownership === 'generated'
      ) {
        return;
      }

      let target = 'an empty file (it was added after this workspace opened)';

      if (fromExample) {
        target = 'the original example source for this deployment';
      } else if (original?.kind === 'text') {
        target = 'its contents when this workspace opened';
      }

      if (window.confirm(`Reset ${path} to ${target}? This replaces your edits in this file.`)) {
        update({ ...latest, files: { ...latest.files, [path]: { ...latestFile, content: source } } });
      }
    } catch (failure) {
      if (workspaceActiveRef.current) {
        setOperationError(`Could not reset this file: ${failure instanceof Error ? failure.message : String(failure)}`);
      }
    } finally {
      if (workspaceActiveRef.current) {
        setResetting(false);
      }
    }
  };

  const activeFile = project.files[project.activeFile];
  const resetDisabled =
    incompatible || resetting || activeFile?.kind !== 'text' || activeFile.ownership === 'version' || activeFile.ownership === 'generated';

  const projectActions = (
    <>
      <button type="button" role="menuitem" tabIndex={-1} disabled={resetDisabled} onClick={() => void resetFile()}>
        {resetting ? 'Loading original...' : 'Reset file'}
      </button>
      {props.onImportProject && (
        <button type="button" role="menuitem" tabIndex={-1} onClick={props.onImportProject}>
          Import project...
        </button>
      )}
      <button type="button" role="menuitem" tabIndex={-1} disabled={exporting} onClick={() => void exportArchive()}>
        {exporting ? 'Exporting...' : 'Export project'}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => void saveCopy()}>
        Duplicate project
      </button>
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        onClick={() => {
          const next = window.prompt('Project name', project.name)?.trim();

          if (next) {
            update({ ...session.getSnapshot().project, name: next.slice(0, 160) });
          }
        }}
      >
        Rename project...
      </button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => void exportArchive(true)}>
        Download recovery archive
      </button>
      {status !== 'pristine' && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          onClick={() => {
            if (window.confirm(`Delete the local project "${project.name}"? Export it first if you want to keep a copy.`)) {
              void session
                .flush()
                .then(async () => {
                  const { revision } = session.getSnapshot().project;

                  // A project whose saving failed from the start has nothing in storage.
                  if (revision > 0) {
                    await playgroundProjects.remove(project.id, revision);
                  }

                  await discardProjectSession(project.id);
                  props.onBack?.();
                })
                .catch(failure => setOperationError(String(failure)));
            }
          }}
        >
          Delete project...
        </button>
      )}
    </>
  );

  const context = (
    <div className={css(styles, 'header')} data-example-header>
      {props.showSidebarToggle && (
        <button
          type="button"
          ref={sidebarToggleRef}
          className={css(styles, 'navigation-toggle')}
          aria-label="Toggle example navigation"
          aria-expanded={props.sidebarOpen}
          onClick={props.onToggleSidebar}
          title="Examples (Ctrl+Shift+E)"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.5" />
            <path d="M9 4v16M5.5 8h1M5.5 12h1" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      )}
      <a
        className={css(styles, 'back')}
        href={galleryUrl}
        onClick={event => {
          if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            void session.flush().then(saved => {
              if (saved) {
                props.onBack?.();
              }
            });
          }
        }}
      >
        Gallery
      </a>
      <span className={css(styles, 'separator')} aria-hidden="true">
        /
      </span>
      <h1 className={css(styles, 'project-title')} title={project.name}>
        {project.name}
      </h1>
      <span
        className={css(styles, 'save')}
        role="status"
        data-status={status}
        title={
          {
            pristine: undefined,
            saving: 'Saving...',
            saved: 'Saved in this browser',
            unsaved: 'Not saved',
            conflict: 'Changed in another tab',
          }[status]
        }
      >
        {status !== 'pristine' && (
          <>
            <span aria-hidden="true">{{ saved: '✓', saving: '○', unsaved: '!', conflict: '!' }[status]}</span>
            <span className={css(styles, 'save-label')}>
              {{ saving: 'Saving...', saved: 'Saved', unsaved: 'Not saved', conflict: 'Conflict' }[status]}
            </span>
          </>
        )}
      </span>
    </div>
  );

  return (
    <section className={css(styles, 'root')} aria-label="Project workspace" data-project-id={project.id}>
      {slot ? createPortal(context, slot) : context}
      {incompatible && (
        <div className={css(styles, 'compatibility')} role="status">
          <p>
            This project belongs to{' '}
            {project.engine.versionId === 'current' ? `build ${project.engine.sourceSha.slice(0, 8)}` : `ExoJS ${project.engine.versionId}`}
            . This deployment uses {siteBuild.channel === 'next' ? 'Next' : siteBuild.packageVersion}. Its source is preserved; execution is
            disabled until you explicitly make a copy for this build.
          </p>
          <button type="button" onClick={() => void saveCopy(true)}>
            Copy for this build
          </button>
          <button type="button" onClick={() => void exportArchive(true)}>
            Download source
          </button>
          {project.engine.versionId !== 'current' && <a href={releaseArtifactHref(project.engine.versionId)}>Matching release</a>}
        </div>
      )}
      {(sessionError ?? operationError) && (
        <div className={css(styles, 'recovery')} role="alert">
          <p>{operationError ?? sessionError}</p>
          {status === 'conflict' && (
            <>
              <button type="button" onClick={() => void saveCopy()}>
                Save my edits as a copy
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Replace this working copy with the version saved by the other tab?')) {
                    void discardProjectSession(project.id).then(onReload);
                  }
                }}
              >
                Reload saved version
              </button>
            </>
          )}
          {status === 'pristine' && sessionError && (
            <button type="button" onClick={() => void discardProjectSession(project.id).then(onReload)}>
              Try again
            </button>
          )}
          {status !== 'conflict' && status !== 'pristine' && (
            <button type="button" onClick={() => void session.flush()}>
              Retry save
            </button>
          )}
          {status !== 'pristine' && (
            <button type="button" onClick={() => void exportArchive(true)}>
              Download recovery archive
            </button>
          )}
          {(operationError !== null || status === 'pristine') && (
            <button
              type="button"
              onClick={() => {
                setOperationError(null);
                setDismissedError(error);
              }}
            >
              Dismiss
            </button>
          )}
        </div>
      )}
      <Editor
        {...props}
        onRecoverCurrent={props.onRecoverCurrent ?? (() => void saveCopy(true))}
        activeExample={example}
        selectedVersionId="current"
        project={project}
        onProjectChange={update}
        activeProjectFile={project.activeFile}
        onActiveProjectFileChange={selectFile}
        runOnMount={!incompatible && (props.runOnMount ?? Boolean(props.activeExample))}
        executionAllowed={!incompatible}
        projectActions={projectActions}
      />
    </section>
  );
};
