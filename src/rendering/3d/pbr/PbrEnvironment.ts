import { dispatchResourceSignal } from '#core/resourceSignals';
import { Signal } from '#core/Signal';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';

import { bakePbrEnvironment } from './pbrEnvironmentBake';
import { registerPbrEnvironment } from './pbrEnvironmentIdentity';
import { createPbrBrdfLookup, defaultPbrBrdfSamples, defaultPbrBrdfSize } from './pbrMath';

/** Top-left equirectangular radiance. RGB is already linear; an optional alpha channel is ignored. */
export interface PbrEnvironmentSource {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
  readonly channels?: 3 | 4;
}

/** Configures the resolution and sample count for environment lighting and adjusts its intensity and rotation. */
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
  private readonly _releaseBrdf: () => void;
  private _atlas: DataTexture<TextureFormat.Rgba32F> | null = null;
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
    const brdf = acquirePbrBrdfLookup(baked.brdfSize, baked.sampleCount);
    this.brdfTexture = brdf.texture;
    this._releaseBrdf = brdf.release;
    registerPbrEnvironment(this);
  }

  /** @internal Dense materials share a lossless stack of the three immutable lighting tables. */
  public get lightingAtlas(): DataTexture<TextureFormat.Rgba32F> {
    this._assertAlive();

    if (this._atlas === null) {
      const maps = [this.specularTexture, this.irradianceTexture, this.brdfTexture];
      const width = Math.max(...maps.map(map => map.width));
      const height = maps.reduce((rows, map) => rows + map.height, 0);
      const data = new Float32Array(width * height * 4);
      let row = 0;

      for (const map of maps) {
        const stride = map.width * 4;

        for (let y = 0; y < map.height; y++) {
          data.set(map.buffer.subarray(y * stride, (y + 1) * stride), row++ * width * 4);
        }
      }

      this._atlas = linearTexture(width, height, data);
    }

    return this._atlas;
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

    for (const release of [
      () => this._atlas?.destroy(),
      () => this.irradianceTexture.destroy(),
      () => this.specularTexture.destroy(),
      this._releaseBrdf,
    ]) {
      try {
        release();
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

/**
 * Borrows the shared split-sum lookup for one size and sample count; the last release destroys it.
 * @internal
 */
export const acquirePbrBrdfLookup = (
  size = defaultPbrBrdfSize,
  sampleCount = defaultPbrBrdfSamples,
): { texture: DataTexture<TextureFormat.Rgba32F>; release: () => void } => {
  const key = `${size}/${sampleCount}`;
  let resource = brdfResources.get(key);

  if (resource === undefined || resource.texture.destroyed) {
    resource = { texture: linearTexture(size, size, createPbrBrdfLookup(size, sampleCount)), references: 0 };
    brdfResources.set(key, resource);
  }

  const shared = resource;
  shared.references++;
  let released = false;

  return {
    texture: shared.texture,
    release: () => {
      if (released) {
        return;
      }

      released = true;

      if (--shared.references === 0) {
        if (brdfResources.get(key) === shared) {
          brdfResources.delete(key);
        }

        shared.texture.destroy();
      }
    },
  };
};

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
