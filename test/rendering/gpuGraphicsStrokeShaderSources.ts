import { createGpuGraphicsStroke, gpuGraphicsStrokeBatchMaterial } from '#rendering/primitives/gpuGraphicsStroke';
import { normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';
import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

interface GpuGraphicsStrokeShaderSources {
  readonly name: string;
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

/** Every native cap/path shader family, resolved exactly as the material submits it. */
export const gpuGraphicsStrokeShaderSources: readonly GpuGraphicsStrokeShaderSources[] = (() => {
  const sources: GpuGraphicsStrokeShaderSources[] = [];

  for (const { cap, path } of [
    { cap: 'butt', path: false },
    { cap: 'round', path: false },
    { cap: 'square', path: false },
    { cap: 'butt', path: true },
    { cap: 'square', path: true },
  ] as const) {
    const stroke = createGpuGraphicsStroke({
      points: path ? [0, 0, 20, 0, 20, 20] : [0, 0, 20, 0],
      closed: false,
      width: 1,
      options: normalizeGraphicsStrokeOptions({ widthSpace: 'screen', cap }),
    });

    if (stroke === null) {
      throw new Error('Expected native GPU stroke source eligibility for shader compilation coverage.');
    }

    try {
      const batch = gpuGraphicsStrokeBatchMaterial(stroke.material);

      if (batch === null) {
        throw new Error('Expected the native GPU stroke batch material.');
      }

      const family = `${path ? 'path' : 'line'}-${cap}`;

      for (const { name, shader } of [
        { name: `gpu-stroke-${family}`, shader: stroke.material.shader },
        { name: `gpu-stroke-${family}-batch`, shader: batch.shader },
      ]) {
        const glsl = shader._resolveGlsl();
        const wgsl = shader._resolveWgsl(materialUniformGroup);

        if (!glsl?.vertex || wgsl === null) {
          throw new Error(`${name} must supply both native shader languages and a GLSL vertex stage.`);
        }

        sources.push({ name, glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl });
      }
    } finally {
      stroke.destroy();
    }
  }

  return sources;
})();
