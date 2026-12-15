import { DataTexture, Signal, TextureFormat } from '@codexo/exojs';

import { dispatchResourceSignal } from '#resourceSignals';

import { bakePbrEnvironment } from './pbrEnvironmentBake';
import { registerPbrEnvironment } from './pbrEnvironmentIdentity';
import { integratePbrBrdf } from './pbrMath';

/** Top-left equirectangular radiance. RGB is already linear; an optional alpha channel is ignored. */
export interface PbrEnvironmentSource {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
  readonly channels?: 3 | 4;
}

export interface PbrEnvironmentOptions {
  /** Height of the diffuse irradiance map, a power of two. Defaults to 16. */
  readonly irradianceSize?: number;
  /** Height of the sharpest specular map, a power of two. Width is twice the height. Defaults to 64. */
  readonly specularSize?: number;
  /** Deterministic importance samples per convolved texel. Defaults to 256. */
  readonly sampleCount?: number;
  /** Width and height of the shared split-sum lookup texture. Defaults to 64. */
  readonly brdfSize?: number;
  readonly intensity?: number;
  /** Rotation of the environment about world +Y in radians. Defaults to zero. */
  readonly rotation?: number;
}

interface BrdfResource {
  readonly texture: DataTexture<TextureFormat.Rgba32F>;
  references: number;
}

const brdfResources = new Map<string, BrdfResource>();

/**
 * Reusable, caller-owned image based lighting. Construction performs the convolution once.
 * Materials borrow it; destroy it after their final use. Rotation and intensity never rebake pixels.
 */
export class PbrEnvironment {
  public readonly onChanged = new Signal();
  public readonly onDestroy = new Signal();
  public readonly irradianceTexture: DataTexture<TextureFormat.Rgba32F>;
  public readonly specularTexture: DataTexture<TextureFormat.Rgba32F>;
  public readonly brdfTexture: DataTexture<TextureFormat.Rgba32F>;
  public readonly specularSize: number;
  public readonly specularLevels: number;
  public readonly sampleCount: number;
  private readonly _brdfKey: string;
  private _intensity: number;
  private _rotation: number;
  private _destroyed = false;

  public constructor(source: PbrEnvironmentSource, options: PbrEnvironmentOptions = {}) {
    this._intensity = nonnegative(options.intensity ?? 1, 'intensity');
    this._rotation = finite(options.rotation ?? 0, 'rotation');
    const baked = bakePbrEnvironment(source, options);
    this.specularSize = baked.specularSize;
    this.specularLevels = baked.levels;
    this.sampleCount = baked.sampleCount;
    this.irradianceTexture = linearTexture(baked.irradianceSize * 2, baked.irradianceSize, baked.irradiance);
    this.specularTexture = linearTexture(baked.specularSize * 2, baked.specularSize * 2 - 1, baked.specular);
    this._brdfKey = `${baked.brdfSize}/${baked.sampleCount}`;
    let brdf = brdfResources.get(this._brdfKey);

    if (brdf === undefined) {
      const size = baked.brdfSize;
      const data = new Float32Array(size * size * 4);

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const coefficients = integratePbrBrdf((x + 0.5) / size, (y + 0.5) / size, baked.sampleCount);
          const offset = (y * size + x) * 4;
          data[offset] = coefficients[0];
          data[offset + 1] = coefficients[1];
          data[offset + 3] = 1;
        }
      }

      brdf = { texture: linearTexture(size, size, data), references: 0 };
      brdfResources.set(this._brdfKey, brdf);
    }

    brdf.references++;
    this.brdfTexture = brdf.texture;
    registerPbrEnvironment(this);
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get intensity(): number {
    return this._intensity;
  }

  public set intensity(value: number) {
    this._assertAlive();
    this._intensity = nonnegative(value, 'intensity');
    dispatchResourceSignal(this.onChanged);
  }

  public get rotation(): number {
    return this._rotation;
  }

  public set rotation(value: number) {
    this._assertAlive();
    this._rotation = finite(value, 'rotation');
    dispatchResourceSignal(this.onChanged);
  }

  /** Releases its maps and its share of the lookup texture. Borrowing materials are invalidated. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const errors: unknown[] = [];

    try {
      dispatchResourceSignal(this.onDestroy);
    } catch (error) {
      errors.push(error);
    }

    const textures = [this.irradianceTexture, this.specularTexture];
    const brdf = brdfResources.get(this._brdfKey);

    if (brdf !== undefined && --brdf.references === 0) {
      brdfResources.delete(this._brdfKey);
      textures.push(brdf.texture);
    }

    for (const texture of textures) {
      try {
        texture.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    this.onChanged.destroy();
    this.onDestroy.destroy();

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _assertAlive(): void {
    if (this._destroyed) {
      throw new Error('Cannot modify a destroyed PbrEnvironment.');
    }
  }
}

const linearTexture = (width: number, height: number, data: Float32Array): DataTexture<TextureFormat.Rgba32F> =>
  new DataTexture({ width, height, format: TextureFormat.Rgba32F, data, textureOptions: { colorSpace: 'linear-srgb' } });

const finite = (value: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
    throw new RangeError(`Environment ${label} must fit a finite GPU float.`);
  }

  return value;
};

const nonnegative = (value: number, label: string): number => {
  if (finite(value, label) < 0) {
    throw new RangeError(`Environment ${label} must be nonnegative.`);
  }

  return value;
};
