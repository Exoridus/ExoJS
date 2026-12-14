import { Signal } from '@codexo/exojs';

import { dispatchResourceSignal } from './resourceSignals';

let nextShaderId = 1;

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
}

/**
 * Immutable, caller-owned spatial shader sources. Materials borrow this resource.
 * Destroy it after its final use to release each renderer's cached native programs and pipelines.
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
  private readonly _lifetime = { destroyed: false };

  public constructor(options: SpatialShaderOptions) {
    if ([options.vertex, options.fragment, options.gpu].some(source => typeof source !== 'string' || source.trim() === '')) {
      throw new TypeError('SpatialShader requires authored sources for both native backends.');
    }

    this.vertexSource = options.vertex;
    this.fragmentSource = options.fragment;
    this.gpuSource = options.gpu;
    this.castShadow = options.castShadow ?? false;
    this.weighted = options.weighted ?? false;
    this.label = options.label ?? 'spatial-custom';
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
