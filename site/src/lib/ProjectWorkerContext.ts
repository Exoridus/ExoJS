import type * as monaco from 'monaco-editor';

interface WorkerDiagnostic {
  start?: number;
  length?: number;
  category: number;
  code: number;
  messageText: string | { messageText: string; next?: WorkerDiagnostic['messageText'][] };
}

interface WorkerClient {
  getEmitOutput(uri: string): Promise<{ outputFiles: Array<{ name: string; text: string }> }>;
  getSyntacticDiagnostics(uri: string): Promise<WorkerDiagnostic[]>;
  getSemanticDiagnostics(uri: string): Promise<WorkerDiagnostic[]>;
}

interface WorkerDefaults {
  getCompilerOptions(): Record<string, unknown>;
  getExtraLibs(): Record<string, unknown>;
}

interface ContextOptions {
  api: Pick<typeof monaco, 'createWebWorker' | 'MarkerSeverity'> & {
    editor: Pick<typeof monaco.editor, 'getModelMarkers' | 'setModelMarkers'>;
  };
  defaults: { typescript: WorkerDefaults; javascript: WorkerDefaults };
  getModels(): ReadonlyMap<string, monaco.editor.ITextModel>;
  onDiagnostics(): void;
}

const OWNER = 'exo-worker-types';
const diagnosticMessage = (message: WorkerDiagnostic['messageText']): string =>
  typeof message === 'string' ? message : [message.messageText, ...(message.next ?? []).map(diagnosticMessage)].join('\n');

/** Owns dedicated Worker diagnostics without changing the Window language service. */
export class ProjectWorkerContext {
  private readonly options: ContextOptions;
  private readonly settings: Record<
    'typescript' | 'javascript',
    { compilerOptions: Record<string, unknown>; extraLibs: Record<string, unknown> }
  >;
  private readonly workers = new Map<'typescript' | 'javascript', monaco.editor.MonacoWebWorker<WorkerClient>>();
  private readonly pending = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private disposed = false;

  public constructor(options: ContextOptions) {
    this.options = options;
    this.settings = {
      typescript: {
        compilerOptions: ProjectWorkerContext.compilerOptions(options.defaults.typescript.getCompilerOptions()),
        extraLibs: { ...options.defaults.typescript.getExtraLibs() },
      },
      javascript: {
        compilerOptions: ProjectWorkerContext.compilerOptions(options.defaults.javascript.getCompilerOptions()),
        extraLibs: { ...options.defaults.javascript.getExtraLibs() },
      },
    };
  }

  public static isWorkerPath(path: string): boolean {
    return /\.worker\.(?:ts|js)$/.test(path);
  }

  public static compilerOptions(options: Record<string, unknown>): Record<string, unknown> {
    return {
      ...options,
      lib: ['lib.esnext.d.ts', 'lib.webworker.d.ts', 'lib.webworker.iterable.d.ts'],
      // Project files execute as modules or separate worker wrappers, never shared scripts.
      moduleDetection: 3,
    };
  }

  public async getClient(path: string): Promise<WorkerClient> {
    if (this.disposed) {
      throw new Error('The Worker typing context has been retired.');
    }

    const language = path.endsWith('.js') ? 'javascript' : 'typescript';
    let worker = this.workers.get(language);

    if (!worker) {
      worker = this.options.api.createWebWorker<WorkerClient>({
        moduleId: 'vs/language/typescript/tsWorker',
        label: language,
        keepIdleModels: true,
        createData: { ...this.settings[language], inlayHintsOptions: {} },
      });
      this.workers.set(language, worker);
    }

    return worker.withSyncedResources(
      [...this.options.getModels()].filter(([file]) => /\.[jt]sx?$/.test(file)).map(([, model]) => model.uri),
    );
  }

  public reconcileMarkers(): void {
    if (this.disposed) {
      return;
    }

    for (const [path, model] of this.options.getModels()) {
      if (!ProjectWorkerContext.isWorkerPath(path) || model.isDisposed()) {
        continue;
      }

      const owner = model.getLanguageId();

      // Monaco's built-in adapter owns this language marker channel. These files
      // use the independent Worker program below; other models keep that adapter.
      if (this.options.api.editor.getModelMarkers({ resource: model.uri, owner }).length) {
        this.options.api.editor.setModelMarkers(model, owner, []);
      }
    }
  }

  public schedule(): void {
    if (this.disposed) {
      return;
    }

    this.generation++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 250);
  }

  public async refresh(): Promise<void> {
    if (this.disposed) {
      return;
    }

    clearTimeout(this.timer);
    const generation = ++this.generation;
    const models = this.options.getModels();
    const targets = [...models].filter(([path]) => ProjectWorkerContext.isWorkerPath(path));
    const versions = new Map([...models].map(([path, model]) => [path, { model, version: model.getVersionId() }]));

    const isCurrent = (): boolean => {
      const current = this.options.getModels();

      return (
        !this.disposed &&
        generation === this.generation &&
        current.size === versions.size &&
        [...versions].every(([path, value]) => current.get(path) === value.model && value.model.getVersionId() === value.version)
      );
    };

    this.reconcileMarkers();

    if (!targets.length) {
      this.disposeWorkers();

      return;
    }

    let deadline: ReturnType<typeof setTimeout> | undefined;
    let cancel = (): void => undefined;

    try {
      const results = await Promise.race([
        Promise.all(
          targets.map(async ([path, model]) => {
            const client = await this.getClient(path);
            const uri = model.uri.toString();
            const diagnostics = await Promise.all([client.getSyntacticDiagnostics(uri), client.getSemanticDiagnostics(uri)]);

            return { model, diagnostics: diagnostics.flat() };
          }),
        ),
        new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('The Worker type checker did not respond. Edit or run again to retry.')), 16000);
          cancel = () => reject(new Error('The Worker typing context has been retired.'));
          this.pending.add(cancel);
        }),
      ]);

      if (!isCurrent()) {
        return;
      }

      for (const { model, diagnostics } of results) {
        this.options.api.editor.setModelMarkers(
          model,
          OWNER,
          diagnostics.map(diagnostic => {
            const start = model.getPositionAt(diagnostic.start ?? 0);
            const end = model.getPositionAt((diagnostic.start ?? 0) + Math.max(1, diagnostic.length ?? 1));

            return {
              code: String(diagnostic.code),
              source: 'typescript',
              severity: diagnostic.category === 1 ? this.options.api.MarkerSeverity.Error : this.options.api.MarkerSeverity.Warning,
              message: diagnosticMessage(diagnostic.messageText),
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            };
          }),
        );
      }
    } catch (error) {
      if (!isCurrent()) {
        return;
      }

      this.disposeWorkers();

      for (const [, model] of targets) {
        this.options.api.editor.setModelMarkers(model, OWNER, [
          {
            code: 'WORKER_TYPES_UNAVAILABLE',
            source: 'typescript',
            severity: this.options.api.MarkerSeverity.Warning,
            message: error instanceof Error ? error.message : String(error),
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 2,
          },
        ]);
      }
    } finally {
      clearTimeout(deadline);
      this.pending.delete(cancel);

      if (isCurrent()) {
        this.options.onDiagnostics();
      }
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }

    this.disposed = true;
    this.generation++;
    clearTimeout(this.timer);

    for (const cancel of this.pending) {
      cancel();
    }

    this.pending.clear();
    this.disposeWorkers();

    for (const [path, model] of this.options.getModels()) {
      if (ProjectWorkerContext.isWorkerPath(path) && !model.isDisposed()) {
        this.options.api.editor.setModelMarkers(model, OWNER, []);
      }
    }
  }

  private disposeWorkers(): void {
    for (const worker of this.workers.values()) {
      worker.dispose();
    }

    this.workers.clear();
  }
}
