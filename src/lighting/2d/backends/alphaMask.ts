import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { BlendModes } from '#rendering/types';
import type { Geometry } from '#rendering/geometry/Geometry';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { PassContext } from '#rendering/PassContext';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { RenderBatch } from '#rendering/RenderBatch';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import { Texture } from '#rendering/texture/Texture';
import { UniformType } from '#rendering/uniforms/UniformType';
import type { View } from '#rendering/View';

import type { AlphaOccluderDrawable } from '#lighting/2d/occluders/alphaTrace';
import type { OccluderField } from '#lighting/2d/occluders/OccluderField';
import type { OccluderDrawable } from '#lighting/2d/occluders/OccluderSource';
import alphaMaskFragment from '#lighting/2d/backends/shaders/alpha-mask.frag';
import alphaMaskVertex from '#lighting/2d/backends/shaders/alpha-mask.vert';
import alphaMaskWgsl from '#lighting/2d/backends/shaders/alpha-mask.wgsl';

const transform = new Matrix();
const instance = { aFrame: [0, 0, 1, 1], aThreshold: [0.5] };

/** Whether the native source sampler reverses Y inside the selected frame. @internal */
export const alphaMaskFlipY = (texture: Texture | RenderTexture, backendType: RenderBackendType): boolean =>
  texture.flipY && (backendType === RenderBackendType.WebGl2 || texture instanceof Texture);

const alphaMaskUniforms = { uFlipY: UniformType.Float } as const;
type AlphaMaskMaterial = MeshMaterial<typeof alphaMaskUniforms>;

/** Binary texture-alpha silhouettes, thresholded before casters are combined. @internal */
export const alphaMaskShader = new Shader({
  uniformSchema: alphaMaskUniforms,
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${alphaMaskVertex}`, fragment: alphaMaskFragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${alphaMaskWgsl}`,
});

/** Threshold is per instance, so casters sharing a texture can share a draw. @internal */
export const acquireAlphaMaskBatch = (
  batches: Map<Texture | RenderTexture, RenderBatch>,
  texture: Texture | RenderTexture,
  geometry: Geometry,
): RenderBatch => {
  const existing = batches.get(texture);

  if (existing !== undefined) {
    return existing;
  }

  const material = new MeshMaterial({
    shader: alphaMaskShader,
    textures: { uAlbedo: texture },
    blendMode: BlendModes.Normal,
  });
  const batch = new RenderBatch(geometry, material, {
    instanceAttributes: [
      { name: 'aFrame', format: 'float32x4' },
      { name: 'aThreshold', format: 'float32' },
    ],
  });

  batches.set(texture, batch);

  return batch;
};

/** Materials borrow their source textures and unit geometry; release only the mask's own resources. @internal */
export const releaseUnusedAlphaMaskBatches = (batches: Map<Texture | RenderTexture, RenderBatch>): void => {
  for (const [texture, batch] of batches) {
    if (batch.count === 0) {
      batch.material?.destroy();
      batch.destroy();
      batches.delete(texture);
    }
  }
};

/** Rebuild the textured-alpha batches while leaving generic RenderNode silhouettes on their native rendering route. @internal */
export const collectAlphaMasks = (
  batches: Map<Texture | RenderTexture, RenderBatch>,
  geometry: Geometry,
  occluders: OccluderField,
  renderedDrawables: OccluderDrawable[],
  enabled: boolean,
): void => {
  renderedDrawables.length = 0;

  for (const batch of batches.values()) {
    batch.clear();
  }

  if (enabled) {
    for (let index = 0; index < occluders.drawableCount; index++) {
      const drawable = occluders.drawables[index];
      const threshold = occluders.drawableThresholds[index];

      if (drawable === undefined) {
        continue;
      }

      if (threshold === undefined) {
        renderedDrawables.push(drawable);
      } else {
        writeAlphaMask(batches, geometry, drawable as OccluderDrawable & AlphaOccluderDrawable, threshold);
      }
    }
  }

  releaseUnusedAlphaMaskBatches(batches);
};

/** Drop only owned materials and instance buffers. @internal */
export const destroyAlphaMaskBatches = (batches: Map<Texture | RenderTexture, RenderBatch>): void => {
  for (const batch of batches.values()) {
    batch.material?.destroy();
    batch.destroy();
  }

  batches.clear();
};

/** Use the native sampler's texture orientation when the active backend is known. @internal */
export const drawAlphaMasks = (batches: ReadonlyMap<Texture | RenderTexture, RenderBatch>, pass: PassContext, view: View): void => {
  for (const [texture, batch] of batches) {
    const material = batch.material as AlphaMaskMaterial;

    material.uniforms.uFlipY.set(alphaMaskFlipY(texture, pass.backend.backendType) ? 1 : 0);
    pass.drawBatch(batch, { view });
  }
};

/** Match the CPU alpha outline's frame and placement without changing caller material state. @internal */
export const writeAlphaMask = (
  batches: Map<Texture | RenderTexture, RenderBatch>,
  geometry: Geometry,
  drawable: OccluderDrawable & AlphaOccluderDrawable,
  threshold: number,
): void => {
  // Match direct RenderNode collection. Parent visibility is not an admission
  // test when a child is offered as the root of a separate mask draw.
  if (drawable.destroyed || !drawable.visible) {
    return;
  }

  const texture = drawable.texture;

  if (texture === null || texture.destroyed || texture.width <= 0 || texture.height <= 0) {
    return;
  }

  const box = drawable.getLocalBounds();

  if (box.width === 0 || box.height === 0) {
    return;
  }

  const world = drawable.getWorldTransform();
  const frame = drawable.textureFrame;

  transform.set(
    world.a * box.width,
    world.b * box.height,
    world.a * box.left + world.b * box.top + world.x,
    world.c * box.width,
    world.d * box.height,
    world.c * box.left + world.d * box.top + world.y,
  );
  instance.aFrame[0] = frame.left / texture.width;
  instance.aFrame[1] = frame.top / texture.height;
  instance.aFrame[2] = frame.width / texture.width;
  instance.aFrame[3] = frame.height / texture.height;
  instance.aThreshold[0] = threshold;

  acquireAlphaMaskBatch(batches, texture, geometry).add(transform, Color.white, instance);
};
