export const layerRoles = [
  'specularTexture',
  'specularColorTexture',
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
] as const;

// Dense layouts move the lighting tables into slot 7, freeing 5 and 6 for independent samplers.
export const layerSlot = (ordinal: number): number => (ordinal < 3 ? 9 + ordinal : 2 + ordinal);

/** Only map presence changes the program. Static sampler indices work on GLSL ES and WGSL. */
export const composePbrLayers = (source: string, mask: number, gpu: boolean): string => {
  const reads: string[] = [];
  let count = 0;
  let normal = '';

  for (const [index, role] of layerRoles.entries()) {
    if ((mask & (1 << index)) === 0) {
      continue;
    }

    const slot = layerSlot(count);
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

  if (count > 3) {
    source = gpu
      ? source.replaceAll(/pbrBilinear\(tex[56],/g, 'pbrBilinear(tex7,')
      : source.replaceAll(/pbrBilinear\(u_textures\[[56]\],/g, 'pbrBilinear(u_textures[7],');
  }

  return source.replace('// #exo-pbr-layer-reads', reads.join('\n')).replace('// #exo-pbr-coat-normal', normal);
};
