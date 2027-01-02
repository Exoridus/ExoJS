import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, type FSWatcher, watch as watchFileSystem } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { type ExoProjectConfig, resolveAssetConfig, type ResolvedAssetsConfig } from './assetConfig.js';
import { type AssetDiscovery, discoverAssets, type DiscoveredAsset, isInsideAssetDirectory, nativeAssetImports } from './assetDiscovery.js';
import { isDeclarationOutput } from './assetImports/assetImportModule.js';
import type { AssetImportFormat } from './assetImports/contract.js';
import {
  type AssetDefinitionsReport,
  generateProjectAssetDefinitions,
  writeAssetFileIfChanged,
} from './assetImports/projectAssetDefinitions.js';
import { type AssetPackBuildOptions, type AssetPackBuildResult, type AssetPackInput, writeAssetPack } from './assetPack.js';
import {
  type AssetAnalysisReport,
  type AssetProcessor,
  jsonAssetProcessor,
  Ktx2AssetProcessor,
  type ProcessedAsset,
} from './assetProcessors.js';
import { FbxAssetProcessor } from './FbxAssetProcessor.js';
import { GltfAssetProcessor } from './GltfAssetProcessor.js';

/** Changing these contracts invalidates only cook-cache metadata, not content-addressed output blobs. */
const PIPELINE_VERSION = 1;

export interface AssetPipelineOptions {
  readonly projectRoot?: string;
  readonly target?: string;
  /** Additional/overriding format definitions. No browser runtime is imported by the pipeline. */
  readonly formats?: readonly AssetImportFormat[];
  readonly processors?: readonly AssetProcessor[];
  /** Keys/nonces/trust remain outside public JSON configuration and reports. */
  readonly packOptions?: AssetPackBuildOptions;
}

export interface AssetCookDetails {
  readonly key: string;
  readonly sourceBytes: number;
  readonly byteLength: number;
  readonly cacheHit: boolean;
  readonly durationMs: number;
  readonly analysis?: AssetAnalysisReport;
}
export interface CookedAsset extends AssetPackInput {
  readonly details: AssetCookDetails;
  readonly file: string;
  readonly group: string;
  readonly sourceHash: string;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly cacheKey: string;
}

export interface AssetCookReport {
  readonly assets: readonly CookedAsset[];
  readonly discovery: AssetDiscovery;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly sourceBytes: number;
  readonly cookedBytes: number;
  readonly durationMs: number;
}

/** Deployment metadata is separate from each self-contained container's embedded index. */
export interface AssetDeploymentManifest {
  readonly format: 'exojs-content';
  readonly version: 1;
  readonly target: string;
  readonly packs: ReadonlyArray<{
    readonly name: string;
    readonly path: string;
    /** SHA-256 of every physical byte, including the header and signature envelope. */
    readonly fileHash: string;
    /** SHA-256 of the embedded logical index; distinct from the artifact's physical identity. */
    readonly indexHash: string;
    readonly byteLength: number;
    readonly optional: boolean;
    readonly dependencies: readonly string[];
  }>;
}

export interface AssetPipelineBuildReport {
  readonly details: readonly AssetCookDetails[];
  readonly manifest: AssetDeploymentManifest;
  readonly manifestPath: string;
  readonly packs: readonly AssetPackBuildResult[];
  readonly assets: number;
  readonly sourceBytes: number;
  readonly cookedBytes: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly durationMs: number;
}

export interface AssetPipelineWatchOptions {
  readonly task?: 'types' | 'pack';
  readonly debounceMs?: number;
  readonly signal?: AbortSignal;
  readonly onResult?: (report: AssetDefinitionsReport | AssetPipelineBuildReport) => void;
  readonly onError?: (error: unknown) => void;
}

export interface AssetPipelineWatcher {
  /** Serializes with an active pass; a burst schedules at most one subsequent pass. */
  regenerate(): Promise<void>;
  close(this: void): void;
}

interface CookMetadata {
  readonly analysis?: AssetAnalysisReport;
  readonly version: 1;
  readonly cacheKey: string;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly format: string;
  readonly type: string;
  readonly options?: unknown;
}

const stableJson = (value: unknown): string => {
  const seen = new Set<object>();

  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') {
      return item;
    }

    if (typeof item === 'number' && Number.isFinite(item)) {
      return item;
    }

    if (typeof item !== 'object') {
      throw new TypeError('Asset processing options must contain only finite JSON values.');
    }

    if (seen.has(item)) {
      throw new TypeError('Asset processing options contain a cycle.');
    }

    seen.add(item);

    const output: unknown = Array.isArray(item)
      ? item.map(normalize)
      : Object.fromEntries(
          Object.keys(item)
            .sort()
            .map(key => [key, normalize((item as Record<string, unknown>)[key])]),
        );

    seen.delete(item);

    return output;
  };

  return JSON.stringify(normalize(value));
};

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const abort = (signal?: AbortSignal): void => signal?.throwIfAborted();

const hashFile = async (path: string, signal?: AbortSignal): Promise<string> => {
  const digest = createHash('sha256');

  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024, ...(signal === undefined ? {} : { signal }) })) {
    digest.update(chunk as Buffer);
  }

  return digest.digest('hex');
};

const mapBounded = async <T, R>(values: readonly T[], concurrency: number, map: (value: T, index: number) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(values.length);
  const state: { next: number; failure?: unknown; failed: boolean } = { next: 0, failed: false };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      while (!state.failed) {
        const index = state.next++;

        if (index >= values.length) {
          return;
        }

        try {
          results[index] = await map(values[index] as T, index);
        } catch (error: unknown) {
          state.failure = error;
          state.failed = true;
        }
      }
    }),
  );

  if (state.failed) {
    throw state.failure;
  }

  return results;
};

/**
 * One project's discovery, definitions, cooking and packaging. It owns no
 * runtime resources and imports no application-bound asset classes.
 */
export class AssetPipeline {
  public readonly config: ResolvedAssetsConfig;
  public readonly formats: readonly AssetImportFormat[];
  private readonly _processors = new Map<string, AssetProcessor>();
  private readonly _packOptions: AssetPackBuildOptions;
  private _temporary: Promise<string> | undefined;
  private _closed = false;
  private readonly _watchers = new Set<AssetPipelineWatcher>();
  private readonly _active = new Set<Promise<unknown>>();

  public constructor(config: ExoProjectConfig, options: AssetPipelineOptions = {}) {
    this.config = resolveAssetConfig(config, options.projectRoot, options.target);
    const configured = options.formats ?? [];

    this.formats = [
      ...nativeAssetImports.filter(
        format =>
          !configured.some(custom => custom.id === format.id || custom.extensions.some(extension => format.extensions.includes(extension))),
      ),
      ...configured,
    ];
    this._packOptions = options.packOptions ?? {};

    for (const processor of [
      jsonAssetProcessor,
      new Ktx2AssetProcessor(),
      new GltfAssetProcessor(),
      new FbxAssetProcessor({ projectRoot: this.config.projectRoot }),
      ...(options.processors ?? []),
    ]) {
      if (processor.id === '' || processor.id === 'copy' || processor.version === '') {
        throw new TypeError('A custom processor needs a non-empty id other than copy and an explicit version.');
      }

      this._processors.set(processor.id, processor);
    }
  }

  public discover(): AssetDiscovery {
    this._assertOpen();

    return discoverAssets(this.config, this.formats);
  }

  public generateTypes(options: { readonly check?: boolean } = {}): AssetDefinitionsReport {
    return generateProjectAssetDefinitions(this.config, this.discover(), options.check);
  }

  public cook(options: { readonly signal?: AbortSignal } = {}): Promise<AssetCookReport> {
    this._assertOpen();

    return this._track(this._cook(options));
  }

  private async _cook(options: { readonly signal?: AbortSignal }): Promise<AssetCookReport> {
    const started = performance.now();
    const discovery = this.discover();
    const { signal } = options;

    abort(signal);

    const hashes = await mapBounded(
      discovery.assets,
      this.config.concurrency,
      async asset => [asset.key, await hashFile(asset.file, signal)] as const,
    );
    const sourceHashes = new Map(hashes);
    const sourceFiles = new Map(discovery.assets.map(asset => [asset.key, asset.file]));
    const cacheRoot = this.config.cache === false ? await this._temporaryDirectory() : this.config.cache;

    await mkdir(join(cacheRoot, 'blobs'), { recursive: true });
    await mkdir(join(cacheRoot, 'recipes'), { recursive: true });

    let cacheHits = 0;
    let cacheMisses = 0;

    const assets = await mapBounded(discovery.assets, this.config.concurrency, async asset => {
      abort(signal);

      const assetStarted = performance.now();
      const processor = asset.processor === 'copy' ? undefined : this._processors.get(asset.processor);

      if (asset.processor !== 'copy' && processor === undefined) {
        throw new Error(`Unknown asset processor "${asset.processor}" for "${asset.key}".`);
      }

      const sourceHash = sourceHashes.get(asset.key);

      if (sourceHash === undefined) {
        throw new Error(`Missing source hash for "${asset.key}".`);
      }

      const cacheKey = hash(
        stableJson({
          pipeline: PIPELINE_VERSION,
          key: asset.key,
          source: sourceHash,
          dependencies: asset.dependencies.map(key => [key, sourceHashes.get(key) ?? null]),
          processor: processor?.id ?? 'copy',
          version: processor?.version ?? '1',
          tool: (await processor?.identity?.(asset.options, asset.format)) ?? '',
          format: asset.format,
          type: asset.type,
          options: asset.options,
        }),
      );
      const recipePath = join(cacheRoot, 'recipes', `${cacheKey}.json`);
      let metadata: CookMetadata | undefined;

      if (this.config.cache !== false) {
        metadata = await this._cached(recipePath, cacheRoot, cacheKey, signal);
      }

      if (metadata?.type !== asset.type) {
        metadata = undefined;
      }

      const cacheHit = metadata !== undefined;

      if (metadata !== undefined) {
        cacheHits++;
      } else {
        cacheMisses++;
        metadata = await this._process(asset, processor, sourceHash, sourceHashes, sourceFiles, cacheRoot, cacheKey, signal);
        await this._atomicJson(recipePath, metadata);
      }

      return {
        details: {
          key: asset.key,
          sourceBytes: asset.sourceBytes,
          byteLength: metadata.byteLength,
          cacheHit,
          durationMs: performance.now() - assetStarted,
          ...(metadata.analysis === undefined ? {} : { analysis: metadata.analysis }),
        },
        key: asset.key,
        type: metadata.type,
        format: metadata.format,
        file: join(cacheRoot, 'blobs', `${metadata.contentHash}.bin`),
        dependencies: asset.dependencies,
        compression: asset.compression,
        ...(asset.encrypt === undefined ? {} : { encrypt: asset.encrypt }),
        ...(metadata.options === undefined ? {} : { options: metadata.options }),
        group: asset.group,
        sourceHash,
        contentHash: metadata.contentHash,
        byteLength: metadata.byteLength,
        cacheKey,
      } satisfies CookedAsset;
    });

    const cookedBytes = assets.reduce((total, asset) => total + asset.byteLength, 0);
    const totals = {
      cookedBytes,
      estimatedGpuBytes: assets.reduce((sum, a) => sum + (a.details.analysis?.cooked.estimatedGpuBytes ?? 0), 0),
      triangles: assets.reduce((sum, a) => sum + (a.details.analysis?.cooked.triangles ?? 0), 0),
    };

    for (const key of ['cookedBytes', 'estimatedGpuBytes', 'triangles'] as const) {
      const limit = this.config.budgets[key];

      if (limit !== undefined && totals[key] > limit) {
        throw new Error(`Asset budget exceeded for ${key}: ${totals[key]} > ${limit} (target ${this.config.target}).`);
      }
    }

    return {
      assets,
      discovery,
      cacheHits,
      cacheMisses,
      sourceBytes: discovery.assets.reduce((total, asset) => total + asset.sourceBytes, 0),
      cookedBytes,
      durationMs: performance.now() - started,
    };
  }

  /** Publish immutable group files first, then atomically activate their deployment manifest. */
  public pack(options: { readonly signal?: AbortSignal; readonly previous?: string } = {}): Promise<AssetPipelineBuildReport> {
    this._assertOpen();

    return this._track(this._pack(options));
  }

  private async _pack(options: { readonly signal?: AbortSignal; readonly previous?: string }): Promise<AssetPipelineBuildReport> {
    if (this.config.pack === false) {
      throw new Error('Packaging is disabled by assets.pack.');
    }

    const started = performance.now();

    if (this.config.types !== false) {
      this.generateTypes();
    }

    const cooked = await this.cook(options);
    const manifestPath = join(this.config.output, 'assets.manifest.json');
    const previousPath = options.previous ?? manifestPath;
    let previous: AssetDeploymentManifest | undefined;

    if (existsSync(previousPath)) {
      const candidate = JSON.parse(await readFile(previousPath, 'utf8')) as Partial<AssetDeploymentManifest>;

      if (candidate.format !== 'exojs-content' || candidate.version !== 1 || !Array.isArray(candidate.packs)) {
        throw new Error(`Invalid previous content manifest "${previousPath}".`);
      }

      if (candidate.target !== this.config.target) {
        throw new Error('The previous deployment target does not match this build. Use a separate output directory for each target.');
      }

      previous = candidate as AssetDeploymentManifest;
    }

    await mkdir(this.config.output, { recursive: true });

    const packs: AssetPackBuildResult[] = [];
    const manifests: Array<AssetDeploymentManifest['packs'][number]> = [];

    for (const group of cooked.discovery.groups) {
      abort(options.signal);

      const temporary = join(this.config.output, `.${group.name}.${randomUUID()}.exopack`);
      const prior = previous?.packs.find(pack => pack.name === group.name);
      const priorPath = prior === undefined ? undefined : resolve(dirname(previousPath), prior.path);

      if (priorPath !== undefined && !isInsideAssetDirectory(dirname(previousPath), priorPath)) {
        throw new Error('A previous manifest pack path must remain inside its deployment directory.');
      }

      try {
        const result = await writeAssetPack(
          temporary,
          cooked.assets.filter(asset => asset.group === group.name),
          {
            ...this.config.pack,
            ...this._packOptions,
            ...(priorPath === undefined ? {} : { previous: priorPath }),
          },
        );
        const fileHash = await hashFile(temporary, options.signal);
        const path = `${group.name}.${fileHash}.exopack`;
        const destination = join(this.config.output, path);

        await rename(temporary, destination);
        packs.push({ ...result, path: destination });
        manifests.push({
          name: group.name,
          path,
          fileHash,
          indexHash: result.indexHash,
          byteLength: result.byteLength,
          optional: group.optional,
          dependencies: group.dependencies,
        });
      } finally {
        await rm(temporary, { force: true });
      }
    }

    const manifest: AssetDeploymentManifest = { format: 'exojs-content', version: 1, target: this.config.target, packs: manifests };

    abort(options.signal);
    writeAssetFileIfChanged(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    return {
      manifest,
      manifestPath,
      packs,
      assets: cooked.assets.length,
      details: cooked.assets.map(a => a.details),
      sourceBytes: cooked.sourceBytes,
      cookedBytes: cooked.cookedBytes,
      cacheHits: cooked.cacheHits,
      cacheMisses: cooked.cacheMisses,
      durationMs: performance.now() - started,
    };
  }

  /** Initial generation plus serialized updates. Generated files and packaging output do not retrigger builds. */
  public async watch(options: AssetPipelineWatchOptions = {}): Promise<AssetPipelineWatcher> {
    this._assertOpen();

    const handles: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<void> | undefined;
    const state = { pending: false, closed: false };

    const regenerate = async (): Promise<void> => {
      if (state.closed) {
        return;
      }

      state.pending = true;

      if (running !== undefined) {
        return running;
      }

      running = (async () => {
        while (state.pending && !state.closed) {
          state.pending = false;

          try {
            const result =
              options.task === 'pack'
                ? await this.pack({ ...(options.signal === undefined ? {} : { signal: options.signal }) })
                : this.generateTypes();

            options.onResult?.(result);
          } catch (error: unknown) {
            if (options.onError === undefined) {
              throw error;
            }

            options.onError(error);
          }
        }
      })();

      try {
        await running;
      } finally {
        running = undefined;
      }
    };

    const watcher: AssetPipelineWatcher = {
      regenerate,
      close: () => {
        state.closed = true;
        clearTimeout(timer);

        for (const handle of handles) {
          handle.close();
        }

        options.signal?.removeEventListener('abort', watcher.close);
        this._watchers.delete(watcher);
      },
    };

    for (const root of this.config.roots) {
      handles.push(
        watchFileSystem(root.root, { recursive: true }, (_event, file) => {
          if (file !== null) {
            const path = resolve(root.root, file);

            if (
              isDeclarationOutput(path) ||
              isInsideAssetDirectory(this.config.output, path) ||
              (this.config.cache !== false && isInsideAssetDirectory(this.config.cache, path)) ||
              (this.config.types !== false && (path === this.config.types.out || path === this.config.types.catalog))
            ) {
              return;
            }
          }

          clearTimeout(timer);
          timer = setTimeout(() => {
            void regenerate().catch((error: unknown) => {
              if (options.onError !== undefined) {
                options.onError(error);
              } else {
                process.emitWarning(error instanceof Error ? error : String(error));
              }
            });
          }, options.debounceMs ?? 100);
        }),
      );
    }

    this._watchers.add(watcher);
    options.signal?.addEventListener('abort', watcher.close, { once: true });

    try {
      abort(options.signal);
      await regenerate();
    } catch (error: unknown) {
      watcher.close();

      throw error;
    }

    return watcher;
  }

  /** Close watchers and remove only this instance's private uncached staging files. */
  public async close(): Promise<void> {
    this._closed = true;

    for (const watcher of this._watchers) {
      watcher.close();
    }

    await Promise.allSettled([...this._active]);

    if (this._temporary !== undefined) {
      await rm(await this._temporary, { recursive: true, force: true });
    }
  }

  private _assertOpen(): void {
    if (this._closed) {
      throw new Error('The asset pipeline is closed.');
    }
  }

  private _track<T>(promise: Promise<T>): Promise<T> {
    this._active.add(promise);

    return promise.finally(() => this._active.delete(promise));
  }

  private _temporaryDirectory(): Promise<string> {
    this._temporary ??= mkdtemp(join(tmpdir(), 'exo-assets-'));

    return this._temporary;
  }

  private async _cached(path: string, cache: string, cacheKey: string, signal?: AbortSignal): Promise<CookMetadata | undefined> {
    try {
      const metadataStat = await stat(path);

      if (metadataStat.size > 1024 * 1024) {
        return undefined;
      }

      const metadata = JSON.parse(await readFile(path, 'utf8')) as Partial<CookMetadata>;

      if (
        metadata.version !== PIPELINE_VERSION ||
        metadata.cacheKey !== cacheKey ||
        typeof metadata.contentHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(metadata.contentHash) ||
        !Number.isSafeInteger(metadata.byteLength) ||
        typeof metadata.format !== 'string' ||
        typeof metadata.type !== 'string'
      ) {
        return undefined;
      }

      const blob = join(cache, 'blobs', `${metadata.contentHash}.bin`);
      const blobStat = await stat(blob);

      if (blobStat.size !== metadata.byteLength || (await hashFile(blob, signal)) !== metadata.contentHash) {
        return undefined;
      }

      return metadata as CookMetadata;
    } catch (error: unknown) {
      abort(signal);

      if ((error as NodeJS.ErrnoException).code === 'EACCES') {
        throw error;
      }

      return undefined;
    }
  }

  private async _process(
    asset: DiscoveredAsset,
    processor: AssetProcessor | undefined,
    sourceHash: string,
    sourceHashes: ReadonlyMap<string, string>,
    sourceFiles: ReadonlyMap<string, string>,
    cache: string,
    cacheKey: string,
    signal?: AbortSignal,
  ): Promise<CookMetadata> {
    const staging = join(cache, 'blobs', `.cook.${randomUUID()}.${asset.format}`);

    const checkedRead = async (key: string): Promise<Uint8Array<ArrayBuffer>> => {
      const file = sourceFiles.get(key);

      if (file === undefined || (key !== asset.key && !asset.dependencies.includes(key))) {
        throw new Error(`Processor "${asset.processor}" requested undeclared dependency "${key}".`);
      }

      const sourceStat = await stat(file);

      if (sourceStat.size > this.config.maxSourceBytes) {
        throw new Error(`Source "${key}" exceeds assets.maxSourceBytes. Use a streaming processor.`);
      }

      const bytes = await readFile(file, signal === undefined ? {} : { signal });

      if (hash(bytes) !== sourceHashes.get(key)) {
        throw new Error(`Source "${key}" changed during cooking. Retry after the edit completes.`);
      }

      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    };

    try {
      const output: ProcessedAsset =
        processor === undefined
          ? { file: asset.file, format: asset.format }
          : await processor.process({
              key: asset.key,
              file: asset.file,
              format: asset.format,
              type: asset.type,
              options: asset.options,
              output: staging,
              ...(signal === undefined ? {} : { signal }),
              read: () => checkedRead(asset.key),
              readDependency: checkedRead,
            });

      abort(signal);

      if ((output.file === undefined) === (output.bytes === undefined) || typeof output.format !== 'string' || output.format === '') {
        throw new Error(`Processor "${asset.processor}" must return exactly one file or byte buffer and an actual stored format.`);
      }

      if (output.type !== undefined && output.type !== asset.type) {
        throw new Error(
          `Processor "${asset.processor}" changed the logical resource type of "${asset.key}". Declare the intended type in its asset rule or native format before cooking.`,
        );
      }

      if (output.file !== staging) {
        if (output.file !== undefined) {
          await copyFile(output.file, staging);
        } else if (output.bytes !== undefined) {
          await writeFile(staging, output.bytes instanceof ArrayBuffer ? new Uint8Array(output.bytes) : output.bytes);
        }
      }

      const contentHash = await hashFile(staging, signal);

      if (
        (processor === undefined && contentHash !== sourceHash) ||
        (processor !== undefined && (await hashFile(asset.file, signal)) !== sourceHash)
      ) {
        throw new Error(`Source "${asset.key}" changed during cooking. Retry after the edit completes.`);
      }

      const outputStat = await stat(staging);
      const byteLength = outputStat.size;
      const blob = join(cache, 'blobs', `${contentHash}.bin`);

      // Same-filesystem publication supports concurrent builders. A complete blob
      // becomes visible before its recipe; interrupted temporary writes are ignored.
      await rename(staging, blob);

      if (output.options !== undefined) {
        stableJson(output.options);
      }

      return {
        version: PIPELINE_VERSION,
        cacheKey,
        contentHash,
        byteLength,
        ...(output.analysis === undefined ? {} : { analysis: output.analysis }),
        format: output.format,
        type: output.type ?? asset.type,
        ...(output.options === undefined ? {} : { options: output.options }),
      };
    } finally {
      await rm(staging, { force: true });
    }
  }

  private async _atomicJson(path: string, value: unknown): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;

    try {
      await writeFile(temporary, stableJson(value), { flag: 'wx' });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
