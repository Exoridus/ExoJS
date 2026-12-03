import { analyticGraphicsBatchMaterial, createAnalyticGraphicsFill } from '#rendering/primitives/analyticGraphicsFill';
import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

interface AnalyticGraphicsShaderSources {
  readonly name: string;
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

/** Native material compositions, with no material or geometry lease retained by the catalogs. */
export const analyticGraphicsShaderSources: readonly AnalyticGraphicsShaderSources[] = (() => {
  const fill = createAnalyticGraphicsFill({ kind: 'ellipse', x: 0, y: 0, width: 40, height: 40 });

  if (fill === null) {
    throw new Error('Expected an analytic Graphics fill for shader compilation coverage.');
  }

  try {
    const batch = analyticGraphicsBatchMaterial(fill.material);

    if (batch === null) {
      throw new Error('Expected the native analytic Graphics batch material.');
    }

    return [
      { name: 'analytic-graphics', shader: fill.material.shader },
      { name: 'analytic-graphics-batch', shader: batch.shader },
    ].map(({ name, shader }) => {
      const glsl = shader._resolveGlsl();
      const wgsl = shader._resolveWgsl(materialUniformGroup);

      if (!glsl?.vertex || wgsl === null) {
        throw new Error(`${name} must supply both native shader languages and a GLSL vertex stage.`);
      }

      return { name, glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl };
    });
  } finally {
    fill.destroy();
  }
})();
