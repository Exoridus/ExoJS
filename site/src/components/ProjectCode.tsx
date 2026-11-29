import MonacoReactEditor, { type OnMount } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { type RefObject, useCallback, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { compileProjectSources, isProjectSourcePath } from '../lib/playground-compiler';
import { PlaygroundCompileError } from '../lib/PlaygroundCompileError';
import { type ProjectRunSnapshot, sameProjectRunSnapshot } from '../lib/project-run-snapshot';
import type { PlaygroundProject } from '../lib/project-types';
import { ProjectWorkerContext } from '../lib/ProjectWorkerContext';
import { buildPublicUrl } from '../lib/url-builder';
import { AssetIntelligence } from './AssetIntelligence';
import type { EditorCodeProps, EditorDiagnostic } from './EditorCode';
import styles from './EditorCode.module.scss';
import { css } from './react-utils';
import { Toolbar } from './Toolbar';

export interface ProjectLanguageService {
  initialize(): void;
  loadTypings(version: string, selected: RefObject<string>, applied: RefObject<string | null>, afterApply: () => void): Promise<void>;
  clearTypings(): void;
  updateFootgunMarkers(model: monaco.editor.ITextModel | null, isCurrent?: () => boolean): Promise<void>;
}

interface ProjectCodeProps extends EditorCodeProps {
  project: PlaygroundProject;
  languageService: ProjectLanguageService;
}

interface ProjectModel {
  model: monaco.editor.ITextModel;
  change: monaco.IDisposable;
}

interface WorkerDiagnostic {
  start?: number;
  length?: number;
  category: number;
  code: number;
  messageText: string | { messageText: string; next?: WorkerDiagnostic['messageText'][] };
}

interface ProjectTypeScriptWorker {
  getEmitOutput(uri: string): Promise<{ outputFiles: Array<{ name: string; text: string }> }>;
  getSyntacticDiagnostics(uri: string): Promise<WorkerDiagnostic[]>;
  getSemanticDiagnostics(uri: string): Promise<WorkerDiagnostic[]>;
}

interface ProjectTypeScriptDefaults {
  getCompilerOptions(): Record<string, unknown>;
  setCompilerOptions(options: Record<string, unknown>): void;
  getExtraLibs(): Record<string, unknown>;
  addExtraLib(content: string, path: string): monaco.IDisposable;
}

const typescriptApi = (): {
  ModuleKind: { CommonJS: number };
  getTypeScriptWorker(): Promise<(...uris: monaco.Uri[]) => Promise<ProjectTypeScriptWorker>>;
  typescriptDefaults: ProjectTypeScriptDefaults;
  javascriptDefaults: ProjectTypeScriptDefaults;
} => (monaco.languages as unknown as { typescript: ReturnType<typeof typescriptApi> }).typescript;

const modelUrl = (projectId: string, version: string, path: string): string =>
  `file:///projects/${encodeURIComponent(projectId)}/${encodeURIComponent(version)}/${path.split('/').map(encodeURIComponent).join('/')}`;

const fileLanguage = (path: string): string => {
  if (/\.(?:tsx?|jsx?)$/.test(path)) {
    return /\.jsx?$/.test(path) ? 'javascript' : 'typescript';
  }

  const extension = path.split('.').pop();

  return ({ json: 'json', css: 'css', html: 'html', md: 'markdown' } as Record<string, string>)[extension ?? ''] ?? 'plaintext';
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const markerSeverity = (severity: monaco.MarkerSeverity): EditorDiagnostic['severity'] => {
  switch (severity) {
    case monaco.MarkerSeverity.Error:
      return 'error';
    case monaco.MarkerSeverity.Warning:
      return 'warning';
    case monaco.MarkerSeverity.Info:
      return 'info';
    default:
      return 'hint';
  }
};

const markerSource = (marker: monaco.editor.IMarker): EditorDiagnostic['source'] => {
  if (marker.source === 'exo-footguns' || marker.owner === 'exo-footguns') {
    return 'authoring';
  }

  if (marker.source === 'module' || marker.source === 'compile') {
    return marker.source;
  }

  return 'typescript';
};

const PROJECT_ASSET_TYPES = [
  ...[
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'avif',
    'svg',
    'mp3',
    'ogg',
    'wav',
    'flac',
    'mp4',
    'webm',
    'woff',
    'woff2',
    'ttf',
    'otf',
    'css',
  ].map(extension => `declare module '*.${extension}' { const url: string; export default url; }`),
  "declare module '*?url' { const url: string; export default url; }",
  "declare module '*.json' { const value: any; export default value; }",
].join('\n');

const diagnosticMessage = (message: WorkerDiagnostic['messageText']): string =>
  typeof message === 'string' ? message : [message.messageText, ...(message.next ?? []).map(diagnosticMessage)].join('\n');

const withCompilerDeadline = async <T,>(request: Promise<T>): Promise<T> => {
  let deadline: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('The TypeScript compiler did not respond. Run again to retry.')), 16000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
};

const isEditableFile = (project: PlaygroundProject, path: string): boolean => {
  const file = project.files[path];

  return file?.kind === 'text' && (!file.ownership || file.ownership === 'editable');
};

const subscribeTheme = (onChange: () => void): (() => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return () => observer.disconnect();
};

const editorTheme = (): string => (document.documentElement.getAttribute('data-theme') === 'light' ? 'vs' : 'vs-dark');

const assetType = (path: string): string => {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';

  return (
    ({ json: 'application/json', svg: 'image/svg+xml', css: 'text/css', html: 'text/html', txt: 'text/plain' } as Record<string, string>)[
      extension
    ] ?? 'application/octet-stream'
  );
};

export const ProjectCode = ({
  project,
  activeProjectFile,
  onProjectChange,
  onActiveProjectFileChange,
  onCursorChange,
  onDiagnostic,
  onDirty,
  onRunStatus,
  onUpdateCode,
  selectedVersionId,
  languageService,
  leading,
  menuItems,
  toolbarTarget,
  ref,
  readOnly = false,
  runOnMount = false,
}: ProjectCodeProps): JSX.Element => {
  const theme = useSyncExternalStore(subscribeTheme, editorTheme, () => 'vs-dark');
  const [activeFile, setActiveFile] = useState(activeProjectFile ?? project.activeFile);
  const [openFiles, setOpenFiles] = useState(project.openFiles.length ? project.openFiles : [project.entryPath]);
  const [ready, setReady] = useState(false);
  const [mountedEditor, setMountedEditor] = useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [typesReady, setTypesReady] = useState(false);
  const [typingsError, setTypingsError] = useState<string | null>(null);
  const [typingsRetry, setTypingsRetry] = useState(0);
  const [runError, setRunError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('Copy');
  const [showCompiled, setShowCompiled] = useState(false);
  const [compiledCode, setCompiledCode] = useState<string | null>(null);
  const [assetUrl, setAssetUrl] = useState<string | null>(null);
  const projectRef = useRef(project);
  const callbacksRef = useRef({
    onProjectChange,
    onActiveProjectFileChange,
    onCursorChange,
    onDiagnostic,
    onDirty,
    onRunStatus,
    onUpdateCode,
  });
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef(new Map<string, ProjectModel>());
  const editorDisposablesRef = useRef<monaco.IDisposable[]>([]);
  const outputModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const suppressChangesRef = useRef(false);
  const selectedVersionRef = useRef(selectedVersionId);
  const typingsAppliedRef = useRef<string | null>(null);
  const typingsRequestRef = useRef<Promise<void>>(Promise.resolve());
  const runGenerationRef = useRef(0);
  const lastRunSnapshotRef = useRef<ProjectRunSnapshot | null>(null);
  const dirtyGenerationRef = useRef(0);
  const runRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const autoRunTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const footgunTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const footgunGenerationRef = useRef(0);
  const workerContextRef = useRef<ProjectWorkerContext | null>(null);
  const viewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialRunRef = useRef(false);
  const activeFileRef = useRef(activeFile);
  const showCompiledRef = useRef(false);
  const readOnlyRef = useRef(readOnly);

  useEffect(() => {
    callbacksRef.current = { onProjectChange, onActiveProjectFileChange, onCursorChange, onDiagnostic, onDirty, onRunStatus, onUpdateCode };
    readOnlyRef.current = readOnly;
  });

  const publish = useCallback((next: PlaygroundProject): void => {
    projectRef.current = next;
    callbacksRef.current.onProjectChange?.(next);
  }, []);

  const publishDirty = useCallback((): void => {
    const generation = ++dirtyGenerationRef.current;
    const snapshot = lastRunSnapshotRef.current;

    if (!snapshot) {
      callbacksRef.current.onDirty(true);

      return;
    }

    void sameProjectRunSnapshot(snapshot, projectRef.current).then(
      matches => {
        if (generation === dirtyGenerationRef.current) {
          callbacksRef.current.onDirty(!matches);
        }
      },
      () => {
        if (generation === dirtyGenerationRef.current) {
          callbacksRef.current.onDirty(true);
        }
      },
    );
  }, []);

  const publishDiagnostics = useCallback((): void => {
    if (typingsAppliedRef.current !== selectedVersionRef.current) {
      callbacksRef.current.onDiagnostic([]);

      return;
    }

    workerContextRef.current?.reconcileMarkers();
    const diagnostics: EditorDiagnostic[] = [];

    for (const [path, { model }] of modelsRef.current) {
      for (const marker of monaco.editor.getModelMarkers({ resource: model.uri })) {
        diagnostics.push({
          path,
          source: markerSource(marker),
          code: typeof marker.code === 'object' ? marker.code.value : marker.code,
          message: marker.message,
          severity: markerSeverity(marker.severity),
          startLineNumber: marker.startLineNumber,
          startColumn: marker.startColumn,
          endLineNumber: marker.endLineNumber,
          endColumn: marker.endColumn,
        });
      }
    }

    callbacksRef.current.onDiagnostic(diagnostics);
  }, []);

  const clearRunMarkers = useCallback((): void => {
    for (const { model } of modelsRef.current.values()) {
      monaco.editor.setModelMarkers(model, 'exo-project-run', []);
    }
  }, []);

  const invalidateFootguns = useCallback((): void => {
    footgunGenerationRef.current++;

    for (const timer of footgunTimersRef.current.values()) {
      clearTimeout(timer);
    }

    footgunTimersRef.current.clear();
  }, []);

  const scheduleFootguns = useCallback(
    (path: string): void => {
      clearTimeout(footgunTimersRef.current.get(path));
      const generation = footgunGenerationRef.current;
      footgunTimersRef.current.set(
        path,
        setTimeout(() => {
          footgunTimersRef.current.delete(path);
          const model = modelsRef.current.get(path)?.model;

          if (generation === footgunGenerationRef.current && model && typingsAppliedRef.current === selectedVersionRef.current) {
            void languageService.updateFootgunMarkers(
              model,
              () => generation === footgunGenerationRef.current && typingsAppliedRef.current === selectedVersionRef.current,
            );
          }
        }, 500),
      );
    },
    [languageService],
  );

  const saveView = useCallback((): void => {
    const editor = editorRef.current;
    const path = activeFileRef.current;

    if (!editor || showCompiledRef.current || !projectRef.current.files[path] || editor.getModel() !== modelsRef.current.get(path)?.model) {
      return;
    }

    const view = editor.saveViewState();

    if (view && JSON.stringify(view) !== JSON.stringify(projectRef.current.viewStates[path])) {
      publish({ ...projectRef.current, viewStates: { ...projectRef.current.viewStates, [path]: view } });
    }
  }, [publish]);

  const selectFile = useCallback(
    (path: string, saveCurrent = true): void => {
      if (!projectRef.current.files[path]) {
        return;
      }

      if (saveCurrent) {
        saveView();
      }

      const current = projectRef.current;
      const tabs = current.openFiles.includes(path) ? current.openFiles : [...current.openFiles, path];
      activeFileRef.current = path;
      showCompiledRef.current = false;
      // A model selection can also come from an external project or explorer update.
      /* eslint-disable @eslint-react/set-state-in-effect */
      setActiveFile(path);
      setOpenFiles(tabs);
      setShowCompiled(false);
      /* eslint-enable @eslint-react/set-state-in-effect */
      const editor = editorRef.current;
      const model = modelsRef.current.get(path)?.model;

      if (editor && model) {
        editor.updateOptions({ readOnly: readOnlyRef.current || !isEditableFile(current, path) });
        editor.setModel(model);
        const view = current.viewStates[path];

        if (view && typeof view === 'object') {
          try {
            editor.restoreViewState(view as monaco.editor.ICodeEditorViewState);
          } catch {
            // An imported project may carry view state from a different Monaco version.
          }
        }

        editor.layout();
      }

      if (current.activeFile !== path || current.openFiles !== tabs) {
        publish({ ...projectRef.current, activeFile: path, openFiles: tabs });
        callbacksRef.current.onActiveProjectFileChange?.(path);
      }
    },
    [publish, saveView],
  );

  const synchronizeModels = useCallback((): void => {
    const current = projectRef.current;
    let modelsChanged = false;
    suppressChangesRef.current = true;

    try {
      for (const [path, value] of modelsRef.current) {
        if (current.files[path]?.kind !== 'text') {
          if (editorRef.current?.getModel() === value.model) {
            editorRef.current.setModel(null);
          }

          value.change.dispose();
          clearTimeout(footgunTimersRef.current.get(path));
          footgunTimersRef.current.delete(path);
          value.model.dispose();
          modelsRef.current.delete(path);
          modelsChanged = true;
        }
      }

      for (const [path, file] of Object.entries(current.files)) {
        if (file.kind !== 'text') {
          continue;
        }

        const existing = modelsRef.current.get(path);

        if (existing) {
          if (existing.model.getValue() !== file.content) {
            existing.model.setValue(file.content);
            modelsChanged = true;

            if (isProjectSourcePath(path)) {
              scheduleFootguns(path);
            }
          }

          continue;
        }

        const uri = monaco.Uri.parse(modelUrl(current.id, selectedVersionRef.current, path));
        const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(file.content, fileLanguage(path), uri);
        const change = model.onDidChangeContent(() => {
          if (suppressChangesRef.current || !isEditableFile(projectRef.current, path)) {
            return;
          }

          const currentFile = projectRef.current.files[path];

          if (currentFile?.kind !== 'text') {
            return;
          }

          publish({ ...projectRef.current, files: { ...projectRef.current.files, [path]: { ...currentFile, content: model.getValue() } } });
          // eslint-disable-next-line @eslint-react/set-state-in-effect -- this callback subscribes to external Monaco model edits
          setRunError(null);
          publishDirty();
          callbacksRef.current.onRunStatus?.('idle');
          clearRunMarkers();
          scheduleFootguns(path);
          workerContextRef.current?.schedule();

          if (projectRef.current.preferences.autoRun && !readOnlyRef.current) {
            if (autoRunTimerRef.current) {
              clearTimeout(autoRunTimerRef.current);
            }

            autoRunTimerRef.current = setTimeout(() => void runRef.current(), 800);
          }
        });
        modelsRef.current.set(path, { model, change });
        modelsChanged = true;

        if (isProjectSourcePath(path)) {
          scheduleFootguns(path);
        }
      }
    } finally {
      suppressChangesRef.current = false;
    }

    if (modelsChanged) {
      workerContextRef.current?.schedule();
    }
  }, [clearRunMarkers, publish, publishDirty, scheduleFootguns]);

  useEffect(() => {
    projectRef.current = project;

    if (!ready) {
      return;
    }

    synchronizeModels();
    // Reconcile imports, renames, deletions, and selections made by the file explorer.
    const path = activeProjectFile && project.files[activeProjectFile] ? activeProjectFile : project.activeFile;

    if (
      path !== activeFileRef.current ||
      (!showCompiledRef.current &&
        project.files[path]?.kind === 'text' &&
        editorRef.current?.getModel() !== modelsRef.current.get(path)?.model)
    ) {
      selectFile(path);
    } else if (!showCompiledRef.current) {
      editorRef.current?.updateOptions({ readOnly: readOnlyRef.current || !isEditableFile(project, path) });
    }

    // eslint-disable-next-line @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- reconcile externally opened and removed model tabs
    setOpenFiles(project.openFiles.length ? project.openFiles : [project.entryPath]);
    publishDiagnostics();
    publishDirty();
  }, [activeProjectFile, project, publishDiagnostics, publishDirty, readOnly, ready, selectFile, synchronizeModels]);

  useEffect(() => {
    selectedVersionRef.current = selectedVersionId;
    typingsAppliedRef.current = null;
    languageService.clearTypings();
    let cancelled = false;
    let workerContext: ProjectWorkerContext | null = null;
    const assetTypes: monaco.IDisposable[] = [];
    // Loading and error state describe the external declaration request.
    /* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */
    setTypesReady(false);
    setTypingsError(null);
    /* eslint-enable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */
    const request = languageService.loadTypings(selectedVersionId, selectedVersionRef, typingsAppliedRef, () => {
      if (!cancelled) {
        const root = modelUrl(projectRef.current.id, selectedVersionId, '');

        for (const defaults of [typescriptApi().typescriptDefaults, typescriptApi().javascriptDefaults]) {
          defaults.setCompilerOptions({ ...defaults.getCompilerOptions(), paths: { '@examples/*': [`${root}shared/*`] } });
          assetTypes.push(defaults.addExtraLib(PROJECT_ASSET_TYPES, 'file:///playground-support/assets.d.ts'));
        }

        workerContext = new ProjectWorkerContext({
          api: monaco,
          defaults: { typescript: typescriptApi().typescriptDefaults, javascript: typescriptApi().javascriptDefaults },
          getModels: () => new Map([...modelsRef.current].map(([path, value]) => [path, value.model])),
          onDiagnostics: publishDiagnostics,
        });
        workerContextRef.current = workerContext;
        workerContext.schedule();
        setTypesReady(true);
        publishDiagnostics();

        for (const path of modelsRef.current.keys()) {
          if (isProjectSourcePath(path)) {
            scheduleFootguns(path);
          }
        }
      }
    });
    typingsRequestRef.current = request;
    void request.catch(error => {
      if (!cancelled) {
        setTypingsError(errorMessage(error));
        callbacksRef.current.onDiagnostic([]);
      }
    });

    return () => {
      cancelled = true;
      invalidateFootguns();
      workerContext?.dispose();

      if (workerContextRef.current === workerContext) {
        workerContextRef.current = null;
      }

      selectedVersionRef.current = '';

      for (const disposable of assetTypes) {
        disposable.dispose();
      }

      languageService.clearTypings();

      for (const defaults of [typescriptApi().typescriptDefaults, typescriptApi().javascriptDefaults]) {
        defaults.setCompilerOptions({ ...defaults.getCompilerOptions(), paths: {} });
      }
    };
  }, [invalidateFootguns, languageService, publishDiagnostics, scheduleFootguns, selectedVersionId, typingsRetry]);

  const triggerRefresh = useCallback(async (): Promise<void> => {
    if (readOnlyRef.current || !editorRef.current) {
      return;
    }

    const generation = ++runGenerationRef.current;
    const current = projectRef.current;
    const modelVersions = new Map([...modelsRef.current].map(([path, value]) => [path, value.model.getVersionId()]));
    const snapshot = Object.entries(current.files)
      .filter(([, file]) => file.kind === 'text')
      .map(([path, file]) => ({ path, source: file.kind === 'text' ? file.content : '' }));

    const matchesCurrentInputs = async (): Promise<boolean> => {
      let latest: PlaygroundProject;

      do {
        latest = projectRef.current;

        if (!(await sameProjectRunSnapshot(current, latest))) {
          return false;
        }
      } while (
        generation === runGenerationRef.current &&
        (latest.files !== projectRef.current.files || latest.entryPath !== projectRef.current.entryPath)
      );

      return (
        modelsRef.current.size === modelVersions.size &&
        [...modelVersions].every(([path, version]) => modelsRef.current.get(path)?.model.getVersionId() === version)
      );
    };

    setRunError(null);
    clearRunMarkers();
    callbacksRef.current.onRunStatus?.('compiling');
    let classicCompiler: monaco.editor.MonacoWebWorker<ProjectTypeScriptWorker> | null = null;
    let classicProxy: Promise<ProjectTypeScriptWorker> | null = null;

    try {
      await typingsRequestRef.current;

      if (generation !== runGenerationRef.current || selectedVersionRef.current !== selectedVersionId) {
        return;
      }

      if (!(await matchesCurrentInputs())) {
        throw new Error('Files changed during compilation. Run again to apply the latest edits.');
      }

      if (
        snapshot.some(file => /\.[jt]sx$/.test(file.path)) &&
        !Object.hasOwn(typescriptApi().typescriptDefaults.getExtraLibs(), 'file:///node_modules/@codexo/exojs/jsx-runtime.d.ts')
      ) {
        throw new Error(
          `ExoJS ${selectedVersionRef.current} does not provide the native JSX runtime. Choose an engine version with JSX support.`,
        );
      }

      const models = [...modelsRef.current]
        .filter(([path]) => isProjectSourcePath(path) || path.endsWith('.d.ts'))
        .map(([, value]) => value.model);
      const factory = await withCompilerDeadline(typescriptApi().getTypeScriptWorker());
      const worker = await withCompilerDeadline(factory(...models.map(model => model.uri)));
      const sourceClient = async (path: string): Promise<ProjectTypeScriptWorker> =>
        ProjectWorkerContext.isWorkerPath(path) ? workerContextRef.current!.getClient(path) : worker;
      workerContextRef.current?.schedule();
      const syntax = await withCompilerDeadline(
        Promise.all(
          snapshot
            .filter(file => isProjectSourcePath(file.path))
            .map(async file => {
              const client = await sourceClient(file.path);

              return {
                path: file.path,
                diagnostics: await client.getSyntacticDiagnostics(modelsRef.current.get(file.path)!.model.uri.toString()),
              };
            }),
        ),
      );
      const invalid = syntax.find(file => file.diagnostics.some(diagnostic => diagnostic.category === 1));

      if (invalid) {
        const diagnostic = invalid.diagnostics.find(item => item.category === 1)!;

        throw new PlaygroundCompileError(invalid.path, diagnosticMessage(diagnostic.messageText), 'compile', {
          start: diagnostic.start ?? 0,
          length: diagnostic.length ?? 1,
        });
      }

      const assets = Object.fromEntries(
        Object.entries(current.files).flatMap(([path, file]) => {
          if (file.kind === 'asset') {
            return [[path, file.blob] as const];
          }

          return !isProjectSourcePath(path) && !path.endsWith('.d.ts')
            ? [[path, new Blob([file.content], { type: assetType(path) })] as const]
            : [];
        }),
      );
      const emitted = new Map<string, string>();
      const executionProject = await withCompilerDeadline(
        compileProjectSources(
          current.entryPath,
          snapshot,
          assets,
          async file => {
            if (file.path.endsWith('.js')) {
              emitted.set(file.path, file.source);

              return file.source;
            }

            const client = await sourceClient(file.path);
            const output = await client.getEmitOutput(modelsRef.current.get(file.path)!.model.uri.toString());
            const code = output.outputFiles.find(file => file.name.endsWith('.js'))?.text ?? null;

            if (code !== null) {
              emitted.set(file.path, code);
            }

            return code;
          },
          current.origin ? buildPublicUrl('examples/') : undefined,
          async file => {
            if (!classicProxy) {
              const defaults = typescriptApi().typescriptDefaults;
              classicCompiler = monaco.createWebWorker<ProjectTypeScriptWorker>({
                moduleId: 'vs/language/typescript/tsWorker',
                label: 'typescript',
                keepIdleModels: true,
                createData: {
                  compilerOptions: ProjectWorkerContext.compilerOptions({
                    ...defaults.getCompilerOptions(),
                    module: typescriptApi().ModuleKind.CommonJS,
                    outDir: 'file:///playground-worker-output/',
                  }),
                  extraLibs: defaults.getExtraLibs(),
                  inlayHintsOptions: {},
                },
              });
              classicProxy = classicCompiler.withSyncedResources(models.map(model => model.uri));
            }

            const client = await classicProxy;
            const uri = modelsRef.current.get(file.path)!.model.uri.toString();
            const diagnostics = await client.getSemanticDiagnostics(uri);
            const unsupported = diagnostics.find(diagnostic => [1378, 1343].includes(diagnostic.code));

            if (unsupported) {
              throw new PlaygroundCompileError(file.path, diagnosticMessage(unsupported.messageText), 'compile', {
                start: unsupported.start ?? 0,
                length: unsupported.length ?? 1,
              });
            }

            const output = await client.getEmitOutput(uri);

            return output.outputFiles.find(file => file.name.endsWith('.js'))?.text ?? null;
          },
        ),
      );

      if (generation !== runGenerationRef.current || selectedVersionRef.current !== selectedVersionId) {
        return;
      }

      if (!(await matchesCurrentInputs())) {
        throw new Error('Files changed during compilation. Run again to apply the latest edits.');
      }

      if (generation !== runGenerationRef.current || selectedVersionRef.current !== selectedVersionId) {
        return;
      }

      lastRunSnapshotRef.current = current;
      dirtyGenerationRef.current++;
      const entry = snapshot.find(file => file.path === current.entryPath)!;
      const executionCode = emitted.get(current.entryPath)!;
      setCompiledCode(executionCode);
      outputModelRef.current?.setValue(executionCode);
      callbacksRef.current.onRunStatus?.('running');
      callbacksRef.current.onUpdateCode({ code: entry.source, executionCode, executionProject });
      callbacksRef.current.onDirty(false);
    } catch (error) {
      if (generation === runGenerationRef.current && selectedVersionRef.current) {
        setRunError(errorMessage(error));
        callbacksRef.current.onRunStatus?.('error');
        const path = error instanceof PlaygroundCompileError ? error.path : current.entryPath;
        const source = error instanceof PlaygroundCompileError ? error.source : 'compile';
        const model = modelsRef.current.get(path)?.model;

        if (model) {
          const range = error instanceof PlaygroundCompileError ? error.range : undefined;
          const start = model.getPositionAt(range?.start ?? 0);
          const end = model.getPositionAt(range ? range.start + Math.max(1, range.length) : Math.max(1, model.getLineMaxColumn(1) - 1));
          monaco.editor.setModelMarkers(model, 'exo-project-run', [
            {
              severity: monaco.MarkerSeverity.Error,
              code: source === 'module' ? 'PROJECT_MODULE' : 'PROJECT_COMPILE',
              source,
              message: errorMessage(error),
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
          ]);
        }
      }
    } finally {
      (classicCompiler as monaco.editor.MonacoWebWorker<ProjectTypeScriptWorker> | null)?.dispose();
    }
  }, [clearRunMarkers, selectedVersionId]);

  useEffect(() => {
    runRef.current = triggerRefresh;
  }, [triggerRefresh]);

  useEffect(() => {
    if (runOnMount && ready && typesReady && !initialRunRef.current) {
      initialRunRef.current = true;
      void triggerRefresh();
    }
  }, [ready, runOnMount, triggerRefresh, typesReady]);

  useEffect(
    () => () => {
      runGenerationRef.current++;
      dirtyGenerationRef.current++;
      invalidateFootguns();
      workerContextRef.current?.dispose();
      workerContextRef.current = null;
      clearTimeout(autoRunTimerRef.current ?? undefined);
      clearTimeout(viewTimerRef.current ?? undefined);

      for (const disposable of editorDisposablesRef.current) {
        disposable.dispose();
      }

      for (const value of modelsRef.current.values()) {
        value.change.dispose();
        value.model.dispose();
      }

      modelsRef.current.clear();
      outputModelRef.current?.dispose();
    },
    [invalidateFootguns],
  );

  const onMount: OnMount = editor => {
    editorRef.current = editor;
    setMountedEditor(editor);
    window.monaco = monaco;
    synchronizeModels();
    selectFile(activeProjectFile ?? projectRef.current.activeFile, false);
    setReady(true);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => void runRef.current());
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveView());

    const scheduleView = (): void => {
      clearTimeout(viewTimerRef.current ?? undefined);
      viewTimerRef.current = setTimeout(saveView, 250);
    };

    editorDisposablesRef.current.push(
      editor.onDidChangeCursorSelection(event => {
        const position = event.selection.getPosition();
        callbacksRef.current.onCursorChange({
          lineNumber: position.lineNumber,
          column: position.column,
          selectionLength: editor.getModel()?.getValueInRange(event.selection).length ?? 0,
        });
        scheduleView();
      }),
      editor.onDidScrollChange(scheduleView),
      editor.onDidBlurEditorWidget(saveView),
      monaco.editor.onDidChangeMarkers(resources => {
        if (resources.some(uri => [...modelsRef.current.values()].some(value => value.model.uri.toString() === uri.toString()))) {
          publishDiagnostics();
        }
      }),
    );
  };

  useImperativeHandle(
    ref,
    () => ({
      triggerRefresh(): void {
        void triggerRefresh();
      },
      openFile(path: string): void {
        selectFile(path);
      },
      jumpToLine(lineNumber: number, column = 1, path?: string): void {
        if (path) {
          selectFile(path);
        }

        editorRef.current?.revealLineInCenter(lineNumber);
        editorRef.current?.setPosition({ lineNumber, column });
        editorRef.current?.focus();
      },
    }),
    [selectFile, triggerRefresh],
  );

  const closeFile = (path: string): void => {
    const current = projectRef.current;
    const tabs = current.openFiles.filter(file => file !== path);

    if (tabs.length === 0) {
      return;
    }

    saveView();
    publish({ ...projectRef.current, openFiles: tabs });
    setOpenFiles(tabs);

    if (activeFileRef.current === path) {
      selectFile(tabs[tabs.length - 1]);
    }
  };

  const openCompiled = (): void => {
    if (compiledCode === null || !editorRef.current) {
      return;
    }

    saveView();
    outputModelRef.current ??= monaco.editor.createModel(
      compiledCode,
      'javascript',
      monaco.Uri.parse(`file:///project-output/${project.id}/entry.js?compiled-output`),
    );
    editorRef.current.updateOptions({ readOnly: true });
    editorRef.current.setModel(outputModelRef.current);
    showCompiledRef.current = true;
    setShowCompiled(true);
  };

  const active = project.files[activeFile];
  const entryFile = project.files[project.entryPath];

  useEffect(() => {
    if (active?.kind !== 'asset') {
      return;
    }

    const url = URL.createObjectURL(active.blob);
    // eslint-disable-next-line @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect -- URL lifetime follows the selected Blob
    setAssetUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [active]);

  const controls = (
    <div className={css(styles, 'menu-anchor')}>
      <button
        type="button"
        className={css(styles, 'action-button')}
        data-action="refresh"
        disabled={!ready || readOnly}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        onClick={() => void triggerRefresh()}
      >
        Run
      </button>
      <button
        type="button"
        className={css(styles, 'action-button')}
        aria-pressed={Boolean(project.preferences.autoRun)}
        disabled={readOnly}
        onClick={() =>
          publish({
            ...projectRef.current,
            preferences: { ...projectRef.current.preferences, autoRun: !projectRef.current.preferences.autoRun },
          })
        }
      >
        Auto-run: {project.preferences.autoRun ? 'On' : 'Off'}
      </button>
      {menuItems}
    </div>
  );

  return (
    <section className={css(styles, 'root')} data-editor-root data-project-editor aria-label={`Code editor for ${project.name}`}>
      {toolbarTarget ? (
        createPortal(controls, toolbarTarget)
      ) : (
        <Toolbar title="Code" leading={leading}>
          {controls}
        </Toolbar>
      )}
      <div className={css(styles, 'editor-shell')} data-editor-shell>
        <div className={css(styles, 'project-file-toolbar')}>
          <div className={css(styles, 'file-tabs')} role="tablist" aria-label="Project files">
            {openFiles
              .filter(path => project.files[path])
              .map(path => (
                <div className={css(styles, 'project-tab')} key={path} role="presentation">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!showCompiled && activeFile === path}
                    tabIndex={!showCompiled && activeFile === path ? 0 : -1}
                    title={path}
                    onClick={() => selectFile(path)}
                    onKeyDown={event => {
                      const tabs = openFiles.filter(path => project.files[path]);
                      const index = tabs.indexOf(path);
                      let next = -1;

                      switch (event.key) {
                        case 'ArrowRight':
                          next = (index + 1) % tabs.length;
                          break;
                        case 'ArrowLeft':
                          next = (index + tabs.length - 1) % tabs.length;
                          break;
                        case 'Home':
                          next = 0;
                          break;
                        case 'End':
                          next = tabs.length - 1;
                          break;
                      }

                      if (next >= 0) {
                        event.preventDefault();
                        selectFile(tabs[next]);
                        const tab = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[
                          next
                        ];
                        tab?.focus();
                      }
                    }}
                  >
                    {path.split('/').pop()}
                    {path === project.entryPath && <span>Entry</span>}
                  </button>
                  <button
                    type="button"
                    className={css(styles, 'close-tab')}
                    aria-label={`Close ${path}`}
                    disabled={openFiles.length <= 1}
                    onClick={() => closeFile(path)}
                  >
                    ×
                  </button>
                </div>
              ))}
            {showCompiled && (
              <button type="button" role="tab" aria-selected="true" onClick={openCompiled}>
                Compiled JavaScript <span>Read only</span>
              </button>
            )}
          </div>
          <div className={css(styles, 'project-file-actions')}>
            {ready && !readOnly && !showCompiled && isEditableFile(project, activeFile) && (
              <AssetIntelligence api={monaco} editor={mountedEditor} project={project} />
            )}
            <button
              type="button"
              className={css(styles, 'action-button')}
              disabled={active?.kind !== 'text'}
              onClick={() => {
                void navigator.clipboard.writeText(editorRef.current?.getValue() ?? '').then(
                  () => setCopyStatus('Copied'),
                  () => setCopyStatus('Copy unavailable'),
                );
              }}
            >
              {copyStatus}
            </button>
            <button
              type="button"
              className={css(styles, 'action-button')}
              disabled={showCompiled || readOnly || !isEditableFile(project, activeFile)}
              onClick={() => void editorRef.current?.getAction('editor.action.formatDocument')?.run()}
            >
              Format
            </button>
            <button type="button" className={css(styles, 'action-button')} disabled={compiledCode === null} onClick={openCompiled}>
              JavaScript
            </button>
          </div>
        </div>
        {!typesReady && !typingsError && (
          <p role="status" data-typings-status="loading" className={css(styles, 'file-status')}>
            Loading editor types...
          </p>
        )}
        {typingsError && (
          <div role="status" data-typings-status="error" className={css(styles, 'file-status')}>
            <p>Editor types could not be fully loaded. {typingsError}</p>
            <button type="button" onClick={() => setTypingsRetry(value => value + 1)}>
              Retry editor types
            </button>
          </div>
        )}
        {runError && (
          <p role="alert" className={css(styles, 'file-status')}>
            {runError}
          </p>
        )}
        {active?.kind === 'asset' && !showCompiled && (
          <div className={css(styles, 'asset-preview')}>
            <h3>{activeFile}</h3>
            <p>
              {active.blob.type || 'Binary file'} · {active.blob.size.toLocaleString()} bytes
            </p>
            {assetUrl && active.blob.type.startsWith('image/') && <img src={assetUrl} alt={`Preview of ${activeFile}`} />}
            {assetUrl && active.blob.type.startsWith('audio/') && <audio src={assetUrl} controls aria-label={`Preview of ${activeFile}`} />}
            <p>
              Import this asset from a source file, or use <code>new URL('./relative/path', import.meta.url)</code>.
            </p>
          </div>
        )}
        <div className={css(styles, 'editor-host')} data-editor-host hidden={active?.kind === 'asset' && !showCompiled}>
          <MonacoReactEditor
            beforeMount={languageService.initialize}
            onMount={onMount}
            path={modelUrl(project.id, selectedVersionId, project.entryPath)}
            defaultValue={entryFile?.kind === 'text' ? entryFile.content : ''}
            defaultLanguage={fileLanguage(project.entryPath)}
            height="100%"
            loading={null}
            keepCurrentModel
            saveViewState={false}
            theme={theme}
            options={{
              automaticLayout: true,
              fixedOverflowWidgets: true,
              fontFamily: '"JetBrains Mono", Consolas, monospace',
              fontSize: 14,
              lineHeight: 21,
              tabSize: 2,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              occurrencesHighlight: 'off',
              renderValidationDecorations: 'on',
            }}
          />
        </div>
      </div>
    </section>
  );
};
