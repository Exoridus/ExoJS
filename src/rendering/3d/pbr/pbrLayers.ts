import transmission from '#rendering/3d/pbr/shaders/transmission.frag';
import gpuTransmission from '#rendering/3d/pbr/shaders/transmission.wgsl';

import type { PbrTextureBinding } from './PbrTextureBinding';

export const transmissionBit = 128;
export const layerRoles = [
  'specularTexture',
  'specularColorTexture',
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
  'transmissionTexture',
  'thicknessTexture',
] as const;

// Dense layouts move the lighting tables into slot 7, freeing 5 and 6 for independent samplers.
// Two nibbles store optional overflow slots (+1, zero for absent). Shaders
// specialize only when a sixth or seventh map actually needs the dense layout.
export const layerSlot = (ordinal: number, mask = 0): number => {
  if (ordinal < 5) {
    return ordinal < 3 ? 9 + ordinal : 2 + ordinal;
  }

  return ((mask >> (8 + 4 * (ordinal - 5))) & 15) - 1;
};

const compatible = (a: PbrTextureBinding, b: PbrTextureBinding): boolean =>
  a.texture === b.texture &&
  a.sampler?.minFilter === b.sampler?.minFilter &&
  a.sampler?.magFilter === b.sampler?.magFilter &&
  a.sampler?.wrapS === b.sampler?.wrapS &&
  a.sampler?.wrapT === b.sampler?.wrapT;

export const packExtraLayers = (layers: ReadonlyArray<PbrTextureBinding | null>, core: ReadonlyArray<PbrTextureBinding | null>): number => {
  const maps = layers.filter((b): b is PbrTextureBinding => b !== null);
  let layout = 0;

  for (const [i, map] of maps.entries()) {
    if (i < 5) {
      continue;
    }

    const alias = maps.findIndex(m => compatible(m, map));
    const slot = alias < i ? layerSlot(alias, layout) : core.findIndex((b, index) => b === null && index !== layerSlot(5, layout));

    if (slot < 0) {
      throw new RangeError('PBR texture budget exceeded. Pack transmission R and thickness G together or remove unused maps.');
    }

    layout |= (slot + 1) << (8 + 4 * (i - 5));
  }

  return layout;
};

/** The layout and optical feature bit select the program. Static sampler indices work on GLSL ES and WGSL. */
export const composePbrLayers = (source: string, mask: number, gpu: boolean): string => {
  const reads: string[] = [];
  let count = 0;
  let normal = '';

  for (const [index, role] of layerRoles.entries()) {
    if ((mask & (1 << index)) === 0) {
      continue;
    }

    const slot = layerSlot(count, mask);

    if (slot < 5) {
      // A displaced core map is absent. Replace its entire implicit white
      // sample before inserting the layer reads, including in shadow entries.
      source = source.replaceAll(
        gpu
          ? new RegExp(`textureSampleGrad\\(tex${slot},(?:[^();]|\\([^()]*\\))*\\)`, 'g')
          : new RegExp(`textureGrad\\(u_textures\\[${slot}\\],(?:[^();]|\\([^()]*\\))*\\)`, 'g'),
        gpu ? 'vec4<f32>(1.0)' : 'vec4(1.0)',
      );
    }

    const uv = `layerUv${index}`;
    const dx = gpu ? `dpdx(${uv})` : `dFdx(${uv})`;
    const dy = gpu ? `dpdy(${uv})` : `dFdy(${uv})`;
    reads.push(gpu ? `let ${uv} = pbrMapUv(${6 + count}, ${slot}, in);` : `vec2 ${uv} = pbrMapUv(${6 + count}, ${slot});`);
    const sample = gpu
      ? `textureSampleGrad(tex${slot}, sampler${slot}, ${uv}, ${dx}, ${dy})`
      : `textureGrad(u_textures[${slot}], ${uv}, ${dx}, ${dy})`;

    switch (role) {
      case 'specularTexture': {
        // WebGPU stores BC1 RGB in an RGBA texture. Selector 3 must stay opaque.
        const alpha = gpu ? `select(${sample}.a, 1.0, (ctrl.opaqueMask & (1u << ${slot}u)) != 0u)` : `${sample}.a`;
        reads.push(`specular.a *= ${alpha};`);
        break;
      }
      case 'specularColorTexture':
        reads.push(`specular = ${gpu ? 'vec4<f32>' : 'vec4'}(specular.rgb * ${sample}.rgb, specular.a);`);
        break;
      case 'transmissionTexture':
        reads.push(`pbrVolume.x *= ${sample}.r;`);
        break;
      case 'thicknessTexture':
        reads.push(`pbrVolume.y *= ${sample}.g;`);
        break;
      case 'clearcoatTexture':
        reads.push(`pbrCoat.x *= ${sample}.r;`);
        break;
      case 'clearcoatRoughnessTexture':
        reads.push(`pbrCoat.y *= ${sample}.g;`);
        break;
      case 'clearcoatNormalTexture':
        reads.push(`pbrCoatEncoded = ${sample}.rgb; pbrCoatDx = ${dx}; pbrCoatDy = ${dy};`);
        normal = gpu
          ? `var top = surface; top.normalSample = pbrCoatEncoded; top.normalDx = pbrCoatDx; top.normalDy = pbrCoatDy; pbrCoatNormal = pbrNormal(in, top, frontFacing, pbrParameter(5).w, pbrParameter(5).z, ${slot});`
          : `pbrCoatNormal = pbrNormal(pbrCoatEncoded, pbrCoatDx, pbrCoatDy, positionDx, positionDy, pbrParameter(5).w, pbrParameter(5).z, ${slot});`;
        break;
    }

    count++;
  }

  return finishLayers(source, mask, gpu, count, reads, normal);
};

const finishLayers = (source: string, mask: number, gpu: boolean, count: number, reads: string[], normal: string): string => {
  if ((mask & transmissionBit) !== 0) {
    const offset = 24 + count * 3;
    reads.unshift(`pbrVolume = pbrParameter(${offset});`);
    const functions = (gpu ? gpuTransmission : transmission).replace('PBR_ATTENUATION', String(offset + 1));
    const args = gpu ? 'in, surface.base.rgb' : 'base.rgb';
    source = source
      .replaceAll('PBR_FOG', '+ pbrFogCorrection')
      .replace('// #exo-pbr-volume', functions)
      .replaceAll('PBR_DIFFUSE', '(1.0 - pbrVolume.x) *')
      .replace('// #exo-pbr-transmit', `finalRgb += pbrTransmit(${args}, metallic, roughness, normal, view);`);
  }

  if (count > 3) {
    source = gpu
      ? source.replaceAll(/pbrBilinear\(tex[56],/g, 'pbrBilinear(tex7,')
      : source.replaceAll(/pbrBilinear\(u_textures\[[56]\],/g, 'pbrBilinear(u_textures[7],');
  }

  return source
    .replaceAll('PBR_FOG', '')
    .replaceAll('PBR_DIFFUSE', '')
    .replace('// #exo-pbr-layer-reads', reads.join('\n'))
    .replace('// #exo-pbr-coat-normal', normal);
};
