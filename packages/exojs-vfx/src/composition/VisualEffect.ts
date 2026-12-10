import type { Texture } from '@codexo/exojs';

import type { EffectParameterDeclarations, EffectTimelineEntry, VisualEffectDocument } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';
import type { AnyEffectLayerType } from './EffectLayerType';
import { EffectTimeline } from './EffectTimeline';
import { normalizeEffectDocument } from './effectValidation';
import { VisualEffectAssetType } from './VisualEffectAssetType';

/** Author data, with either class-based or declarative canonical timing. */
export interface VisualEffectOptions<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly id: string;
  readonly parameters?: D;
  readonly timeline: EffectTimeline<keyof D & string> | ReadonlyArray<EffectTimelineEntry<keyof D & string>>;
  readonly cues?: VisualEffectDocument['cues'];
  readonly loop?: boolean;
  readonly resources?: VisualEffectDocument['resources'];
  readonly metadata?: VisualEffectDocument['metadata'];
  /** Borrowed textures, retained by the caller or the native loader's dependency scope. */
  readonly textures?: ReadonlyMap<string, Texture>;
  readonly layerTypes?: readonly AnyEffectLayerType[];
}

const freeze = (value: object): void => {
  for (const child of Object.values(value) as unknown[]) {
    if (typeof child === 'object' && child !== null && !Object.isFrozen(child)) {
      freeze(child);
    }
  }

  Object.freeze(value);
};

/** Built-in layer types whose runtimes ship separately, keyed to the class that registers them. */
const separateRuntimes: ReadonlyMap<string, string> = new Map([
  ['gpu-particles', 'GpuParticleEffectLayerType'],
  ['distortion', 'DistortionEffectLayerType'],
  ['fluid', 'FluidEffectLayerType'],
  ['light', 'LightEffectLayerType'],
]);

let assetType: VisualEffectAssetType | undefined;

/**
 * A validated reusable native definition. Playback resources belong to independent
 * VisualEffectInstances; this definition owns no simulation, scene node or texture.
 */
export class VisualEffect<const D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  public static get assetType(): VisualEffectAssetType {
    assetType ??= new VisualEffectAssetType();

    return assetType;
  }

  public readonly document: VisualEffectDocument<D>;
  public readonly duration: number;
  public readonly analytic: boolean;
  private readonly _textures: ReadonlyMap<string, Texture>;
  private readonly _types: ReadonlyMap<string, AnyEffectLayerType>;

  public constructor(options: VisualEffectOptions<D>) {
    const document = normalizeEffectDocument({
      format: 'exojs.vfx',
      version: 2,
      id: options.id,
      parameters: options.parameters ?? {},
      timeline: options.timeline instanceof EffectTimeline ? options.timeline.entries : options.timeline,
      ...(options.cues === undefined ? {} : { cues: options.cues }),
      loop: options.loop ?? false,
      resources: options.resources ?? {},
      ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    });
    const types = new Map<string, AnyEffectLayerType>();

    for (const type of options.layerTypes ?? []) {
      if ((!separateRuntimes.has(type.type) && !/^custom:[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(type.type)) || types.has(type.type)) {
        throw new EffectFormatError('layerTypes', 'custom type names must be valid and unique');
      }

      types.set(type.type, type);
    }

    let analytic = true;

    for (const entry of document.timeline) {
      if (entry.layer.type === 'particles') {
        analytic = false;
      } else if (entry.layer.type !== 'ring') {
        const type = types.get(entry.layer.type);

        if (type === undefined) {
          const runtime = separateRuntimes.get(entry.layer.type);

          throw new EffectFormatError(
            `timeline.${entry.id}.type`,
            runtime === undefined ? `unregistered ${entry.layer.type}` : `register ${runtime} in layerTypes`,
          );
        }

        type.validate('data' in entry.layer ? entry.layer.data : (entry.layer as unknown as Record<string, unknown>));
        analytic &&= type.analytic;
      }
    }

    freeze(document);
    this.document = document as unknown as VisualEffectDocument<D>;
    this.duration = Math.max(
      0,
      ...document.timeline.map(entry => (entry.duration === 'continuous' ? Infinity : entry.at + entry.duration)),
    );
    this.analytic = analytic;
    this._textures = new Map(options.textures);
    this._types = types;
  }

  public get id(): string {
    return this.document.id;
  }

  /** A fresh deterministic JSON document; editing this value never mutates the definition. */
  public toJSON(): VisualEffectDocument<D> {
    return normalizeEffectDocument(this.document) as unknown as VisualEffectDocument<D>;
  }

  /** Runtime data is always validated; version 1 migrates to version 2, other versions fail explicitly. */
  public static fromJSON(data: unknown, options: Pick<VisualEffectOptions, 'textures' | 'layerTypes'> = {}): VisualEffect {
    const document = normalizeEffectDocument(data);

    return new VisualEffect({ ...document, ...options });
  }

  /** @internal - a snapshot prevents runtimes from changing shared resource lookup. */
  public _resources(): ReadonlyMap<string, Texture> {
    return new Map(this._textures);
  }

  /** @internal */
  public _layerType(name: string): AnyEffectLayerType | undefined {
    return this._types.get(name);
  }
}
