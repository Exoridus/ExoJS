import { type CSSProperties, type FunctionComponent, lazy, type Ref, Suspense, useCallback, useEffect, useRef, useState } from 'react';

import type { ExampleRendererStatus } from '../../../examples/shared/runtime';
import { loadExampleSource } from '../lib/example-store';
import { GUIDE_CHAPTERS } from '../lib/guide-structure';
import type { PlaygroundExecutionProject } from '../lib/playground-compiler';
import { PreviewConsole } from '../lib/preview-console';
import type { PlaygroundProject } from '../lib/project-types';
import { getExampleAvailability } from '../lib/runtime-support';
import type { Example, PreviewErrorEntry } from '../lib/types';
import { buildPublicUrl } from '../lib/url-builder';
import { buildExampleHref } from '../lib/url-state';
import { type DiagnosticJumpEvent } from './DiagnosticsStrip';
import styles from './Editor.module.scss';
import type { EditorCodeHandle, EditorCodeProps, EditorDiagnostic, EditorRunStatus, ResetCodeEvent, UpdateCodeEvent } from './EditorCode';
import { type CanvasSizeEvent, EditorPreview, type EditorPreviewHandle } from './EditorPreview';
import { SidebarToggle } from './PlaygroundButtons';
import { PreviewToolbar } from './PreviewToolbar';
import { css, cx } from './react-utils';
import { WorkspaceTools } from './WorkspaceTools';

/**
 * Rendered in place of the editor while there is no DOM to attach Monaco to,
 * which keeps the server from pulling the editor bundle into a Node context.
 */
const ServerEditorCodeFallback: FunctionComponent<EditorCodeProps> = () => null;

const EditorCode = lazy<FunctionComponent<EditorCodeProps>>(async () => {
  if (typeof window === 'undefined') {
    return { default: ServerEditorCodeFallback };
  }

  const mod = await import('./EditorCode');

  return { default: mod.EditorCode };
});

export type EditorLayout = 'split' | 'stacked';
/** Which card sits next to the example list in the split layout. */
export type EditorOrder = 'preview-first' | 'editor-first';

const LAYOUT_STORAGE_KEY = 'exo-playground-layout';
const ORDER_STORAGE_KEY = 'exo-playground-order';
const SPLIT_STORAGE_KEY = 'exo-playground-split';

export interface EditorProps {
  activeExample: Example | null;
  nextExample?: Example | null;
  compact?: boolean;
  catalogLoadError: string | null;
  selectionError?: string | null;
  onRetryCatalog?(): void;
  onRecoverCurrent?(): void;
  onSelectStartingExample?(): void;
  selectedVersionId: string;
  showSidebarToggle: boolean;
  sidebarOpen: boolean;
  sidebarToggleRef: Ref<HTMLButtonElement>;
  onToggleSidebar(): void;
  onSelectExample?(path: string): void;
  project?: PlaygroundProject | null;
  onProjectChange?(project: PlaygroundProject): void;
  activeProjectFile?: string;
  onActiveProjectFileChange?(path: string): void;
  runOnMount?: boolean;
}

export const Editor = ({
  activeExample,
  nextExample,
  compact = false,
  catalogLoadError,
  selectionError,
  onRetryCatalog,
  onRecoverCurrent,
  onSelectStartingExample,
  selectedVersionId,
  showSidebarToggle,
  sidebarOpen,
  sidebarToggleRef,
  onToggleSidebar,
  onSelectExample,
  project,
  onProjectChange,
  activeProjectFile,
  onActiveProjectFileChange,
  runOnMount,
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
  // Counts explicit runs, so running unchanged code still restarts the preview.
  const [runId, setRunId] = useState(0);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [canvasHeight, setCanvasHeight] = useState(0);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [runStatus, setRunStatus] = useState<EditorRunStatus>('idle');
  const [diagnostics, setDiagnostics] = useState<ReadonlyArray<EditorDiagnostic>>([]);
  const [layout, setLayout] = useState<EditorLayout>('stacked');
  const [order, setOrder] = useState<EditorOrder>('preview-first');
  const [splitPercent, setSplitPercent] = useState(55);
  const [activeView, setActiveView] = useState<'demo' | 'code'>('demo');
  const [codeContextOpen, setCodeContextOpen] = useState(false);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const codeEditorRef = useRef<EditorCodeHandle | null>(null);
  const codeFrameRef = useRef<HTMLElement | null>(null);
  const [assetSources, setAssetSources] = useState<readonly string[] | null>(null);
  const previewRef = useRef<EditorPreviewHandle | null>(null);
  const previewFrameRef = useRef<HTMLElement | null>(null);
  const examplePath = activeExample?.path;
  const exampleLanguage = activeExample?.language;
  const projectRef = useRef(project);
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
  }, [exampleLanguage, examplePath, selectedVersionId, sourceRetry, project?.id, project?.entryPath, output]);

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

  useEffect(() => {
    if (projectRef.current) {
      setLayout(projectRef.current.preferences.layout ?? 'split');
      setOrder(projectRef.current.preferences.order ?? 'preview-first');
      setSplitPercent(projectRef.current.preferences.splitPercent ?? 50);

      return;
    }

    try {
      const stored = window.localStorage.getItem(LAYOUT_STORAGE_KEY);

      // Applying a stored preference is the canonical "sync with external
      // store on mount" effect.
      if (stored === 'split' || stored === 'stacked') {
        // eslint-disable-next-line @eslint-react/set-state-in-effect
        setLayout(stored);
      }

      const storedOrder = window.localStorage.getItem(ORDER_STORAGE_KEY);

      if (storedOrder === 'preview-first' || storedOrder === 'editor-first') {
        // eslint-disable-next-line @eslint-react/set-state-in-effect
        setOrder(storedOrder);
      }

      const storedSplit = window.localStorage.getItem(SPLIT_STORAGE_KEY);
      const parsedSplit = storedSplit === null ? 55 : Number(storedSplit);

      if (Number.isFinite(parsedSplit)) {
        // eslint-disable-next-line @eslint-react/set-state-in-effect
        setSplitPercent(Math.min(70, Math.max(35, parsedSplit)));
      }
    } catch {
      // Storage can be unavailable in embedded or restricted browsing contexts.
    }
  }, []);

  const resizeSplit = (percent: number): void => {
    const next = Math.min(70, Math.max(35, percent));
    setSplitPercent(next);
    const current = projectRef.current;

    if (current) {
      onProjectChange?.({ ...current, preferences: { ...current.preferences, splitPercent: next } });
    }

    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(next));
    } catch {
      // The current session remains usable without persisted preferences.
    }
  };

  const swapOrder = (): void => {
    const next: EditorOrder = order === 'preview-first' ? 'editor-first' : 'preview-first';
    setOrder(next);
    const current = projectRef.current;

    if (current) {
      onProjectChange?.({ ...current, preferences: { ...current.preferences, order: next } });
    }

    try {
      window.localStorage.setItem(ORDER_STORAGE_KEY, next);
    } catch {
      // localStorage disabled - the swap still works for the session.
    }
  };

  const toggleLayout = (): void => {
    const next: EditorLayout = layout === 'split' ? 'stacked' : 'split';
    setLayout(next);
    const current = projectRef.current;

    if (current) {
      onProjectChange?.({ ...current, preferences: { ...current.preferences, layout: next } });
    }

    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // localStorage disabled - the toggle still works for the session.
    }
  };

  // The in-flow expand only exists in the stacked layout; split already
  // dedicates a full column to the preview.
  const expandedActive = previewExpanded && layout === 'stacked';

  const syncExpandedWidth = useCallback((): void => {
    const frame = previewFrameRef.current;

    if (!frame) {
      return;
    }

    frame.style.removeProperty('margin-right');

    if (!expandedActive) {
      return;
    }

    const rect = frame.getBoundingClientRect();
    const gap = 16;
    const extend = Math.max(0, window.innerWidth - rect.right - gap);
    frame.style.marginRight = `${-extend}px`;
  }, [expandedActive]);

  useEffect(() => {
    syncExpandedWidth();
    window.addEventListener('resize', syncExpandedWidth);

    return () => window.removeEventListener('resize', syncExpandedWidth);
  }, [syncExpandedWidth]);

  const onUpdateCode = (event: UpdateCodeEvent): void => {
    setRendererStatus(null);
    setRunId(id => id + 1);
    setSourceCode(event.code);
    setExecutionCode(event.executionCode ?? null);
    setExecutionModules(event.executionModules ?? {});
    setExecutionProject(event.executionProject ?? null);
  };

  const onResetCode = (_event: ResetCodeEvent): void => {
    if (originalSourceCode === null) {
      return;
    }

    setSourceCode(originalSourceCode);
    setExecutionCode(originalExecutionCode);
    setExecutionModules({});
    setExecutionProject(null);
    setRunId(id => id + 1);
  };

  const onCanvasSize = useCallback((event: CanvasSizeEvent): void => {
    setCanvasWidth(event.width);
    setCanvasHeight(event.height);
    setPreviewZoom(event.zoom);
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

  const showCode = (): void => {
    setActiveView('code');

    if (window.matchMedia('(min-width: 1120px)').matches && layout === 'stacked') {
      toggleLayout();
    }

    requestAnimationFrame(() => {
      (window.matchMedia('(min-width: 1120px)').matches ? rootRef : codeFrameRef).current?.scrollIntoView({ block: 'start' });
      codeFrameRef.current?.focus({ preventScroll: true });
    });
  };

  const showDemo = (): void => {
    setActiveView('demo');
    requestAnimationFrame(() => {
      rootRef.current?.scrollIntoView({ block: 'start' });

      if (compact) {
        rootRef.current?.querySelector<HTMLButtonElement>('#demo-view-tab')?.focus({ preventScroll: true });
      } else {
        previewRef.current?.focusPreviewSurface();
      }
    });
  };

  const onDiagnosticJump = (event: DiagnosticJumpEvent): void => {
    setActiveView('code');
    requestAnimationFrame(() => codeEditorRef.current?.jumpToLine(event.lineNumber, event.column, event.path));
  };

  const combinedErrors = [
    ...(catalogLoadError ? [{ summary: 'Failed to load examples catalog', details: catalogLoadError }] : []),
    ...(sourceLoadError ? [sourceLoadError] : []),
    ...(selectionError ? [{ summary: 'Example unavailable', details: selectionError }] : []),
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
  const usesTypeScript = project ? /\.tsx?$/.test(project.entryPath) : activeExample?.language === 'typescript';
  const editorLanguage = usesTypeScript ? 'typescript' : 'javascript';
  const displayPath = project?.entryPath ?? getDisplayPath(activeExample);
  const { status: feedbackStatus, message: runMessage } = getRunFeedback(runStatus, dirty, rendererStatus, sourceLoadError);
  const contextCollapsible = compact && activeView === 'code';
  const nextExampleLink = nextExample && onSelectExample && (
    <a
      className={css(styles, 'next-example')}
      href={buildExampleHref(nextExample.path, selectedVersionId)}
      onClick={event => {
        if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          onSelectExample(nextExample.path);
        }
      }}
    >
      <span>Next experiment</span> {nextExample.title} <span aria-hidden="true">→</span>
    </a>
  );

  const sidebarToggle =
    showSidebarToggle && !sidebarOpen ? <SidebarToggle open={sidebarOpen} toggleRef={sidebarToggleRef} onToggle={onToggleSidebar} /> : null;

  return (
    <section
      ref={rootRef}
      className={css(styles, 'root')}
      data-layout={layout}
      data-order={order}
      data-active-view={activeView}
      data-project-workspace={project ? 'true' : undefined}
      style={{ '--split-percent': `${splitPercent}%` } as CSSProperties}
    >
      {selectedVersionId && selectedVersionId !== 'current' && (
        <p role="status">
          Historical source and core runtime: {selectedVersionId}. Shared support and extensions come from this deployment. Version-specific
          editor types may be unavailable.{' '}
          <button type="button" onClick={onRecoverCurrent}>
            Open current Playground
          </button>
        </p>
      )}
      {activeExample && (
        <header className={css(styles, 'example-header')} data-example-header>
          <div className={css(styles, 'example-heading')} data-header-row="primary">
            {sidebarToggle}
            {!project && <h1 title={activeExample.title}>{activeExample.title}</h1>}
            <button type="button" className={css(styles, 'code-link')} onClick={showCode}>
              View code
            </button>
            <div className={css(styles, 'toolbar-slot')}>
              <PreviewToolbar actionsRef={setToolbarTarget} />
            </div>
          </div>
          <details className={css(styles, 'example-details')} data-example-context open={!contextCollapsible || codeContextOpen}>
            <summary
              className={css(styles, 'context-summary')}
              hidden={!contextCollapsible}
              onClick={event => {
                event.preventDefault();
                setCodeContextOpen(open => !open);
              }}
            >
              Example context
            </summary>
            <div className={css(styles, 'example-context')} data-header-row="context">
              <p className={css(styles, 'example-description')} title={activeExample.description}>
                {activeExample.description}
              </p>
              {renderLearningLinks(activeExample, 1)}
            </div>
            {contextCollapsible && nextExampleLink && <div className={css(styles, 'context-next')}>{nextExampleLink}</div>}
          </details>
          <div className={css(styles, 'example-actions')}>
            <div
              className={css(styles, 'view-tabs')}
              role="tablist"
              aria-label="Example view"
              onKeyDown={event => {
                if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                  event.preventDefault();
                  let next: 'demo' | 'code' = activeView === 'demo' ? 'code' : 'demo';

                  if (event.key === 'Home') {
                    next = 'demo';
                  } else if (event.key === 'End') {
                    next = 'code';
                  }

                  setActiveView(next);
                  event.currentTarget.querySelector<HTMLButtonElement>(`#${next}-view-tab`)?.focus();
                }
              }}
            >
              <button
                id="demo-view-tab"
                type="button"
                role="tab"
                aria-selected={activeView === 'demo'}
                aria-controls="playground-demo"
                tabIndex={activeView === 'demo' ? 0 : -1}
                onClick={() => setActiveView('demo')}
              >
                Demo
              </button>
              <button
                id="code-view-tab"
                type="button"
                role="tab"
                aria-selected={activeView === 'code'}
                aria-controls="playground-code"
                tabIndex={activeView === 'code' ? 0 : -1}
                onClick={() => setActiveView('code')}
              >
                Code
              </button>
            </div>
            {!contextCollapsible && nextExampleLink}
          </div>
          <div className={css(styles, 'run-feedback')} data-run-status={feedbackStatus}>
            <p role="status" aria-live="polite">
              {runMessage}
            </p>
            {activeView === 'code' && (feedbackStatus === 'updated' || feedbackStatus === 'running') && (
              <button type="button" onClick={showDemo}>
                Show demo
              </button>
            )}
          </div>
        </header>
      )}
      <section
        id="playground-demo"
        ref={previewFrameRef}
        className={cx(css(styles, 'preview-frame'), expandedActive && css(styles, 'preview-frame--expanded'))}
        aria-label="Example preview"
        role={compact ? 'tabpanel' : undefined}
        aria-labelledby={compact ? 'demo-view-tab' : undefined}
        tabIndex={compact ? 0 : undefined}
      >
        <div className={css(styles, 'preview-surface')} data-preview-surface>
          <div className={css(styles, 'preview-component')}>
            {sourceLoadError && (
              <div role="alert">
                <p>{sourceLoadError.summary}</p>
                <p>{sourceLoadError.details}</p>
                <button type="button" onClick={() => setSourceRetry(value => value + 1)}>
                  Retry source
                </button>
                {selectedVersionId !== 'current' && (
                  <button type="button" onClick={onRecoverCurrent}>
                    Open current Playground
                  </button>
                )}
              </div>
            )}
            {!sourceLoadError && project && executionCode === null && (
              <div className={css(styles, 'preview-empty')} data-preview-empty role="status">
                <strong>{runStatus === 'compiling' ? 'Preparing your preview...' : 'Your preview starts here'}</strong>
                <p>
                  {runStatus === 'error'
                    ? 'Resolve the reported problem, then run the project again.'
                    : 'Run the project to see your scene. Source edits are saved independently.'}
                </p>
                <button type="button" onClick={() => codeEditorRef.current?.triggerRefresh()} disabled={runStatus === 'compiling'}>
                  Start preview
                </button>
              </div>
            )}
            {!sourceLoadError && (!project || executionCode !== null) && (
              <EditorPreview
                ref={previewRef}
                sourceCode={project ? executionCode : (executionCode ?? sourceCode)}
                executionModules={executionModules}
                executionProject={executionProject}
                runId={runId}
                exampleMeta={activeExample}
                selectedVersionId={selectedVersionId}
                output={output}
                onCanvasSize={onCanvasSize}
                onRendererStatus={onRendererStatus}
                onExecutionStatus={onExecutionStatus}
                onAssets={setAssetSources}
              />
            )}
          </div>
          {!availability.available && (
            <div className={css(styles, 'unavailable-overlay')}>
              <svg className={css(styles, 'unavailable-icon')} width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2L2 20h20L12 2Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                <line x1="12" y1="9" x2="12" y2="14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                <circle cx="12" cy="17.5" r="0.8" fill="currentColor" />
              </svg>
              <p className={css(styles, 'unavailable-message')}>
                {availability.reason ?? 'This example is not available in the current browser.'}
              </p>
            </div>
          )}
        </div>
      </section>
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
        onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)}
        onKeyDown={event => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const boundary = event.key === 'Home' ? 35 : 70;
            const next = event.key === 'Home' || event.key === 'End' ? boundary : splitPercent + (event.key === 'ArrowRight' ? 2 : -2);
            resizeSplit(next);
          }
        }}
      />
      <div className={css(styles, 'output-slot')}>
        <WorkspaceTools
          versionId={selectedVersionId}
          onRun={() => codeEditorRef.current?.triggerRefresh()}
          diagnostics={diagnostics}
          onDiagnosticJump={onDiagnosticJump}
          output={output}
          systemErrors={combinedErrors}
          assetSources={assetSources}
          project={project}
        />
      </div>
      <section
        id="playground-code"
        ref={codeFrameRef}
        tabIndex={compact ? 0 : -1}
        className={css(styles, 'editor-frame')}
        aria-label="Source editor"
        role={compact ? 'tabpanel' : undefined}
        aria-labelledby={compact ? 'code-view-tab' : undefined}
      >
        {/*
          Held back until after hydration. The lazy loader resolves to an empty
          component on the server and to Monaco in the browser, so rendering it
          on the first client pass would put a populated subtree where the
          server left an empty one - the mismatch React reports as #418, after
          which it discards and rebuilds this tree on every page load.
        */}
        {/* No spinner of its own: the preview beside it already shows one
            while the example boots, and two spinners on one screen read as
            two things being broken rather than one page loading. */}
        <Suspense fallback={null}>
          {!hydrated ? null : (
            <EditorCode
              key={`${selectedVersionId}/${displayPath ?? 'loading'}`}
              ref={codeEditorRef}
              toolbarTarget={toolbarTarget}
              menuItems={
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
                      event.stopPropagation();
                    }
                  }}
                  onClick={event => {
                    if ((event.target as HTMLElement).closest('button')) {
                      event.currentTarget.open = false;
                    }
                  }}
                >
                  <summary>View</summary>
                  <div role="group" aria-label="Preview and layout">
                    <button type="button" data-layout-action onClick={toggleLayout}>
                      {layout === 'stacked' ? 'Split view' : 'Demo above code'}
                    </button>
                    {layout === 'split' && (
                      <button type="button" data-layout-action onClick={swapOrder}>
                        Swap panes
                      </button>
                    )}
                    <button type="button" onClick={() => previewRef.current?.openPreviewInTab()}>
                      Open demo in new tab
                    </button>
                    {layout === 'stacked' && (
                      <button type="button" onClick={() => setPreviewExpanded(value => !value)}>
                        {expandedActive ? 'Normal demo size' : 'Expand demo'}
                      </button>
                    )}
                    <p>
                      {canvasWidth > 0 ? `${canvasWidth} x ${canvasHeight} | ${Math.round(previewZoom * 100)}% | ` : ''}exojs@
                      {selectedVersionId}
                      {rendererStatus?.actual ? ` | ${rendererStatus.actual}` : ''}
                    </p>
                  </div>
                </details>
              }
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
              runOnMount={runOnMount}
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
    error: 'Run failed. Check Problems and Console.',
  }[status];
};

const renderLearningLinks = (example: Example, apiLimit = 3): JSX.Element | null => {
  const path = example.path.replace(/\.js$/, '');
  const chapter = GUIDE_CHAPTERS.find(chapter => chapter.examples.includes(path));

  const apiLinks = example.apiLinks ?? chapter?.apiLinks ?? [];

  if (!chapter && apiLinks.length === 0) {
    return null;
  }

  const locale = typeof document !== 'undefined' && document.documentElement.lang === 'de' ? 'de' : 'en';

  return (
    <nav className={css(styles, 'learning-links')} aria-label="Learn about this example">
      {chapter && <a href={buildPublicUrl(`${locale}/guide/${chapter.path}/`)}>Learn in the Guide</a>}
      {apiLinks.slice(0, apiLimit).map(symbol => (
        <a key={symbol} href={buildPublicUrl(`${locale}/api/${symbol}/`)}>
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
