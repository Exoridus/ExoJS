import { analyticGraphicsStrokeBatchMaterial, createAnalyticGraphicsStroke } from '#rendering/primitives/analyticGraphicsStroke';
import type { GraphicsStrokeOptions } from '#rendering/primitives/GraphicsStrokeOptions';
import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

interface AnalyticGraphicsStrokeShaderSources {
  readonly name: string;
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

/** Native compositions without material or geometry leases retained by the catalogs. */
export const analyticGraphicsStrokeShaderSources: readonly AnalyticGraphicsStrokeShaderSources[] = (() => {
  const sources: AnalyticGraphicsStrokeShaderSources[] = [];

  for (const cap of ['butt', 'round'] as const) {
    const options: Readonly<Required<GraphicsStrokeOptions>> = {
      widthSpace: 'local',
      minScreenWidth: 0,
      cap,
      join: 'miter',
      miterLimit: 14,
      dash: [],
      dashOffset: 0,
      alignment: 'center',
    };
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, options);

    if (stroke === null) {
      throw new Error('Expected an analytic Graphics stroke for shader compilation coverage.');
    }

    try {
      const batch = analyticGraphicsStrokeBatchMaterial(stroke.material);

      if (batch === null) {
        throw new Error('Expected the native analytic Graphics stroke batch material.');
      }

      const family = cap === 'round' ? 'round' : 'rectangle';

      for (const { name, shader } of [
        { name: `analytic-stroke-${family}`, shader: stroke.material.shader },
        { name: `analytic-stroke-${family}-batch`, shader: batch.shader },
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
