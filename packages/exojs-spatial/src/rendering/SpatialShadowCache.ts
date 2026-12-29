import type { Matrix4 } from '@codexo/exojs/math';
import { RenderTexture } from '@codexo/exojs/rendering';

import type { Camera3D } from '#Camera3D';

import type { PreparedLayer } from './spatialRendering';

/** One bounded shadow result shared only by identical caster and light contracts. */
export class SpatialShadowCache {
  private readonly _key: unknown[] = [];
  private _cursor = 0;
  private _matches = false;
  private _valid = false;
  private _cacheable = false;

  public prepare(layers: readonly PreparedLayer[], light: Matrix4, camera: Camera3D, shadowMapSize = 0): boolean {
    this._cursor = 0;
    this._matches = this._valid;
    this._valid = false;
    this._cacheable = true;
    let cameraDependent = false;

    this._append(shadowMapSize);

    for (const component of light.elements) {
      this._append(component);
    }

    for (const layer of layers) {
      const source = layer.source;

      if (!source.castShadow) {
        continue;
      }

      this._append(source);
      this._append(source.dataVersion);
      this._append(source.membershipVersion);
      this._append(source.geometry.version);
      this._append(source.material.version);
      this._append(source.worldVisible);
      this._append(source.frustumCulling);
      this._append(layer.gpuShadow);
      cameraDependent ||= source.cameraDependent;

      // Authored shaders may use any scene uniform, including lighting/fog.
      this._cacheable &&= source.material.shader === null;
      const bindings = layer.textures;
      this._append(bindings.textureArray);
      this._append(bindings.textureArray?.version);
      this._append(bindings.textures.length);

      for (let slot = 0; slot < bindings.textures.length; slot++) {
        const texture = bindings.textures[slot]!;
        // Cutout coverage depends on the slot override, even for an unchanged texture.
        const sampler = bindings.samplers?.[slot];
        this._append(sampler?.minFilter);
        this._append(sampler?.magFilter);
        this._append(sampler?.wrapS);
        this._append(sampler?.wrapT);
        this._append(texture);

        if (texture instanceof RenderTexture) {
          // Render targets have allocation versions, not a sampled-content epoch.
          this._cacheable = false;
        } else {
          this._append(texture.version);
          this._append(texture.scaleMode);
          this._append(texture.wrapMode);
          this._append(texture.flipY);
          this._append(texture.premultiplyAlpha);
        }
      }
    }

    this._append(cameraDependent);

    if (cameraDependent) {
      for (const component of camera.viewMatrix.elements) {
        this._append(component);
      }
    }

    this._matches &&= this._key.length === this._cursor;
    this._key.length = this._cursor;

    return !this._matches || !this._cacheable;
  }

  /** Commit only after native submission succeeds. */
  public commit(): void {
    this._valid = this._cacheable;
  }

  public invalidate(): void {
    this._valid = false;
    this._key.length = 0;
  }

  private _append(value: unknown): void {
    this._matches &&= this._key[this._cursor] === value;
    this._key[this._cursor++] = value;
  }
}
