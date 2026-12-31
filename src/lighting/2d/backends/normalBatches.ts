import { BlendModes } from '#rendering/types';
import type { Geometry } from '#rendering/geometry/Geometry';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { RenderBatch } from '#rendering/RenderBatch';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Shader } from '#rendering/shader/Shader';
import type { Texture } from '#rendering/texture/Texture';

import normalPrepassFragment from '#lighting/2d/backends/shaders/normal-prepass.frag';
import normalPrepassVertex from '#lighting/2d/backends/shaders/normal-prepass.vert';
import normalPrepassWgsl from '#lighting/2d/backends/shaders/normal-prepass.wgsl';

export interface NormalBatchGroup {
  readonly material: MeshMaterial;
  readonly batches: RenderBatch[];
  used: number;
}

export type NormalBatches = Map<Texture | RenderTexture, Map<Texture, NormalBatchGroup>>;

const normalShader = new Shader({
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${normalPrepassVertex}`, fragment: normalPrepassFragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${normalPrepassWgsl}`,
});

/** A material and its ordered batches, reused while surfaces reference this texture pair. */
export const acquireNormalBatchGroup = (batches: NormalBatches, albedo: Texture | RenderTexture, normalMap: Texture): NormalBatchGroup => {
  let byNormal = batches.get(albedo);

  if (byNormal === undefined) {
    byNormal = new Map();
    batches.set(albedo, byNormal);
  }

  const existing = byNormal.get(normalMap);

  if (existing !== undefined) {
    return existing;
  }

  const material = new MeshMaterial({
    shader: normalShader,
    // Declaration order is the group(2) binding order on WebGPU: albedo at
    // bindings 1/2, normal map at 3/4, matching `normal-prepass.wgsl`.
    textures: { u_albedo: albedo, u_normalMap: normalMap },
    blendMode: BlendModes.Normal,
  });
  const group: NormalBatchGroup = { material, batches: [], used: 0 };

  byNormal.set(normalMap, group);

  return group;
};

/** A separate instance batch for each contiguous run of the same material. */
export const acquireNormalBatch = (group: NormalBatchGroup, geometry: Geometry): RenderBatch => {
  const index = group.used++;
  const existing = group.batches[index];

  if (existing !== undefined) {
    return existing;
  }

  const batch = new RenderBatch(geometry, group.material, {
    instanceAttributes: [
      { name: 'a_frame', format: 'float32x4' },
      { name: 'a_basis', format: 'float32x4' },
    ],
  });

  group.batches.push(batch);

  return batch;
};

export const destroyNormalBatchGroup = (group: NormalBatchGroup): void => {
  group.material.destroy();

  for (const batch of group.batches) {
    batch.destroy();
  }
};

/** Release unreferenced pairs after collection, without destroying their borrowed geometry or textures. */
export const releaseUnusedNormalBatches = (batches: NormalBatches, inactive: ReadonlySet<NormalBatchGroup>): void => {
  for (const [albedo, byNormal] of batches) {
    for (const [normalMap, group] of byNormal) {
      if (group.used === 0 && !inactive.has(group)) {
        destroyNormalBatchGroup(group);
        byNormal.delete(normalMap);
      }
    }

    if (byNormal.size === 0) {
      batches.delete(albedo);
    }
  }
};
