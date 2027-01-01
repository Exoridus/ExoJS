import {
  type CSSProperties,
  type FunctionComponent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { ExampleRendererStatus } from '../../../examples/shared/runtime';
import { loadExampleSource } from '../lib/example-store';
import { GUIDE_CHAPTERS } from '../lib/guide-structure';
import type { PlaygroundExecutionProject } from '../lib/playground-compiler';
import { PreviewConsole } from '../lib/preview-console';
import type { PlaygroundProject } from '../lib/project-types';
import { getExampleAvailability } from '../lib/runtime-support';
import type { Example, PreviewErrorEntry } from '../lib/types';
import { buildPublicUrl } from '../lib/url-builder';
import type { DiagnosticJumpEvent } from './DiagnosticsStrip';
import styles from './Editor.module.scss';
import type { EditorCodeHandle, EditorCodeProps, EditorDiagnostic, EditorRunStatus, ResetCodeEvent, UpdateCodeEvent } from './EditorCode';
import { type CanvasSizeEvent, EditorPreview, type EditorPreviewHandle } from './EditorPreview';
import { css } from './react-utils';
import { usePlaygroundPresentation } from './usePlaygroundPresentation';
import { WorkspaceTools } from './WorkspaceTools';

const ServerEditorCodeFallback: FunctionComponent<EditorCodeProps> = () => null;
const EditorCode = lazy<FunctionComponent<EditorCodeProps>>(async () => {
  if (typeof window === 'undefined') {
    return { default: ServerEditorCodeFallback };
  }

  const mod = await import('./EditorCode');

  return { default: mod.EditorCode };
});

export type EditorLayout = 'split' | 'stacked';
export type EditorOrder = 'preview-first' | 'editor-first';

export interface EditorProps {
  activeExample: Example | null;
  compact?: boolean;
  catalogLoadError: string | null;
  selectionError?: string | null;
  externalNotice?: string | null;
  onRetryCatalog?(): void;
  onRecoverCurrent?(): void;
  onSelectStartingExample?(): void;
  selectedVersionId: string;
  project?: PlaygroundProject | null;
  onProjectChange?(project: PlaygroundProject): void;
  activeProjectFile?: string;
  onActiveProjectFileChange?(path: string): void;
  runOnMount?: boolean;
  executionAllowed?: boolean;
  projectActions?: ReactNode;
}

const PreviewIcon = ({ kind }: { kind: 'stop' | 'play' | 'fullscreen' | 'expand' | 'more' | 'close' | 'move' | 'stow' }): JSX.Element => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    <path
      d={
        {
          stop: 'M5 5h14v14H5Z',
          play: 'm8 5 11 7-11 7V5Z',
          expand: 'M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7',
          fullscreen: 'M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5',
          more: 'M5 11v2M12 11v2M19 11v2',
          close: 'm6 6 12 12M6 18 18 6',
          move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
          stow: 'm9 5 7 7-7 7M20 4v16',
        }[kind]
      }
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const Editor = ({
  activeExample,
  compact = false,
  catalogLoadError,
  selectionError,
  externalNotice,
  onRetryCatalog,
  onRecoverCurrent,
  onSelectStartingExample,
  selectedVersionId,
  project,
  onProjectChange,
  activeProjectFile,
  onActiveProjectFileChange,
  runOnMount,
  executionAllowed = true,
  projectActions,
}: EditorProps): JSX.Element => {
  const [rendererStatus, setRendererStatus] = useState<ExampleRendererStatus | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [sourceCode, setSourceCode] = useState<string | null>(null);
  const [originalSourceCode, setOriginalSourceCode] = useState<string | null>(null);
  const [executionCode, setExecutionCode] = useState<string | null>(null);
  const [executionModules, setExecutionModules] = useState<Record<string, string>>({});
  const [executionProject, setExecutionProject] = useState<PlaygroundExecutionProject | null>(null);
  const [originalExecutionCode, setOriginalExecutionCode] = useState<string | null>(null);
  const [sourceRetry, setSourceRetry] = useState(0);
  const [sourceLoadError, setSourceLoadError] = useState<PreviewErrorEntry | null>(null);
  const [output] = useState(() => new PreviewConsole());
  const [runId, setRunId] = useState(0);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [dirty, setDirty] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [runStatus, setRunStatus] = useState<EditorRunStatus>('idle');
  const [diagnostics, setDiagnostics] = useState<ReadonlyArray<EditorDiagnostic>>([]);
  const [layout, setLayout] = useState<EditorLayout>(project?.preferences.layout ?? 'split');
  const [splitPercent, setSplitPercent] = useState(project?.preferences.splitPercent ?? 52);
  const [assetSources, setAssetSources] = useState<readonly string[] | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const codeEditorRef = useRef<EditorCodeHandle | null>(null);
  const previewRef = useRef<EditorPreviewHandle | null>(null);
  const restorePreviewRef = useRef<HTMLButtonElement | null>(null);
  const projectRef = useRef(project);
  const { toolsSlotRef, toolsSurfaceRef, ...presentation } = usePlaygroundPresentation(compact);
  const examplePath = project ? undefined : activeExample?.path;
  const exampleLanguage = project ? undefined : activeExample?.language;
  useEffect(() => {
    projectRef.current = project;
  });

  useEffect(() => {
    // Reset the editor for the newly-selected example before loading its source
    // asynchronously below. This is a prop-change reset (not a render-derived
    // value); the React-idiomatic alternative - a `key` remount - would re-init
    // Monaco on every example switch, so we suppress the heuristic here instead.
    /* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */
    setRendererStatus(null);
    setStopped(false);
    setRunStatus('idle');
    setSourceCode(null);
    setOriginalSourceCode(null);
    setExecutionCode(null);
    setExecutionModules({});
    setExecutionProject(null);
    setOriginalExecutionCode(null);
    setSourceLoadError(null);
    setDiagnostics([]);
    output.begin();
    /* eslint-enable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */

    const currentProject = projectRef.current;

    if (currentProject) {
      const entry = currentProject.files[currentProject.entryPath];

      if (entry?.kind === 'text') {
        setSourceCode(entry.content);
        setOriginalSourceCode(entry.content);
      }

      return;
    }

    if (!examplePath || !selectedVersionId) {
      return;
    }

    let cancelled = false;

    const load = async (): Promise<void> => {
      try {
        if (exampleLanguage === 'typescript') {
          const tsPath = examplePath.replace(/\.js$/, '.ts');
          const [tsSource, jsSource] = await Promise.all([
            loadExampleSource(selectedVersionId, tsPath),
            loadExampleSource(selectedVersionId, examplePath),
          ]);

          if (cancelled) {
            return;
          }

          setSourceCode(tsSource);
          setOriginalSourceCode(tsSource);
          setExecutionCode(jsSource);
          setOriginalExecutionCode(jsSource);

          return;
        }

        const nextSource = await loadExampleSource(selectedVersionId, examplePath);

        if (cancelled) {
          return;
        }

        setSourceCode(nextSource);
        setOriginalSourceCode(nextSource);
        setExecutionCode(null);
        setOriginalExecutionCode(null);
      } catch (error) {
        if (cancelled) {
          return;
        }

        setSourceLoadError({
          summary: 'Failed to load example source',
          details: error instanceof Error ? error.message : String(error),
        });
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [exampleLanguage, examplePath, selectedVersionId, sourceRetry, project?.id, output]);

  useEffect(() => () => output.dispose(), [output]);

  useEffect(
    () =>
      output.subscribe(() => {
        if (output.getSnapshot().exceptions > 0) {
          setRunStatus('error');
        }
      }),
    [output],
  );

  // Runs once the first client render has matched the server's output, which is
  // the point from which the editor can differ from it safely.
  useEffect(() => {
    // eslint-disable-next-line @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- releasing the post-hydration render is exactly this effect's job
    setHydrated(true);
  }, []);

  const resizeSplit = (percent: number): void => {
    const next = Math.min(70, Math.max(35, percent));
    setSplitPercent(next);
    const current = projectRef.current;

    if (current) {
      onProjectChange?.({ ...current, preferences: { ...current.preferences, splitPercent: next } });
    }
  };

  const toggleLayout = (): void => {
    const next = layout === 'split' ? 'stacked' : 'split';
    setLayout(next);
    const current = projectRef.current;

    if (current) {
      onProjectChange?.({ ...current, preferences: { ...current.preferences, layout: next, order: 'editor-first' } });
    }
  };

  const onUpdateCode = (event: UpdateCodeEvent): void => {
    setRendererStatus(null);
    setRunId(id => id + 1);
    setStopped(false);
    setSourceCode(event.code);
    setExecutionCode(event.executionCode ?? null);
    setExecutionModules(event.executionModules ?? {});
    setExecutionProject(event.executionProject ?? null);
  };

  const onResetCode = (_event: ResetCodeEvent): void => {
    if (originalSourceCode === null) {
      return;
    }

    setStopped(false);
    setSourceCode(originalSourceCode);
    setExecutionCode(originalExecutionCode);
    setExecutionModules({});
    setExecutionProject(null);
    setRunId(id => id + 1);
  };

  const onCanvasSize = useCallback((event: CanvasSizeEvent): void => {
    setCanvasSize(previous =>
      previous.width === event.width && previous.height === event.height ? previous : { width: event.width, height: event.height },
    );
  }, []);
  const onRendererStatus = useCallback((status: ExampleRendererStatus | null): void => {
    setRendererStatus(status);
  }, []);
  const onExecutionStatus = useCallback(
    (status: 'updated' | 'error'): void => {
      if (status === 'error' || output.getSnapshot().exceptions > 0) {
        setRunStatus('error');

        return;
      }

      setRunStatus(current => (current === 'running' ? 'updated' : current));
    },
    [output],
  );

  const onDiagnosticJump = (event: DiagnosticJumpEvent): void => {
    codeEditorRef.current?.jumpToLine(event.lineNumber, event.column, event.path);
  };

  const combinedErrors = [
    ...(catalogLoadError ? [{ summary: 'Failed to load examples catalog', details: catalogLoadError }] : []),
    ...(sourceLoadError ? [sourceLoadError] : []),
    ...(selectionError ? [{ summary: 'Example unavailable', details: selectionError }] : []),
    ...(externalNotice ? [{ summary: externalNotice }] : []),
  ];

  if (!activeExample && combinedErrors.length > 0) {
    return (
      <section className={css(styles, 'root')}>
        {renderErrors(combinedErrors)}
        {catalogLoadError && (
          <button type="button" onClick={onRetryCatalog}>
            Retry examples catalog
          </button>
        )}
        {selectionError && selectedVersionId && (
          <button type="button" onClick={onSelectStartingExample}>
            Open starting example
          </button>
        )}
        <button type="button" onClick={onRecoverCurrent}>
          Open current Playground
        </button>
      </section>
    );
  }

  const availability = getExampleAvailability(activeExample);
  const displayPath = project?.entryPath ?? getDisplayPath(activeExample);
  const editorLanguage = (project ? /\.tsx?$/.test(project.entryPath) : activeExample?.language === 'typescript')
    ? 'typescript'
    : 'javascript';
  const { status: feedbackStatus, message: runMessage } = getRunFeedback(runStatus, dirty, rendererStatus, sourceLoadError);
  const autoRun = Boolean(project?.preferences.autoRun);

  const run = (): void => {
    if (executionAllowed) {
      codeEditorRef.current?.triggerRefresh();
    }
  };

  const { floating, expanded, frameStyle, toolsStyle } = presentation;
  const starting = !stopped && runOnMount && executionAllowed && executionCode === null && runStatus === 'idle';
  const statusText: Record<string, string> = { compiling: 'Starting...', error: 'Check Console', loading: 'Loading...' };
  const status = starting ? 'loading' : feedbackStatus;
  const displayStatus = stopped && status === 'idle' ? 'stopped' : status;
  let previewMessage = 'Preview stopped';
  let previewHint = stopped && autoRun ? 'Choose Run to resume automatic updates.' : 'Choose Run to start the preview.';

  if (starting || runStatus === 'compiling') {
    previewMessage = starting ? 'Loading example...' : 'Starting preview...';
    previewHint = '';
  } else if (runStatus === 'error') {
    previewMessage = 'Check Console';
  }

  if (!executionAllowed) {
    previewMessage = 'Source preserved';
    previewHint = 'Create a copy for this build to run this project.';
  }

  return (
    <section
      ref={rootRef}
      className={css(styles, 'root')}
      data-layout={layout}
      data-order="editor-first"
      data-project-workspace={project ? 'true' : undefined}
      data-tools-open={presentation.toolsOpen}
      style={{ '--split-percent': `${splitPercent}%` } as CSSProperties}
    >
      {!project && activeExample && (
        <header className={css(styles, 'example-header')} data-example-header>
          <h1>{activeExample.title}</h1>
          <p>{activeExample.description}</p>
          {renderLearningLinks(activeExample, 1)}
        </header>
      )}
      <div
        className={css(styles, 'preview-slot')}
        data-preview-mode={compact ? presentation.effectiveMode : 'inline'}
        data-expanded={expanded}
        style={{ '--visible-top': `${presentation.viewport.top}px` } as CSSProperties}
      >
        <section
          id="playground-demo"
          className={css(styles, 'preview-frame')}
          aria-label="Example preview"
          data-floating={floating}
          data-expanded={expanded}
          data-controls-visible={presentation.controlsVisible}
          data-stowed={presentation.stowed && floating}
          inert={presentation.stowed && floating}
          aria-hidden={presentation.stowed && floating ? true : undefined}
          style={frameStyle}
          onPointerEnter={presentation.revealControls}
        >
          <div className={css(styles, 'preview-header')}>
            <span className={css(styles, 'preview-title')}>Preview</span>
            <span
              className={css(styles, 'run-feedback')}
              role="status"
              data-run-status={displayStatus}
              title={displayStatus === 'stopped' ? 'Preview stopped' : runMessage}
            >
              {fullscreenError ? 'Fullscreen unavailable' : (statusText[displayStatus] ?? '')}
            </span>
            {floating && (
              <button
                type="button"
                aria-label="Move floating preview"
                title="Drag to move; arrow keys to position"
                className={css(styles, 'drag-handle')}
                onPointerDown={presentation.dragStart}
                onPointerMove={presentation.dragMove}
                onPointerUp={presentation.dragEnd}
                onPointerCancel={presentation.dragEnd}
                onKeyDown={event => {
                  const movement: Record<string, [number, number]> = {
                    ArrowLeft: [-16, 0],
                    ArrowRight: [16, 0],
                    ArrowUp: [0, -16],
                    ArrowDown: [0, 16],
                  };
                  const delta = movement[event.key];

                  if (delta) {
                    event.preventDefault();
                    presentation.setPosition({ x: presentation.rect.x + delta[0], y: presentation.rect.y + delta[1] });
                  }
                }}
              >
                <PreviewIcon kind="move" />
              </button>
            )}
            <button
              type="button"
              data-action="refresh"
              aria-label={floating ? 'Restart preview' : 'Run'}
              title="Run (Ctrl+Enter)"
              disabled={!executionAllowed || runStatus === 'compiling'}
              onClick={run}
            >
              <PreviewIcon kind="play" />
              <span className={css(styles, 'run-label')}>Run</span>
            </button>
            {project && executionCode !== null && !floating && (
              <button
                type="button"
                aria-label="Stop preview"
                title="Stop preview"
                disabled={runStatus === 'compiling'}
                onClick={() => {
                  codeEditorRef.current?.stopPreview?.();
                  setStopped(true);
                  setExecutionCode(null);
                  setRendererStatus(null);
                  setCanvasSize({ width: 0, height: 0 });
                  setRunStatus('idle');
                }}
              >
                <PreviewIcon kind="stop" />
              </button>
            )}
            <button
              type="button"
              aria-label={expanded ? 'Restore preview size' : 'Expand preview'}
              title={expanded ? 'Restore size' : 'Expand preview'}
              onClick={() => presentation.setExpanded(value => !value)}
            >
              <PreviewIcon kind={expanded ? 'close' : 'expand'} />
            </button>
            {canvasSize.width > 0 && document.fullscreenEnabled && (
              <button
                type="button"
                aria-label="Fullscreen canvas"
                title="Fullscreen canvas (Esc to exit)"
                onClick={() => {
                  setFullscreenError(false);
                  void previewRef.current?.fullscreenCanvas().catch(() => setFullscreenError(true));
                }}
              >
                <PreviewIcon kind="fullscreen" />
              </button>
            )}
            {floating && (
              <button
                type="button"
                aria-label="Stow floating preview"
                title="Stow at screen edge"
                onClick={() => {
                  presentation.setStowed(true);
                  requestAnimationFrame(() => restorePreviewRef.current?.focus({ preventScroll: true }));
                }}
              >
                <PreviewIcon kind="stow" />
              </button>
            )}
            {(floating || (compact && presentation.effectiveMode === 'sticky')) && !expanded && (
              <button
                type="button"
                aria-label={floating ? 'Return preview inline' : 'Disable sticky preview'}
                title="Return inline"
                onClick={() => {
                  presentation.setMode('inline');
                  presentation.setStowed(false);
                }}
              >
                <PreviewIcon kind="close" />
              </button>
            )}
            {!floating && (
              <details
                className={css(styles, 'preview-options')}
                onBlur={event => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    event.currentTarget.open = false;
                  }
                }}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector('summary')?.focus();
                  }
                }}
              >
                <summary aria-label="Preview options" title="Preview options">
                  <PreviewIcon kind="more" />
                </summary>
                <div>
                  {project && (
                    <label>
                      <input
                        type="checkbox"
                        checked={autoRun}
                        disabled={!executionAllowed}
                        onChange={event => {
                          const current = projectRef.current;

                          if (current) {
                            onProjectChange?.({
                              ...current,
                              preferences: { ...current.preferences, autoRun: event.currentTarget.checked },
                            });
                          }
                        }}
                      />
                      Auto-run
                    </label>
                  )}
                  {compact ? (
                    <>
                      <button
                        type="button"
                        aria-pressed={presentation.mode === 'sticky'}
                        onClick={() => {
                          presentation.setMode('sticky');
                          presentation.setStowed(false);
                        }}
                      >
                        Sticky preview
                      </button>
                      <button
                        type="button"
                        aria-pressed={presentation.mode === 'floating'}
                        onClick={() => {
                          presentation.setMode('floating');
                          presentation.setStowed(false);
                        }}
                      >
                        Floating preview
                      </button>
                      <button
                        type="button"
                        aria-pressed={presentation.mode === 'inline'}
                        onClick={() => {
                          presentation.setMode('inline');
                          presentation.setStowed(false);
                        }}
                      >
                        Inline preview
                      </button>
                    </>
                  ) : (
                    <button type="button" data-layout-action onClick={toggleLayout}>
                      {layout === 'split' ? 'Stacked layout' : 'Side-by-side layout'}
                    </button>
                  )}
                  <button type="button" onClick={() => previewRef.current?.openPreviewInTab()}>
                    Open preview in new tab
                  </button>
                  {activeExample && renderLearningLinks(activeExample, 1)}
                  {canvasSize.width > 0 && (
                    <small>
                      {canvasSize.width} × {canvasSize.height}
                      {rendererStatus?.actual ? ` · ${rendererStatus.actual}` : ''}
                    </small>
                  )}
                </div>
              </details>
            )}
          </div>
          <div className={css(styles, 'preview-surface')} data-preview-surface>
            {sourceLoadError && (
              <div className={css(styles, 'preview-empty')}>
                <p>{sourceLoadError.summary}</p>
                <button type="button" onClick={() => setSourceRetry(value => value + 1)}>
                  Retry source
                </button>
              </div>
            )}
            {!sourceLoadError && project && executionCode === null && (
              <div className={css(styles, 'preview-empty')} data-preview-empty role="status">
                <strong>{previewMessage}</strong>
                {previewHint && <p>{previewHint}</p>}
              </div>
            )}
            {!sourceLoadError && (!project || executionCode !== null) && (
              <EditorPreview
                ref={previewRef}
                sourceCode={project ? executionCode : (executionCode ?? sourceCode)}
                executionModules={executionModules}
                executionProject={executionProject}
                runId={runId}
                exampleMeta={
                  project && activeExample && executionProject ? { ...activeExample, path: executionProject.entryPath } : activeExample
                }
                selectedVersionId={selectedVersionId}
                output={output}
                onCanvasSize={onCanvasSize}
                onRendererStatus={onRendererStatus}
                onExecutionStatus={onExecutionStatus}
                onAssets={setAssetSources}
                onInteraction={presentation.revealControls}
                onEscape={expanded ? () => presentation.setExpanded(false) : undefined}
              />
            )}
            {!availability.available && (
              <div className={css(styles, 'unavailable-overlay')}>
                <p>{availability.reason ?? 'This example is not available in the current browser.'}</p>
              </div>
            )}
          </div>
        </section>
      </div>
      {floating && presentation.stowed && (
        <button
          type="button"
          className={css(styles, 'restore-preview')}
          aria-label="Restore floating preview"
          ref={restorePreviewRef}
          data-edge={presentation.stowLeft ? 'left' : 'right'}
          style={{
            position: 'fixed',
            top: presentation.rect.y + 12,
            ...(presentation.stowLeft
              ? { left: presentation.viewport.left }
              : {
                  right: Math.max(
                    0,
                    (typeof window === 'undefined' ? presentation.viewport.width : window.innerWidth) -
                      presentation.viewport.left -
                      presentation.viewport.width,
                  ),
                }),
          }}
          onClick={() => {
            presentation.setStowed(false);
            presentation.revealControls();
            requestAnimationFrame(() => previewRef.current?.focusPreviewSurface());
          }}
        >
          <PreviewIcon kind="expand" />
        </button>
      )}
      <div
        className={css(styles, 'split-divider')}
        role="separator"
        aria-label="Resize preview and editor"
        aria-orientation="vertical"
        aria-valuemin={35}
        aria-valuemax={70}
        aria-valuenow={Math.round(splitPercent)}
        tabIndex={0}
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            const bounds = rootRef.current!.getBoundingClientRect();
            resizeSplit(((event.clientX - bounds.left) / bounds.width) * 100);
          }
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        }}
        onKeyDown={event => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const next = { Home: 35, End: 70, ArrowLeft: splitPercent - 2, ArrowRight: splitPercent + 2 }[event.key];
            resizeSplit(next ?? splitPercent);
          }
        }}
      />
      <div ref={toolsSlotRef} className={css(styles, 'output-slot')} data-tools-docked={compact && presentation.toolsDocked}>
        <div ref={toolsSurfaceRef} className={css(styles, 'tools-surface')} style={toolsStyle}>
          <WorkspaceTools
            compact={compact}
            open={presentation.toolsOpen}
            onOpenChange={presentation.setToolsOpen}
            versionId={selectedVersionId}
            diagnostics={diagnostics}
            onDiagnosticJump={onDiagnosticJump}
            output={output}
            systemErrors={combinedErrors}
            assetSources={assetSources}
            project={project}
          />
        </div>
      </div>
      <section id="playground-code" className={css(styles, 'editor-frame')} aria-label="Source editor">
        <Suspense fallback={null}>
          {hydrated && (
            <EditorCode
              key={`${selectedVersionId}/${project?.id ?? displayPath ?? 'loading'}`}
              ref={codeEditorRef}
              compact={compact}
              menuItems={projectActions}
              sourceCode={sourceCode}
              originalSourceCode={originalSourceCode}
              sourcePath={displayPath}
              language={editorLanguage}
              compiledCode={executionCode}
              canReset={originalSourceCode !== null && (dirty || sourceCode !== originalSourceCode)}
              exampleTitle={activeExample?.title ?? 'Loading...'}
              selectedVersionId={selectedVersionId}
              project={project}
              onProjectChange={onProjectChange}
              activeProjectFile={activeProjectFile}
              onActiveProjectFileChange={onActiveProjectFileChange}
              runOnMount={runOnMount && executionAllowed}
              readOnly={!executionAllowed}
              onUpdateCode={onUpdateCode}
              onResetCode={onResetCode}
              onCursorChange={() => undefined}
              onDiagnostic={setDiagnostics}
              onDirty={setDirty}
              onRunStatus={setRunStatus}
            />
          )}
        </Suspense>
      </section>
    </section>
  );
};

const getRunFeedback = (
  runStatus: EditorRunStatus,
  dirty: boolean,
  rendererStatus: ExampleRendererStatus | null,
  sourceLoadError: PreviewErrorEntry | null,
): { status: EditorRunStatus; message: string } => {
  // Source and renderer recovery never overwrite the stored compile/module outcome.
  const status = sourceLoadError || (rendererStatus?.phase === 'failed' && runStatus !== 'compiling') ? 'error' : runStatus;

  return {
    status,
    message: sourceLoadError ? 'Example source could not be loaded.' : getRunMessage(status, dirty, Boolean(rendererStatus?.actual)),
  };
};

const getRunMessage = (status: EditorRunStatus, dirty: boolean, ready: boolean): string => {
  if (status === 'idle') {
    if (dirty) {
      return 'Changed — Run to update the demo';
    }

    return ready ? 'Ready to play' : 'Loading demo…';
  }

  return {
    compiling: 'Compiling changes…',
    running: 'Running code…',
    updated: 'Demo updated',
    error: 'Run failed. Check Console.',
  }[status];
};

const renderLearningLinks = (example: Example, apiLimit = 3): JSX.Element | null => {
  const path = example.path.replace(/\.js$/, '');
  const chapter = GUIDE_CHAPTERS.find(chapter => chapter.examples.includes(path));

  const apiLinks = example.apiLinks ?? chapter?.apiLinks ?? [];

  if (!chapter && apiLinks.length === 0) {
    return null;
  }

  return (
    <nav className={css(styles, 'learning-links')} aria-label="Learn about this example">
      {chapter && <a href={buildPublicUrl(`guide/${chapter.path}/`)}>Learn in the Guide</a>}
      {apiLinks.slice(0, apiLimit).map(symbol => (
        <a key={symbol} href={buildPublicUrl(`api/${symbol}/`)}>
          API:{' '}
          {symbol
            .split('-')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1))
            .join('')}
        </a>
      ))}
    </nav>
  );
};

const getDisplayPath = (example: Example | null): string | null => {
  if (!example) {
    return null;
  }

  if (example.language === 'typescript') {
    return example.path.replace(/\.js$/, '.ts');
  }

  return example.path;
};

const renderErrors = (errors: PreviewErrorEntry[]): JSX.Element | null => {
  if (errors.length === 0) {
    return null;
  }

  return (
    <details open className={css(styles, 'error-panel')}>
      <summary className={css(styles, 'error-summary')}>
        <span className={css(styles, 'error-summary-label')}>Errors</span>
        <span className={css(styles, 'error-summary-count')}>{errors.length}</span>
      </summary>
      <div className={css(styles, 'error-body')}>
        {errors.map(error => (
          <article className={css(styles, 'error-item')} key={`${error.summary}::${error.details ?? ''}`}>
            <h3 className={css(styles, 'error-item-title')}>{error.summary}</h3>
            {error.details && error.details !== error.summary && <pre className={css(styles, 'error-details')}>{error.details}</pre>}
          </article>
        ))}
      </div>
    </details>
  );
};
