import { BlendModes, TextureFormat } from '#rendering/types';
import { DataTexture } from '#rendering/texture/DataTexture';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { RenderBatch } from '#rendering/RenderBatch';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import type { Texture } from '#rendering/texture/Texture';
import { UniformType } from '#rendering/uniforms/UniformType';

import type { DensityMedium } from '#lighting/2d/DensityMedium';
import type { OccluderField } from '#lighting/2d/occluders/OccluderField';
import { maxTransmissionSegments, TransmissionOccluderField, transmissionStride } from '#lighting/2d/occluders/TransmissionOccluderField';
import lightQuadFragment from '#lighting/2d/backends/shaders/light-quad.frag';
import lightQuadVertex from '#lighting/2d/backends/shaders/light-quad.vert';
import lightQuadWgsl from '#lighting/2d/backends/shaders/light-quad.wgsl';

/** Light quad uniforms. Clearance keeps a lit occluder face from shadowing its own fragment. @internal */
export const lightQuadUniforms = {
  u_shadowDepthLowScale: UniformType.Float,
  u_shadowClearance: UniformType.Float,
  u_transmissionCount: UniformType.Int,
} as const;

export type LightQuadMaterial = MeshMaterial<typeof lightQuadUniforms>;

/** Owns the optional filter atlas and its light-quad material bindings. @internal */
export class LightQuads {
  private _texture: DataTexture<TextureFormat.Rgba32F> | null = null;
  private _count = 0;

  public createMaterial(
    shadows: Texture | RenderTexture,
    normals: Texture | RenderTexture,
    cookie: Texture,
    medium?: DensityMedium,
  ): LightQuadMaterial {
    const shader = new Shader({
      uniformSchema: lightQuadUniforms,
      glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${lightQuadVertex}`, fragment: lightQuadFragment },
      wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${lightQuadWgsl}`,
    });
    // Declaration order defines group(2) binding order on WebGPU.
    const textures = { u_shadow: shadows, u_normal: normals, u_cookie: cookie, u_transmission: this._texture ?? cookie };
    const material =
      medium?._createLightMaterial(shader, textures) ?? new MeshMaterial({ shader, textures, blendMode: BlendModes.Additive });
    material.uniforms.u_transmissionCount.set(this._count);

    return material;
  }

  public update(occluders: OccluderField, batches: Iterable<RenderBatch>): void {
    if (!(occluders instanceof TransmissionOccluderField)) {
      return;
    }

    const count = occluders.transmissionCount;

    if (count !== 0) {
      const texture = (this._texture ??= new DataTexture({ width: 2, height: maxTransmissionSegments, format: TextureFormat.Rgba32F }));
      const data = occluders.transmissionSegments;
      const end = count * transmissionStride;

      for (let index = 0; index < end; index++) {
        if (texture.buffer[index] === data[index]) {
          continue;
        }

        texture.buffer.set(data.subarray(0, end));
        texture.commitRect(0, 0, 2, count);
        break;
      }
    }

    if (count === this._count || this._texture === null) {
      return;
    }

    this._count = count;

    for (const batch of batches) {
      const material = batch.material as LightQuadMaterial;
      material.setTexture('u_transmission', this._texture);
      material.uniforms.u_transmissionCount.set(count);
    }
  }

  public destroy(): void {
    this._texture?.destroy();
  }
}
