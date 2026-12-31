import type { Texture } from '#rendering/texture/Texture';
import type { CustomEffectLayer, EffectParameterDeclarations } from '#vfx/composition/effectDefinition';
import { freezeEffectDocument } from '#vfx/composition/effectDefinitionData';
import { EffectFormatError } from '#vfx/composition/EffectFormatError';

import type { EffectTimelineEntry3D, VisualEffectDocument3D } from './effectDefinition3D';
import type { EffectLayerType3D } from './EffectLayerType3D';
import { EffectTimeline3D } from './EffectTimeline3D';
import { normalizeEffectDocument3D } from './effectValidation3D';
import { VisualEffectAssetType3D } from './VisualEffectAssetType3D';

/** Explicit spatial definition; timing, parameters and resources retain the native VFX authoring contract. */
export interface VisualEffectOptions3D<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly id: string;
  readonly parameters?: D;
  readonly timeline: EffectTimeline3D<keyof D & string> | ReadonlyArray<EffectTimelineEntry3D<keyof D & string>>;
  readonly cues?: VisualEffectDocument3D['cues'];
  readonly loop?: boolean;
  readonly resources?: VisualEffectDocument3D['resources'];
  readonly metadata?: VisualEffectDocument3D['metadata'];
  readonly textures?: ReadonlyMap<string, Texture>;
  /** Optional native layer implementations are registered per definition or asset loader. */
  readonly layerTypes?: readonly EffectLayerType3D[];
}

let assetType: VisualEffectAssetType3D | undefined;

/** A reusable spatial definition. It owns immutable author data and borrows textures, without scene or GPU allocations. */
export class VisualEffect3D<const D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  public static get assetType(): VisualEffectAssetType3D {
    assetType ??= new VisualEffectAssetType3D();

    return assetType;
  }

  public readonly dimension = '3d' as const;
  public readonly document: VisualEffectDocument3D<D>;
  public readonly duration: number;
  public readonly analytic: boolean;
  private readonly _textures: ReadonlyMap<string, Texture>;
  private readonly _types: ReadonlyMap<string, EffectLayerType3D>;

  public constructor(options: VisualEffectOptions3D<D>) {
    const document = normalizeEffectDocument3D({
      format: 'exojs.vfx',
      version: 3,
      dimension: '3d',
      id: options.id,
      parameters: options.parameters ?? {},
      timeline: options.timeline instanceof EffectTimeline3D ? options.timeline.entries : options.timeline,
      ...(options.cues === undefined ? {} : { cues: options.cues }),
      loop: options.loop ?? false,
      resources: options.resources ?? {},
      ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    });
    const types = new Map<string, EffectLayerType3D>();

    for (const type of options.layerTypes ?? []) {
      if (!/^(?:particles3d|light3d|custom:[A-Za-z][A-Za-z0-9_.-]{0,127})$/.test(type.type) || types.has(type.type)) {
        throw new EffectFormatError('layerTypes', 'spatial type names must be valid and unique');
      }

      types.set(type.type, type);
    }

    let analytic = true;

    for (const entry of document.timeline) {
      const type = types.get(entry.layer.type);

      if (type === undefined) {
        throw new EffectFormatError(
          `timeline.${entry.id}.type`,
          entry.layer.type === 'particles3d' ? 'register ParticleEffectLayerType3D in layerTypes' : `unregistered ${entry.layer.type}`,
        );
      }

      // Only custom layers wrap their data; a built-in layer is validated whole, whatever keys it carries.
      type.validate(
        entry.layer.type.startsWith('custom:')
          ? (entry.layer as CustomEffectLayer).data
          : (entry.layer as unknown as Record<string, unknown>),
      );
      analytic &&= type.analytic;
    }

    freezeEffectDocument(document);
    this.document = document as unknown as VisualEffectDocument3D<D>;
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

  /** A fresh deterministic version-3 document; modifying it never changes the definition. */
  public toJSON(): VisualEffectDocument3D<D> {
    return normalizeEffectDocument3D(this.document) as unknown as VisualEffectDocument3D<D>;
  }

  /** Rejects 2D assets; dimensional promotion is always an explicit authoring decision. */
  public static fromJSON(data: unknown, options: Pick<VisualEffectOptions3D, 'textures' | 'layerTypes'> = {}): VisualEffect3D {
    const document = normalizeEffectDocument3D(data);

    return new VisualEffect3D({ ...document, ...options });
  }

  /** @internal */
  public _resources(): ReadonlyMap<string, Texture> {
    return new Map(this._textures);
  }

  /** @internal */
  public _layerType(name: string): EffectLayerType3D | undefined {
    return this._types.get(name);
  }
}
