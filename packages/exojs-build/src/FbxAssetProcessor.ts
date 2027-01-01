import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { AssetProcessor, AssetProcessorContext, ProcessedAsset } from './assetProcessors.js';

export interface FbxAssetProcessorOptions {
  /** Project root used to resolve the project's installed `@codexo/exojs/fbx/formats` module. */
  readonly projectRoot?: string;
  /** Optional explicit processor implementation (e.g. `createFbxAssetProcessor()` from `@codexo/exojs/fbx/formats`). */
  readonly delegate?: AssetProcessor;
}

interface FbxFormatsModule {
  readonly createFbxAssetProcessor?: () => AssetProcessor;
}

const validateOptions = (options: Readonly<Record<string, unknown>>): number | undefined => {
  let animationSampleRate: number | undefined;

  for (const key of Object.keys(options)) {
    if (key === 'animationSampleRate') {
      const value = options[key];

      if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 120) {
        throw new TypeError('Invalid fbx option animationSampleRate: expected finite number in [1, 120].');
      }

      animationSampleRate = value;
      continue;
    }

    throw new TypeError(`Invalid fbx option: ${key}`);
  }

  return animationSampleRate;
};

/**
 * Offline FBX 7.4 cooker for `AssetPipeline`. Delegates directly to the shared
 * first-party parser and normalized converter in `@codexo/exojs/fbx/formats`,
 * emitting deterministic internal `spatial-model` payloads without any glTF
 * intermediate or third-party runtime dependency.
 */
export class FbxAssetProcessor implements AssetProcessor {
  public readonly id = 'fbx';
  public readonly version: string;
  private readonly _projectRoot: string;
  private _delegate: Promise<AssetProcessor> | undefined;

  public constructor(options: FbxAssetProcessorOptions = {}) {
    this._projectRoot = options.projectRoot ?? process.cwd();
    this.version = options.delegate === undefined ? '2' : `2:${options.delegate.version}`;

    if (options.delegate !== undefined) {
      this._delegate = Promise.resolve(options.delegate);
    }
  }

  public async identity(options: Readonly<Record<string, unknown>> = {}): Promise<string> {
    const rate = validateOptions(options);
    const delegate = await this._resolveDelegate();
    const delegateIdentity = delegate.identity === undefined ? `${delegate.id}@${delegate.version}` : await delegate.identity(options);

    return `exojs-fbx-processor@2;delegate=${delegate.version}:${delegateIdentity};rate=${rate ?? 'auto'}`;
  }

  public async process(context: AssetProcessorContext): Promise<ProcessedAsset> {
    validateOptions(context.options);
    const delegate = await this._resolveDelegate();

    return delegate.process(context);
  }

  private _resolveDelegate(): Promise<AssetProcessor> {
    this._delegate ??= this._loadDelegate();

    return this._delegate;
  }

  private async _loadDelegate(): Promise<AssetProcessor> {
    const candidates: string[] = [];

    try {
      const req = createRequire(resolve(this._projectRoot, 'package.json'));
      candidates.push(pathToFileURL(req.resolve('@codexo/exojs/fbx/formats')).href);
    } catch {
      // Fall back to direct package resolution when invoked from a monorepo or workspace.
    }

    candidates.push('@codexo/exojs/fbx/formats');

    let lastError: unknown;

    for (const specifier of candidates) {
      try {
        const mod = (await import(specifier)) as FbxFormatsModule;

        if (typeof mod.createFbxAssetProcessor === 'function') {
          return mod.createFbxAssetProcessor();
        }
      } catch (error: unknown) {
        lastError = error;
      }
    }

    throw new Error(
      'The fbx processor requires @codexo/exojs/fbx/formats to be installed in the project or supplied via FbxAssetProcessor({ delegate }).',
      { cause: lastError },
    );
  }
}
