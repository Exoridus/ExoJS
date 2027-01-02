import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { resolveShaderIncludes } from '#rendering/shader/shaderIncludes';

let nextShaderId = 1;

/** Declares the location and component count a shader expects for a vertex input, with an optional default value. */
export interface SpatialShaderAttribute {
  readonly location: number;
  readonly components: 1 | 2 | 3 | 4;
  /** Constant used when geometry does not supply the attribute. Missing components default to zero. */
  readonly defaultValue?: readonly number[];
}

/** Supplies spatial shader programs and their vertex inputs, including variants for shadows or weighted transparency. */
export interface SpatialShaderOptions {
  /** Complete GLSL ES 3 vertex source; built-in attributes occupy locations 0..4. */
  readonly vertex: string;
  /** Complete GLSL ES 3 fragment source, using the documented scene/texture bindings. */
  readonly fragment: string;
  /** WGSL source with vertexMain and fragmentMain entry points. */
  readonly gpu: string;
  /** Also provides matching shadow entries and alpha-discard behavior. Defaults false. */
  readonly castShadow?: boolean;
  /** Also provides weightedFragmentMain / two-output GL weighted behavior. Defaults false. */
  readonly weighted?: boolean;
  readonly label?: string;
  /** Optional attributes with constant defaults, preserving ordinary primitive geometry. */
  readonly attributes?: readonly SpatialShaderAttribute[];
}

/**
 * Immutable, caller-owned spatial shader sources. Materials borrow this resource.
 * Destroy it after its final use to release each renderer's cached native programs and pipelines.
 * Shaders see at most the first eight point lights of the environment, through the scene uniform block.
 */
export class SpatialShader {
  public readonly id = nextShaderId++;
  public readonly onDestroy = new Signal();
  public readonly vertexSource: string;
  public readonly fragmentSource: string;
  public readonly gpuSource: string;
  public readonly castShadow: boolean;
  public readonly weighted: boolean;
  public readonly label: string;
  public readonly attributes: readonly SpatialShaderAttribute[];
  /**
   * @internal Whether both vertex stages apply the parent of locally stored instance records. Authored sources
   * that do not know this mode must keep receiving world records.
   */
  public readonly _composesPopulation: boolean;
  private readonly _lifetime = { destroyed: false };

  public constructor(options: SpatialShaderOptions) {
    this.vertexSource = nativeSource('glsl', options.vertex);
    this.fragmentSource = nativeSource('glsl', options.fragment);
    this.gpuSource = nativeSource('wgsl', options.gpu);
    this.castShadow = options.castShadow ?? false;
    this.weighted = options.weighted ?? false;
    this.label = options.label ?? 'spatial-custom';
    this._composesPopulation = options.vertex.includes('u_localRecords') && options.gpu.includes('localRecords');
    const locations = new Set<number>();
    this.attributes = Object.freeze(
      (options.attributes ?? []).map(attribute => {
        if (
          !Number.isInteger(attribute.location) ||
          attribute.location < 5 ||
          attribute.location > 15 ||
          locations.has(attribute.location) ||
          ![1, 2, 3, 4].includes(attribute.components) ||
          (attribute.defaultValue?.length ?? 0) > attribute.components ||
          attribute.defaultValue?.some(value => !Number.isFinite(Math.fround(value))) === true
        ) {
          throw new RangeError('SpatialShader attributes need unique locations 5..15 and finite matching defaults.');
        }

        locations.add(attribute.location);

        return Object.freeze({ ...attribute, defaultValue: Object.freeze([...(attribute.defaultValue ?? [])]) });
      }),
    );
    Object.freeze(this);
  }

  public get destroyed(): boolean {
    return this._lifetime.destroyed;
  }

  /** Invalidates borrowing materials and releases native caches; repeated calls are harmless. */
  public destroy(): void {
    if (this._lifetime.destroyed) {
      return;
    }

    this._lifetime.destroyed = true;

    try {
      dispatchResourceSignal(this.onDestroy);
    } finally {
      this.onDestroy.destroy();
    }
  }
}

const nativeSource = (language: 'glsl' | 'wgsl', source: string): string => {
  if (typeof source !== 'string' || !source.trim()) {
    throw new TypeError('SpatialShader requires vertex, fragment and gpu sources.');
  }

  return resolveShaderIncludes(language, source);
};
