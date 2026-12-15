import { RenderTexture, Shader, Texture } from '@codexo/exojs';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';

import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

import { LightQuads, lightQuadUniforms } from '../../packages/exojs-lighting/src/backends/lightQuads';
import { cascadeUniforms, gatherUniforms } from '../../packages/exojs-lighting/src/backends/radianceField';
import { transportCascadeShader, transportGatherShader } from '../../packages/exojs-lighting/src/backends/transportShaders';
import { DensityMedium } from '../../packages/exojs-lighting/src/DensityMedium';
import { FieldEmission } from '../../packages/exojs-lighting/src/FieldEmission';
import { litSpriteShader } from '../../packages/exojs-lighting/src/LitMaterial';

interface DensityMediumShaderSource {
  readonly name: string;
  readonly glsl: { readonly vertex: string; readonly fragment: string };
  readonly wgsl: string;
}

/**
 * Exact opt-in material assembly, including production-stripped input composition.
 * The chunks have no entry points and live below shaders/chunks; only these fully
 * composed sources belong in native shader compiler and linker inventories.
 */
const stubField = {
  texture: Texture.empty as unknown as RenderTexture,
  bounds: { x: 0, y: 0, width: 4, height: 4 },
  layout: 'center',
  units: 'scalar',
  orientation: 1,
  destroyed: false,
  prepare: () => undefined,
} as const;

/** A radiance cascade level with field emission composed into production-stripped input. */
export const emissionCascadeShader = (() => {
  const base = transportCascadeShader(cascadeUniforms);

  return new FieldEmission(stubField)._composeCascade(
    new Shader({
      uniforms: base.uniforms,
      glsl: { vertex: base.glsl!.vertex!, fragment: stripShaderSource(base.glsl!.fragment) },
      wgsl: stripShaderSource(base.wgsl!),
    }),
    // The nine walk, frame and history textures hold bindings 1 through 18.
    19,
  );
})();

const stripped = <S extends Shader<Record<string, never>>>(base: S): Shader<Record<string, never>> =>
  new Shader({
    uniforms: base.uniforms,
    glsl: { vertex: base.glsl!.vertex!, fragment: stripShaderSource(base.glsl!.fragment) },
    wgsl: stripShaderSource(base.wgsl!),
  });

/** A radiance cascade level with field emission and a density medium composed into production-stripped input. */
export const mediumCascadeShader = (() => {
  const emission = new FieldEmission(stubField)._composeCascade(stripped(transportCascadeShader(cascadeUniforms) as never), 19);

  return new DensityMedium(stubField)._composeRadiance(emission, 21);
})();

/** The receiver gathers with a density medium composed into production-stripped input. */
export const mediumGatherShaders = [false, true].map(normals =>
  new DensityMedium(stubField)._composeRadiance(stripped(transportGatherShader(gatherUniforms, normals) as never), normals ? 17 : 15),
);

/** The forward lit-sprite shader with a density medium composed into production-stripped input. */
export const densityLitSpriteShader = new DensityMedium(stubField)._litOptions(
  new Shader({
    uniforms: litSpriteShader.uniforms,
    glsl: { fragment: stripShaderSource(litSpriteShader.glsl!.fragment) },
    wgsl: stripShaderSource(litSpriteShader.wgsl!),
  }),
  {},
).shader;

export const densityMediumShaderSources: readonly DensityMediumShaderSource[] = (() => {
  const fieldTexture = new RenderTexture(4, 4);
  const medium = new DensityMedium({
    texture: fieldTexture,
    bounds: { x: 0, y: 0, width: 4, height: 4 },
    layout: 'center',
    units: 'scalar',
    orientation: 1,
    destroyed: false,
    prepare: () => undefined,
  });
  const ordinaryQuads = new LightQuads();
  const densityQuads = new LightQuads();
  const base = ordinaryQuads.createMaterial(Texture.empty, Texture.empty, Texture.empty);
  const material = densityQuads.createMaterial(Texture.empty, Texture.empty, Texture.empty, medium);
  const baseGlsl = base.shader.glsl;
  const baseWgsl = base.shader.wgsl;

  if (!baseGlsl?.vertex || baseWgsl === null) {
    throw new Error('Density shader coverage requires the complete native light shader.');
  }

  const stripped = medium._createLightMaterial(
    new Shader({
      uniforms: lightQuadUniforms,
      glsl: { vertex: stripShaderSource(baseGlsl.vertex), fragment: stripShaderSource(baseGlsl.fragment) },
      wgsl: stripShaderSource(baseWgsl),
    }),
    { u_shadow: Texture.empty, u_normal: Texture.empty, u_cookie: Texture.empty, u_transmission: Texture.empty },
  );

  try {
    return [
      { name: 'lighting-density-medium', shader: material.shader },
      { name: 'lighting-density-medium-stripped-input', shader: stripped.shader },
    ].map(({ name, shader }) => {
      const glsl = shader._resolveGlsl();
      const wgsl = shader._resolveWgsl(materialUniformGroup);

      if (!glsl?.vertex || wgsl === null) {
        throw new Error(`${name} must supply both native shader languages and a GLSL vertex stage.`);
      }

      return { name, glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl };
    });
  } finally {
    stripped.destroy();
    material.destroy();
    base.destroy();
    ordinaryQuads.destroy();
    densityQuads.destroy();
    fieldTexture.destroy();
  }
})();
