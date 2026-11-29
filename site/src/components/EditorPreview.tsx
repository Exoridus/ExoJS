import {
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  type RefObject,
  type SyntheticEvent,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

import type { ExampleRendererStatus } from '../../../examples/shared/runtime';
import type { Capability } from '../lib/examples-catalog';
import { type PlaygroundExecutionProject, projectModuleSpecifier } from '../lib/playground-compiler';
import type { ConsoleWindow, PreviewConsole } from '../lib/preview-console';
import { serializePreviewModules, stagePreviewProject } from '../lib/preview-modules';
import { readRendererStatus } from '../lib/preview-renderer';
import { detectRuntimeSupport, getMissingCapabilities } from '../lib/runtime-support';
import type { Example, PreviewErrorEntry, UrlParams } from '../lib/types';
import { buildIframeUrl } from '../lib/url-builder';
import { AUTOPLAY_GATE_SOURCE } from './autoplayGateSource';
import styles from './EditorPreview.module.scss';
import { LoadingSpinner } from './LoadingSpinner';
import { css } from './react-utils';

const CAPABILITY_LABELS: Record<Capability, string> = {
  webgl2: 'WebGL2',
  webgpu: 'WebGPU',
  pointer: 'Pointer (mouse / pen)',
  keyboard: 'Keyboard',
  gamepad: 'Gamepad',
  touch: 'Touch',
  audio: 'Web Audio',
  fullscreen: 'Fullscreen API',
  vibration: 'Vibration API',
  offscreenCanvas: 'OffscreenCanvas',
  webWorkers: 'Web Workers',
};

const PREVIEW_SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'End', 'Home', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']);
const PREVIEW_COMPLETE_EVENT = 'exo-preview-complete';
const PREVIEW_COMPLETE_MODULE = `data:text/javascript,${encodeURIComponent(`window.dispatchEvent(new Event('${PREVIEW_COMPLETE_EVENT}'));`)}`;

export interface CanvasSizeEvent {
  height: number;
  width: number;
  zoom: number;
}

export interface EditorPreviewHandle {
  focusPreviewSurface(): void;
  openPreviewInTab(): void;
}

export interface EditorPreviewProps {
  exampleMeta: Example | null;
  ref?: Ref<EditorPreviewHandle>;
  selectedVersionId: string;
  sourceCode: string | null;
  executionModules?: Readonly<Record<string, string>>;
  executionProject?: PlaygroundExecutionProject | null;
  /**
   * Receives the preview's console output and uncaught errors. Each iframe load
   * starts a new generation of it; without one, errors only blank the preview.
   */
  output?: PreviewConsole;
  /** Changing it restarts the preview even when `sourceCode` is unchanged. */
  runId?: number;
  onCanvasSize?(event: CanvasSizeEvent): void;
  onRendererStatus?(status: ExampleRendererStatus | null): void;
  onExecutionStatus?(status: 'updated' | 'error'): void;
  onAssets?(sources: readonly string[] | null): void;
}

export const EditorPreview = ({
  exampleMeta,
  executionModules,
  executionProject,
  onCanvasSize,
  onRendererStatus,
  onExecutionStatus,
  onAssets,
  output,
  ref,
  runId = 0,
  selectedVersionId,
  sourceCode,
}: EditorPreviewProps): JSX.Element => {
  const [previewRequest, setPreviewRequest] = useState<{
    id: number;
    modules: string | null;
    modulesKey?: string;
    project: PlaygroundExecutionProject | null;
    projectKey?: string;
    releaseProject?: () => void;
    error: string | null;
  }>({ id: 0, modules: null, project: null, error: null });
  const requestRef = useRef(previewRequest);
  const rendererStatusRef = useRef(onRendererStatus);
  const executionStatusRef = useRef(onExecutionStatus);
  const assetsRef = useRef(onAssets);
  const rendererCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    rendererStatusRef.current = onRendererStatus;
    executionStatusRef.current = onExecutionStatus;
    assetsRef.current = onAssets;
  });
  useEffect(() => () => rendererCleanupRef.current?.(), []);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const executionSource = executionProject
    ? `await import(${JSON.stringify(projectModuleSpecifier(executionProject.entryPath))});`
    : sourceCode;
  const sourceRef = useRef<string | null>(executionSource);
  const exampleRef = useRef<Example | null>(exampleMeta);
  const versionRef = useRef(selectedVersionId);
  const outputRef = useRef<PreviewConsole | undefined>(output);
  const canvasMutationObserverRef = useRef<MutationObserver | null>(null);
  const canvasAttributeObserverRef = useRef<MutationObserver | null>(null);
  const canvasMeasureRef = useRef<(() => void) | null>(null);
  const canvasMeasureFrameRef = useRef(0);
  const stageSizeRef = useRef({ width: STAGE_WIDTH, height: STAGE_HEIGHT });
  const currentCanvasRef = useRef({ width: 0, height: 0, zoom: 1, resolutionWidth: 0, resolutionHeight: 0 });

  // Latest-value refs for the callbacks below - the iframe load handler and
  // the imperative handle must see current props without re-subscribing when
  // they change. Written from an effect rather than during render: a
  // render-phase write is unsafe once a render can be discarded.
  useEffect(() => {
    sourceRef.current = executionSource;
    exampleRef.current = exampleMeta;
    versionRef.current = selectedVersionId;
    outputRef.current = output;
  });

  useEffect(() => {
    let modules: string | null = null;
    let modulesKey: string | undefined;
    let projectKey: string | undefined;
    let releaseProject: (() => void) | undefined;
    let error: string | null = null;

    try {
      modules = executionProject ? null : serializePreviewModules(executionModules);

      if (executionProject) {
        const staged = stagePreviewProject(executionProject);
        releaseProject = staged.release;
        projectKey = `exo-preview-project:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        window.sessionStorage.setItem(projectKey, staged.snapshot);
      }

      if (modules !== null) {
        modulesKey = `exo-preview-modules:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        window.sessionStorage.setItem(modulesKey, modules);
      }
    } catch (cause) {
      releaseProject?.();
      error = `Could not prepare ${executionProject ? 'the project preview' : 'edited helper modules'}. ${createPreviewErrorEntry(cause).summary}`;
    }

    const request = {
      id: requestRef.current.id + 1,
      modules,
      modulesKey,
      project: executionProject ?? null,
      projectKey,
      releaseProject,
      error,
    };
    requestRef.current = request;
    // eslint-disable-next-line @eslint-react/set-state-in-effect -- start a fresh document after staging its helper snapshot
    setPreviewRequest(request);
    // The outgoing document can still log until the new one loads; its
    // messages must not reach the record the next load starts.
    rendererCleanupRef.current?.();
    rendererCleanupRef.current = null;
    rendererStatusRef.current?.(null);
    assetsRef.current?.(null);
    outputRef.current?.detach();

    if (error) {
      executionStatusRef.current?.('error');
    }

    disconnectCanvasObservers(canvasMutationObserverRef, canvasAttributeObserverRef);
    cancelAnimationFrame(canvasMeasureFrameRef.current);
    canvasMeasureRef.current = null;
    currentCanvasRef.current = { width: 0, height: 0, zoom: 1, resolutionWidth: 0, resolutionHeight: 0 };
    // Give responsive phone scenes a useful portrait host. A fixed-world
    // sizing policy reports its fitted canvas below and keeps its own aspect.
    const stage = measureStageSize(rootRef.current);
    stageSizeRef.current = stage;
    const zoom = measureFillZoom(rootRef.current, stage.width, stage.height);
    rootRef.current?.style.setProperty('--canvas-w', `${stage.width}px`);
    rootRef.current?.style.setProperty('--canvas-h', `${stage.height}px`);
    rootRef.current?.style.setProperty('--preview-zoom', String(zoom));
    onCanvasSize?.({ width: 0, height: 0, zoom: 1 });

    return () => {
      releaseProject?.();

      if (projectKey) {
        try {
          window.sessionStorage.removeItem(projectKey);
        } catch {
          // Storage access can be revoked before the outgoing frame is cleaned up.
        }
      }

      if (modulesKey) {
        try {
          window.sessionStorage.removeItem(modulesKey);
        } catch {
          // Storage access can be revoked before the outgoing frame is cleaned up.
        }
      }
    };
  }, [onCanvasSize, sourceCode, executionModules, executionProject, runId, selectedVersionId, exampleMeta?.path]);

  useEffect(() => {
    let settleFrame = 0;
    let resizeFrame = 0;
    let wasVisible = false;

    const recalculateZoom = (): void => {
      if (!rootRef.current?.getClientRects().length) {
        wasVisible = false;

        return;
      }

      const becameVisible = !wasVisible;
      wasVisible = true;
      const stage = measureStageSize(rootRef.current);

      if (becameVisible || stage.width !== stageSizeRef.current.width || stage.height !== stageSizeRef.current.height) {
        stageSizeRef.current = stage;
        const zoom = measureFillZoom(rootRef.current, stage.width, stage.height);
        currentCanvasRef.current = { ...currentCanvasRef.current, ...stage, zoom };
        rootRef.current?.style.setProperty('--canvas-w', `${stage.width}px`);
        rootRef.current?.style.setProperty('--canvas-h', `${stage.height}px`);
        rootRef.current?.style.setProperty('--preview-zoom', String(zoom));
        // A Run can finish while the Demo tab is hidden. Restore its intended
        // host on reveal, then let the sizing policy settle before adopting
        // the canvas, including fixed canvases whose attributes stay equal.
        cancelAnimationFrame(settleFrame);
        settleFrame = requestAnimationFrame(() => {
          settleFrame = requestAnimationFrame(() => canvasMeasureRef.current?.());
        });

        return;
      }

      const { width, height, resolutionWidth, resolutionHeight } = currentCanvasRef.current;

      if (!width) {
        rootRef.current?.style.setProperty('--preview-zoom', String(measureFillZoom(rootRef.current, stage.width, stage.height)));

        return;
      }

      const zoom = measureFillZoom(rootRef.current, width, height);
      currentCanvasRef.current = { width, height, zoom, resolutionWidth, resolutionHeight };
      rootRef.current?.style.setProperty('--preview-zoom', String(zoom));
      onCanvasSize?.({ width: resolutionWidth, height: resolutionHeight, zoom });
    };

    const scheduleZoom = (): void => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(recalculateZoom);
    };

    const preventScroll = (event: KeyboardEvent): void => {
      if (document.activeElement !== iframeRef.current) {
        return;
      }

      if (PREVIEW_SCROLL_KEYS.has(event.key)) {
        event.preventDefault();
      }
    };

    // Responsive layout can settle after window.resize has measured an intermediate width.
    const surface = rootRef.current?.closest<HTMLElement>('[data-preview-surface]');
    const surfaceObserver = new ResizeObserver(scheduleZoom);

    if (surface) {
      surfaceObserver.observe(surface);
    }

    window.addEventListener('resize', scheduleZoom);
    window.addEventListener('keydown', preventScroll);

    return () => {
      cancelAnimationFrame(settleFrame);
      cancelAnimationFrame(resizeFrame);
      cancelAnimationFrame(canvasMeasureFrameRef.current);
      surfaceObserver.disconnect();
      window.removeEventListener('resize', scheduleZoom);
      window.removeEventListener('keydown', preventScroll);
      disconnectCanvasObservers(canvasMutationObserverRef, canvasAttributeObserverRef);
      canvasMeasureRef.current = null;
      outputRef.current?.detach();
    };
  }, [onCanvasSize]);

  useImperativeHandle(
    ref,
    () => ({
      focusPreviewSurface(): void {
        focusPreviewSurface(iframeRef.current);
      },
      openPreviewInTab(): void {
        const source = sourceRef.current;

        if (source === null) {
          return;
        }

        const storageKey = `exo-preview-source:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        const modules = requestRef.current.modules;
        const modulesKey = modules === null ? undefined : `${storageKey}:modules`;
        const project = requestRef.current.project;
        const projectKey = project ? `${storageKey}:project` : undefined;
        const target = buildPreviewUrl({ noCache: Date.now(), sourceKey: storageKey, modulesKey, projectKey }, versionRef.current);
        const preview = window.open('about:blank', '_blank');

        if (!preview) {
          return;
        }

        // A noopener tab does not inherit sessionStorage; seed its own storage before navigating.
        preview.opener = null;
        let releaseProject: (() => void) | undefined;

        try {
          preview.sessionStorage.setItem(storageKey, source);

          if (project && projectKey) {
            const staged = stagePreviewProject(project);
            releaseProject = staged.release;
            preview.sessionStorage.setItem(projectKey, staged.snapshot);
          }

          if (modulesKey && modules !== null) {
            preview.sessionStorage.setItem(modulesKey, modules);
          }

          const link = preview.document.createElement('a');
          link.href = target;
          link.referrerPolicy = 'no-referrer';
          link.click();

          if (releaseProject && projectKey) {
            releaseAfterProjectTransfer(preview, projectKey, releaseProject);
          }
        } catch (error) {
          releaseProject?.();
          preview.close();

          throw error;
        }
      },
    }),
    [],
  );

  const applyCanvasSize = (width: number, height: number, resolutionWidth: number, resolutionHeight: number): void => {
    if (!width || !height) {
      return;
    }

    const zoom = measureFillZoom(rootRef.current, width, height);
    currentCanvasRef.current = { width, height, zoom, resolutionWidth, resolutionHeight };
    rootRef.current?.style.setProperty('--canvas-w', `${width}px`);
    rootRef.current?.style.setProperty('--canvas-h', `${height}px`);
    rootRef.current?.style.setProperty('--preview-zoom', String(zoom));
    onCanvasSize?.({ width: resolutionWidth, height: resolutionHeight, zoom });
  };

  const observeCanvas = (canvas: HTMLCanvasElement): void => {
    // The canvas's CSS box, not its backing store: the iframe viewport sized
    // here is the window the example sees, and a backing store scaled by the
    // device pixel ratio would feed back into an example that sizes its canvas
    // to that window, doubling it on every resize.
    const measure = (): void => {
      if (!rootRef.current?.getClientRects().length || !canvas.isConnected || canvas.ownerDocument !== iframeRef.current?.contentDocument) {
        return;
      }

      // A hidden Demo tab has no CSS box. Its backing store can still carry
      // the initial resolution and DPR; it must never become the host size.
      applyCanvasSize(canvas.clientWidth, canvas.clientHeight, canvas.width, canvas.height);
    };

    // A sizing policy writes canvas styles from its host ResizeObserver.
    // Changing that host synchronously from a canvas mutation feeds back into
    // the same observer delivery and browsers report a resize loop. Adopt the
    // settled canvas on the next frame, and never measure a detached surface.
    const scheduleMeasure = (): void => {
      cancelAnimationFrame(canvasMeasureFrameRef.current);
      canvasMeasureFrameRef.current = requestAnimationFrame(measure);
    };

    canvasMeasureRef.current = scheduleMeasure;
    scheduleMeasure();
    canvasAttributeObserverRef.current = new MutationObserver(scheduleMeasure);
    canvasAttributeObserverRef.current.observe(canvas, {
      attributes: true,
      attributeFilter: ['width', 'height', 'style'],
    });
  };

  const watchForCanvas = (iframeBody: HTMLBodyElement): void => {
    disconnectCanvasObservers(canvasMutationObserverRef, canvasAttributeObserverRef);

    // NB: a plain truthy check, NOT `instanceof HTMLCanvasElement`. The
    // canvas lives in the iframe's realm, so it is an instance of the
    // iframe's `HTMLCanvasElement`, not this document's - a cross-realm
    // `instanceof` is always false and silently broke canvas-size detection
    // (the whole --canvas-w/h/zoom sizing never ran). `querySelector('canvas')`
    // is already typed `HTMLCanvasElement | null`, so a null check narrows fine.
    const existing = iframeBody.querySelector('canvas');

    if (existing) {
      observeCanvas(existing);

      return;
    }

    canvasMutationObserverRef.current = new MutationObserver(() => {
      const canvas = iframeBody.querySelector('canvas');

      if (!canvas) {
        return;
      }

      canvasMutationObserverRef.current?.disconnect();
      canvasMutationObserverRef.current = null;
      observeCanvas(canvas);
    });
    canvasMutationObserverRef.current.observe(iframeBody, { childList: true, subtree: true });
  };

  const onLoadIframe = async (event: SyntheticEvent<HTMLIFrameElement>): Promise<void> => {
    const iframe = event.currentTarget;
    const loadedWindow = iframe.contentWindow;
    const loadedDocument = iframe.contentDocument;
    const loadedId = new URL(loadedWindow?.location.href ?? iframe.src).searchParams.get('no-cache');

    if (loadedWindow?.__EXO_PROJECT_PREVIEW_READY__) {
      await loadedWindow.__EXO_PROJECT_PREVIEW_READY__;
    }

    if (iframe.contentDocument !== loadedDocument || loadedId !== String(requestRef.current.id)) {
      return;
    }

    const iframeBody = loadedDocument?.body as HTMLBodyElement | undefined;
    const source = sourceRef.current;

    if (!iframeBody || source === null) {
      return;
    }

    requestRef.current.releaseProject?.();

    const iframeWindow = iframe.contentWindow;
    rendererCleanupRef.current?.();
    rendererStatusRef.current?.(null);

    if (iframeWindow) {
      const report = (event: Event): void => {
        const status = readRendererStatus((event as CustomEvent<unknown>).detail);

        if (status && loadedId === String(requestRef.current.id)) {
          rendererStatusRef.current?.(status);
        }
      };

      iframeWindow.addEventListener('exo-renderer-status', report);

      const complete = (): void => {
        if (loadedId === String(requestRef.current.id)) {
          executionStatusRef.current?.('updated');
        }
      };

      iframeWindow.addEventListener(PREVIEW_COMPLETE_EVENT, complete, { once: true });

      const forwardShortcut = (event: KeyboardEvent): void => {
        const target = event.target as HTMLElement | null;

        if ((target === iframeBody || target?.tagName === 'CANVAS') && PREVIEW_SCROLL_KEYS.has(event.key)) {
          event.preventDefault();
        }

        if (
          ((event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) || event.key === '/') &&
          !event.defaultPrevented &&
          !event.isComposing &&
          !event.altKey &&
          !target?.closest?.('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])')
        ) {
          event.preventDefault();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey }));
        }
      };

      iframeWindow.addEventListener('keydown', forwardShortcut);
      let previousAssets = '';
      const assetTimer = window.setInterval(() => {
        const sources = iframeWindow.__EXAMPLE_ASSETS__?.();
        const key = JSON.stringify(sources ?? null);

        if (key !== previousAssets) {
          previousAssets = key;
          assetsRef.current?.(sources ?? null);
        }
      }, 500);

      rendererCleanupRef.current = () => {
        window.clearInterval(assetTimer);
        iframeWindow.removeEventListener('exo-renderer-status', report);
        iframeWindow.removeEventListener(PREVIEW_COMPLETE_EVENT, complete);
        iframeWindow.removeEventListener('keydown', forwardShortcut);
      };

      const sink = outputRef.current;
      // Attached before the example's module is appended, so its first
      // top-level log is already captured.
      const generation = sink?.attach(iframeWindow as ConsoleWindow) ?? 0;

      iframeWindow.__EXAMPLE_META__ = exampleRef.current;
      installPreviewErrorHandlers(iframeWindow, iframeBody, error => {
        if (loadedId === String(requestRef.current.id)) {
          sink?.writeException(generation, error.summary, error.details ?? null);
          executionStatusRef.current?.('error');
        }
      });

      const modulesError = iframeBody.ownerDocument.documentElement.dataset.previewModulesError;

      if (modulesError) {
        sink?.writeException(generation, modulesError, null);
        executionStatusRef.current?.('error');
        renderExecutionError(iframeBody);

        return;
      }
    }

    const reportExecutionFailure = (error?: PreviewErrorEntry): void => {
      if (loadedId !== String(requestRef.current.id)) {
        return;
      }

      if (error) {
        const sink = outputRef.current;
        sink?.writeException(sink.generation, error.summary, error.details ?? null);
        renderExecutionError(iframeBody);
      }

      executionStatusRef.current?.('error');
    };

    iframeBody.tabIndex = -1;
    void executePreviewSource(iframeBody, source, exampleRef.current, reportExecutionFailure).catch(error => {
      reportExecutionFailure(createPreviewErrorEntry(error));
    });
    watchForCanvas(iframeBody);

    if (document.activeElement === document.body || document.activeElement === iframe) {
      focusPreviewSurface(iframe);
    }
  };

  if (sourceCode === null) {
    return (
      <div ref={rootRef} className={css(styles, 'root')}>
        <LoadingSpinner centered />
      </div>
    );
  }

  if (previewRequest.error) {
    return (
      <div ref={rootRef} className={css(styles, 'root')}>
        <p role="alert">{previewRequest.error}</p>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={css(styles, 'root')}>
      <iframe
        ref={iframeRef}
        title={`Live demo: ${exampleMeta?.title ?? 'ExoJS example'}`}
        className={css(styles, 'preview')}
        onLoad={onLoadIframe}
        onError={() => {
          const sink = outputRef.current;

          sink?.writeException(sink.generation, 'The preview iframe failed to load.', null);
          executionStatusRef.current?.('error');
        }}
        onPointerDown={() => focusPreviewSurface(iframeRef.current)}
        onKeyDown={(event: ReactKeyboardEvent<HTMLIFrameElement>) => {
          if (event.key === 'Enter') {
            focusPreviewSurface(iframeRef.current);
          }
        }}
        allow="autoplay"
        tabIndex={0}
        src={buildPreviewUrl(
          { noCache: previewRequest.id, modulesKey: previewRequest.modulesKey, projectKey: previewRequest.projectKey },
          selectedVersionId,
        )}
      />
    </div>
  );
};

/** Desktop's starting stage; each canvas can report its own size. */
const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;

const measureSurfaceWidth = (root: HTMLElement | null): number => {
  const width = root?.closest<HTMLElement>('[data-preview-surface]')?.clientWidth ?? 0;

  return width > 0 ? width : window.innerWidth;
};

const measureStageSize = (root: HTMLElement | null): { width: number; height: number } => {
  if (!window.matchMedia('(max-width: 760px)').matches) {
    return { width: STAGE_WIDTH, height: STAGE_HEIGHT };
  }

  return {
    width: measureSurfaceWidth(root),
    height: Math.min(440, Math.floor(window.innerHeight * 0.65)),
  };
};

// Scale the canvas to fill the available preview-panel width rather than
// sitting at native size with empty gutters. The iframe itself is a fixed
// stage reported by the canvas. Uniform transform scaling keeps DOM overlays
// aligned without changing the example's sizing policy or fixed coordinates.
// Measure the layout-driven surface, not the shrink-to-fit wrapper, and cap
// the preview at 65vh so a small native canvas never overflows the viewport.
const measureFillZoom = (root: HTMLElement | null, width: number, height: number): number => {
  if (!width || !height) {
    return 1;
  }

  const availableWidth = measureSurfaceWidth(root);
  const widthZoom = availableWidth / width;
  const heightZoom = (window.innerHeight * 0.65) / height;

  return Math.max(0.1, Math.min(widthZoom, heightZoom));
};

const buildPreviewUrl = (
  options: { noCache: number; sourceKey?: string; modulesKey?: string; projectKey?: string },
  selectedVersionId: string,
): string => {
  const params: UrlParams = { 'no-cache': options.noCache };

  if (selectedVersionId) {
    params.v = selectedVersionId;
  }

  if (options.sourceKey) {
    params['source-key'] = options.sourceKey;
  }

  if (options.modulesKey) {
    params['modules-key'] = options.modulesKey;
  }

  if (options.projectKey) {
    params['project-key'] = options.projectKey;
  }

  return buildIframeUrl(params);
};

declare global {
  interface Window {
    __EXO_PROJECT_PREVIEW_READY__?: Promise<void>;
  }
}

const releaseAfterProjectTransfer = (preview: Window, key: string, release: () => void): void => {
  const expires = Date.now() + 60000;

  const check = (): void => {
    try {
      if (preview.closed || Date.now() > expires) {
        release();

        return;
      }

      if (new URL(preview.location.href).searchParams.get('project-key') === key && preview.__EXO_PROJECT_PREVIEW_READY__) {
        void preview.__EXO_PROJECT_PREVIEW_READY__.then(release, release);

        return;
      }
    } catch {
      release();

      return;
    }

    setTimeout(check, 100);
  };

  check();
};

const focusPreviewSurface = (iframe: HTMLIFrameElement | null): void => {
  iframe?.focus({ preventScroll: true });
  iframe?.contentWindow?.focus();
  iframe?.contentDocument?.body?.focus({ preventScroll: true });
};

const installPreviewErrorHandlers = (
  iframeWindow: Window,
  iframeBody: HTMLBodyElement,
  reportError: (error: PreviewErrorEntry) => void,
): void => {
  iframeWindow.__EXAMPLE_PREVIEW_ERROR_RENDERED__ = false;

  iframeWindow.onerror = (message, _source, _lineno, _colno, error) => {
    const previewError = createPreviewErrorEntry(error, message);
    reportError(previewError);

    if (isRecoverablePreviewError(previewError.summary)) {
      blankPreviewSurface(iframeBody);

      return true;
    }

    renderExecutionError(iframeBody);

    return true;
  };

  iframeWindow.onunhandledrejection = (event: PromiseRejectionEvent) => {
    const previewError = createPreviewErrorEntry(event.reason);
    reportError(previewError);

    if (isRecoverablePreviewError(previewError.summary)) {
      event.preventDefault();
      blankPreviewSurface(iframeBody);

      return;
    }

    event.preventDefault();
    renderExecutionError(iframeBody);
  };
};

const executePreviewSource = async (
  iframeBody: HTMLBodyElement,
  sourceCode: string,
  exampleMeta: Example | null,
  onFailure: (error?: PreviewErrorEntry) => void,
): Promise<void> => {
  const required = exampleMeta?.capabilities ?? [];

  if (required.length > 0) {
    let missing = getMissingCapabilities(required);

    if (missing === null) {
      await detectRuntimeSupport();
      missing = getMissingCapabilities(required);
    }

    if (missing && missing.length > 0) {
      renderCapabilityOverlay(iframeBody, required, missing);
      onFailure();

      return;
    }
  }

  injectAutoplayGate(iframeBody);

  const script = iframeBody.ownerDocument.createElement('script');
  script.type = 'module';
  // Inline modules have no load event. A separate, constant module signals
  // completion after the user's last statement and top-level awaits. Keeping
  // the entry inline preserves its relative imports and import.meta.url;
  // the notifier has its own scope and cannot collide with user bindings.
  script.textContent = `${sourceCode}\n;await import(${JSON.stringify(PREVIEW_COMPLETE_MODULE)});\n`;
  script.addEventListener(
    'error',
    () => onFailure({ summary: 'The preview module could not load. Check its imports and the browser console.' }),
    { once: true },
  );
  iframeBody.appendChild(script);
};

/**
 * The autoplay gate, injected ahead of the sample as a module of its own.
 *
 * It has to run inside the preview realm rather than in this document: the
 * sample resolves `@codexo/exojs` through the preview's import map, and a
 * module graph is per realm, so a signal imported here would be a different
 * object from the one the sample's engine dispatches on.
 *
 * Kept in its own module scope so it cannot collide with the sample's
 * bindings. The gate never reads the sample's variables: a visitor names
 * their application whatever they like, or builds none.
 *
 * The gesture needs no handling of its own. The engine resumes a suspended
 * context on a pointer or key event anywhere in the realm, so clicking the
 * overlay IS the unlock, and `onUnlock` replays the playback the sample
 * registered while it was locked - no reload, and the editor keeps its state.
 */
const injectAutoplayGate = (iframeBody: HTMLBodyElement): void => {
  const gate = iframeBody.ownerDocument.createElement('script');

  gate.type = 'module';
  // `async` so the shell never sits in front of the sample: module scripts
  // otherwise execute in document order, which would make the sample wait for
  // this one to load and run. The gate has nothing the sample depends on.
  gate.async = true;
  gate.dataset.playgroundGate = 'autoplay';
  gate.textContent = AUTOPLAY_GATE_SOURCE;
  iframeBody.appendChild(gate);
};

const disconnectCanvasObservers = (
  canvasMutationObserver: RefObject<MutationObserver | null>,
  canvasAttributeObserver: RefObject<MutationObserver | null>,
): void => {
  canvasMutationObserver.current?.disconnect();
  canvasMutationObserver.current = null;
  canvasAttributeObserver.current?.disconnect();
  canvasAttributeObserver.current = null;
};

const isRecoverablePreviewError = (message: string): boolean => {
  const normalized = message.toLowerCase();

  return (
    normalized.includes('does not support webgl') ||
    normalized.includes('failed to create a webgl') ||
    normalized.includes('webgl is not supported') ||
    normalized.includes('requires browser webgpu support') ||
    normalized.includes('requires advanced webgpu support') ||
    normalized.includes('webgpu unavailable') ||
    normalized.includes('could not acquire a webgpu adapter') ||
    normalized.includes('webgpu setup failed')
  );
};

const blankPreviewSurface = (iframeBody: HTMLBodyElement): void => {
  const iframeWindow = iframeBody.ownerDocument.defaultView;

  if (iframeWindow?.__EXAMPLE_PREVIEW_ERROR_RENDERED__) {
    return;
  }

  if (iframeWindow) {
    iframeWindow.__EXAMPLE_PREVIEW_ERROR_RENDERED__ = true;
  }

  iframeBody.setAttribute('data-preview-blanked', '');
  iframeBody.replaceChildren();
  Object.assign(iframeBody.style, {
    display: 'block',
    background: '#0b0d12',
    color: '#f4f6fb',
    fontFamily: '"Segoe UI", sans-serif',
  });
};

const renderExecutionError = (iframeBody: HTMLBodyElement): void => {
  iframeBody.replaceChildren();
  Object.assign(iframeBody.style, {
    display: 'block',
    background: '#0b0d12',
    color: '#f4f6fb',
    fontFamily: '"Segoe UI", sans-serif',
  });
};

const createPreviewErrorEntry = (error: unknown, fallbackMessage?: string | Event): PreviewErrorEntry => {
  // Duck-type instead of `instanceof Error`: errors thrown inside the preview
  // iframe come from a different realm (the iframe's own Error constructor),
  // so `instanceof` fails and every runtime error used to collapse into a
  // useless "{}" panel via JSON.stringify (Error props are non-enumerable).
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    const errorLike = error as { message: string; stack?: unknown; name?: unknown };

    if (errorLike.message.trim()) {
      const prefix = typeof errorLike.name === 'string' && errorLike.name && errorLike.name !== 'Error' ? `${errorLike.name}: ` : '';

      return {
        summary: `${prefix}${errorLike.message}`,
        details: typeof errorLike.stack === 'string' && errorLike.stack.trim() ? errorLike.stack : `${prefix}${errorLike.message}`,
      };
    }
  }

  if (typeof fallbackMessage === 'string' && fallbackMessage.trim()) {
    return {
      summary: fallbackMessage,
      details: typeof error === 'string' && error.trim() ? error : fallbackMessage,
    };
  }

  const details = stringifyPreviewError(error);

  return {
    summary: details,
    details,
  };
};

const stringifyPreviewError = (error: unknown): string => {
  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
    return String(error);
  }

  if (error === null) {
    return 'null';
  }

  if (error === undefined) {
    return 'Unknown preview error';
  }

  try {
    const serialized = JSON.stringify(error);

    if (typeof serialized === 'string') {
      return serialized;
    }
  } catch {
    // Fall through to Object.prototype formatting.
  }

  return Object.prototype.toString.call(error);
};

const renderCapabilityOverlay = (
  iframeBody: HTMLBodyElement,
  required: ReadonlyArray<Capability>,
  missing: ReadonlyArray<Capability>,
): void => {
  const doc = iframeBody.ownerDocument;
  const iframeWindow = doc.defaultView;

  if (iframeWindow) {
    iframeWindow.__EXAMPLE_PREVIEW_ERROR_RENDERED__ = true;
  }

  iframeBody.setAttribute('data-preview-blanked', 'capabilities');
  iframeBody.replaceChildren();
  Object.assign(iframeBody.style, {
    margin: '0',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '100vh',
    background: '#0b0d12',
    color: '#f4f6fb',
    fontFamily: '"Segoe UI", sans-serif',
    padding: '2rem',
    boxSizing: 'border-box',
  });

  const overlay = doc.createElement('div');
  Object.assign(overlay.style, {
    maxWidth: '480px',
    border: '1px solid rgba(248, 113, 113, 0.45)',
    borderRadius: '12px',
    background: 'rgba(15, 23, 42, 0.85)',
    padding: '1.5rem 1.75rem',
    boxShadow: '0 20px 60px rgba(0, 0, 0, 0.45)',
  });
  overlay.setAttribute('role', 'alert');

  const heading = doc.createElement('div');
  Object.assign(heading.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '0.6rem',
    marginBottom: '0.75rem',
    fontSize: '1.05rem',
    fontWeight: '600',
    color: '#fca5a5',
  });
  heading.textContent = 'Missing browser capabilities';
  overlay.appendChild(heading);

  const intro = doc.createElement('p');
  Object.assign(intro.style, { margin: '0 0 0.9rem', fontSize: '0.92rem', lineHeight: '1.5', color: '#cbd5e1' });
  intro.textContent = 'This example needs browser features that are not available in the current environment. Required capabilities:';
  overlay.appendChild(intro);

  const list = doc.createElement('ul');
  Object.assign(list.style, { margin: '0', padding: '0', listStyle: 'none', display: 'grid', gap: '0.4rem' });
  const missingSet = new Set(missing);

  for (const capability of required) {
    const item = doc.createElement('li');
    const isMissing = missingSet.has(capability);
    Object.assign(item.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '0.55rem',
      padding: '0.4rem 0.6rem',
      borderRadius: '6px',
      background: isMissing ? 'rgba(248, 113, 113, 0.15)' : 'rgba(34, 197, 94, 0.12)',
      color: isMissing ? '#fecaca' : '#bbf7d0',
      fontSize: '0.88rem',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    });
    const dot = doc.createElement('span');
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = isMissing ? 'x' : 'ok';
    Object.assign(dot.style, { fontWeight: '700' });
    item.appendChild(dot);
    const text = doc.createElement('span');
    text.textContent = `${CAPABILITY_LABELS[capability]} (${capability})`;
    item.appendChild(text);
    list.appendChild(item);
  }

  overlay.appendChild(list);
  iframeBody.appendChild(overlay);
};
