// Real-shader compile coverage.
//
// The other browser specs `vi.mock` the shaders with hand-written GLSL, so the
// engine's ACTUAL shader sources reach a driver only where a spec renders the
// feature that owns them. That blind spot let a GLSL ES 3.00 reserved-word bug
// (`sample`) ship undetected: it only surfaced when the playground booted on a
// strict ANGLE/SwiftShader driver.
//
// This spec closes it. It pulls every shader's text in through a `?raw` glob,
// which the shader plugin deliberately leaves to Vite, and compiles and links
// all of them against the same SwiftShader driver the WebGL2 browser project
// runs on, in both the authored form and the comment-stripped form the
// production build ships. A reserved-word (or any other compile) regression
// fails right here, on either form, whether or not any spec renders it.

import { stripShaderSource } from '@codexo/exojs-build/shader-strip';

import { shaderLinearToSrgb, shaderSrgbToLinear, spliceGlslPrologue } from '#rendering/colorShaderSources';
import { bloomThresholdShader } from '#rendering/filters/BloomFilter';
import { blurShader } from '#rendering/filters/BlurFilter';
import { colorMatrixShader } from '#rendering/filters/ColorMatrixFilter';
import { crtShader } from '#rendering/filters/CrtFilter';
import { displacementShader } from '#rendering/filters/DisplacementFilter';
import { dropShadowShader } from '#rendering/filters/DropShadowFilter';
import { lut3dShaderSource, lutRgb1dShaderSource } from '#rendering/filters/LutFilter';
import { fillShaderSource } from '#rendering/shader/fillShaderSource';
import { INSTANCE_TRANSFORM_GLSL } from '#rendering/shader/instanceContract';
import { resolveTransformTextureGlsl } from '#rendering/shader/transformTextureLayout';
import {
  composeSpriteMaterialFragmentGlsl,
  spriteDefaultVertexGlsl,
  spriteIndexedVertexGlsl,
  spriteVertexGlsl,
  spriteVertexPrologueGlsl,
} from '#rendering/sprite/materialSources';
import { composeTextAtlasFragmentGlsl } from '#rendering/text/atlasTextureSlots';
import { buildUniformSchemaLayout } from '#rendering/uniforms/uniformSchema';
import { generateGlslUniformDeclarations, withGlslUniformDeclarations } from '#rendering/uniforms/uniformSource';
import { spriteFragmentGlsl } from '#rendering/webgl2/WebGl2SpriteRenderer';

import { galleryDissolveShader } from '../../../examples/shared/gallery-transitions';
import { alphaMaskShader } from '../../../packages/exojs-lighting/src/backends/alphaMask';
import {
  lightCompositeShader,
  lightQuadUniforms,
  sunQuadUniforms,
} from '../../../packages/exojs-lighting/src/backends/FrameLightingBackend';
import { cascadeUniforms, gatherUniforms } from '../../../packages/exojs-lighting/src/backends/radianceField';
import { shadowMarchShader, sunShadowMarchShader } from '../../../packages/exojs-lighting/src/backends/shadowMarch';
import {
  angularAverageShader,
  transportCascadeShader,
  transportGatherShader,
} from '../../../packages/exojs-lighting/src/backends/transportShaders';
import { createFieldEmissionShader } from '../../../packages/exojs-lighting/src/FieldEmission';
import { litSpriteShader } from '../../../packages/exojs-lighting/src/LitMaterial';
import { composeParticleGlSource } from '../../../packages/exojs-particles/src/gpu/particleGlSource';
import {
  meshParticleShader,
  quadParticleShader,
  stripParticleShader,
} from '../../../packages/exojs-particles/src/renderModes/particleShaders';
import { composePbrLayers, transmissionBit } from '../../../packages/exojs-spatial/src/pbr/pbrLayers';
import { createPbrShaderSources } from '../../../packages/exojs-spatial/src/pbr/pbrShaderSources';
import { spatialLightSourceGlsl, spatialShaderSources } from '../../../packages/exojs-spatial/src/rendering/spatialShaderSources';
import { TILE_DIAGONAL_BIT, TILE_ROW_MASK, TILE_TEXTURE_SLOT_SHIFT } from '../../../packages/exojs-tilemap/src/tileWord';
import { analyticGraphicsShaderSources } from '../analyticGraphicsShaderSources';
import { analyticGraphicsStrokeShaderSources } from '../analyticGraphicsStrokeShaderSources';
import {
  densityLitSpriteShader,
  densityMediumShaderSources,
  emissionCascadeShader,
  mediumCascadeShader,
  mediumGatherShaders,
} from '../densityMediumShaderSources';
import { gpuGraphicsStrokeShaderSources } from '../gpuGraphicsStrokeShaderSources';
import { particleGlShaderSources, spatialParticleGlShaderSources } from '../particleShaderSources';
import { particleTransitionShaderSources } from '../particleTransitionShaderSources';
import { spatialContentShaderSources, spatialDeformationShaderSources } from '../spatialContentShaderSources';
import { spatialLightingShaderSources } from '../spatialLightingShaderSources';
import { vfxShaderSources } from '../vfxShaderSources';
import { probeShader } from './_shaderHelperProbe';

// Core shaders plus extension-owned stages and chunks. A glob over `src/`
// alone would miss particles, lighting, spatial materials and other modules.
//
// The filter and custom-material shaders live outside `webgl2/shaders/` and are
// pulled in explicitly. Their browser specs render them, so the authored form
// does reach a driver there; what only this suite compiles is the
// comment-stripped text the production build ships.
const shaderModules = import.meta.glob(
  [
    '/src/rendering/webgl2/shaders/*.{vert,frag}',
    '/src/rendering/filters/shaders/*.{vert,frag}',
    '/src/rendering/sprite/shaders/*.{vert,frag}',
    // The output transform's own encode shader - deliberately not a glob over
    // the whole `shaders/` directory, which also holds `srgb-decode.frag`,
    // a chunk with no `#version`/`main` of its own that cannot compile alone.
    '/src/rendering/shaders/output.frag',
    '/packages/exojs-*/src/**/shaders/*.{vert,frag}',
  ],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

type ShaderStage = 'vertex' | 'fragment';

interface ShaderEntry {
  readonly name: string;
  readonly source: string;
  /** Source exactly as the owning renderer submits it to WebGL. */
  readonly runtimeSource: string;
  readonly stage: ShaderStage;
}

const analyticProgramPairs = [
  ...analyticGraphicsShaderSources,
  ...analyticGraphicsStrokeShaderSources,
  ...gpuGraphicsStrokeShaderSources,
  ...densityMediumShaderSources,
  ...particleTransitionShaderSources,
  ...spatialParticleGlShaderSources,
].map(({ name }): readonly [string, string] => [`${name}.vert`, `${name}.frag`]);
const analyticStageNames = new Set(analyticProgramPairs.flat());
const particleProgramPairs = particleGlShaderSources.map(({ name }): readonly [string, string] => [
  `${name}.vert`,
  'particle-simulate.frag',
]);
const spatialProgramPairs: ReadonlyArray<readonly [string, string]> = [
  ['spatial.vert', 'spatial.frag'],
  ['wboitComposite.vert', 'wboitComposite.frag'],
  ['wboitComposite.vert', 'sceneColor.frag'],
  ['spatial-pbr-volume.vert', 'transmission.frag'],
  // The raw PBR fragment discovered by the glob has the native PBR vertex contract.
  ['spatial-pbr.vert', 'pbr.frag'],
  ...spatialContentShaderSources.map(({ name }): readonly [string, string] => [`${name}.vert`, `${name}.frag`]),
  ['spatial.vert', 'captureSurface.frag'],
  ['default-vertex.vert', 'rayMarch.frag'],
  ['default-vertex.vert', 'visibilityBitmask.frag'],
  ['compose.vert', 'compose.frag'],
];

// These files have neither a directive nor an entry point. Compile their actual
// production composition, and link both the ordinary and PBR deformation variants.
const composedSpatialChunks: ReadonlyMap<string, string> = new Map([
  ['deformationDeclarations.vert', spatialDeformationShaderSources.vertex],
  ['deformationVertex.vert', spatialDeformationShaderSources.vertex],
  // The point-light lookup is spliced ahead of every built-in spatial material fragment.
  ['spatialLights.frag', spatialShaderSources.fragment],
]);

// Built-in spatial fragments call the point-light lookup that their source builders splice in.
const needsSpatialLights: ReadonlySet<string> = new Set(['pbr.frag']);

// Values for the `{{NAME}}` placeholders a source cannot state for itself,
// keyed by file. Imported from the module that owns each value rather than
// restated here, so a changed constant cannot leave the two out of step.
const placeholderValues: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'tile-chunk.vert': { tileRowMask: TILE_ROW_MASK, tileDiagonalBit: TILE_DIAGONAL_BIT, tileTextureSlotShift: TILE_TEXTURE_SLOT_SHIFT },
};

/**
 * Filter fragments whose uniforms are declared on the shader source. Their
 * authored text reads `uniforms.<field>` and declares nothing; the block those
 * names resolve against is generated, and only the composed form compiles.
 */
const generatedUniformBlocks: ReadonlyMap<string, string> = new Map([
  ['alpha-mask.vert', generateGlslUniformDeclarations(alphaMaskShader.uniformLayout!)],
  ['gallery-dissolve.frag', generateGlslUniformDeclarations(galleryDissolveShader.uniformLayout!)],
  ['lit-sprite.frag', generateGlslUniformDeclarations(litSpriteShader.uniformLayout!)],
  ['lit-sprite-density.frag', generateGlslUniformDeclarations(densityLitSpriteShader.uniformLayout!)],
  ['angular-average.frag', generateGlslUniformDeclarations(angularAverageShader.uniformLayout!)],
  ['shadow-march.frag', generateGlslUniformDeclarations(shadowMarchShader.uniformLayout!)],
  ['sun-shadow-march.frag', generateGlslUniformDeclarations(sunShadowMarchShader.uniformLayout!)],
  ['light-composite.frag', generateGlslUniformDeclarations(lightCompositeShader.uniformLayout!)],
  ['light-quad.frag', generateGlslUniformDeclarations(buildUniformSchemaLayout(lightQuadUniforms, undefined)!)],
  ['sun-quad.frag', generateGlslUniformDeclarations(buildUniformSchemaLayout(sunQuadUniforms, undefined)!)],
  ['field-emission.vert', generateGlslUniformDeclarations(createFieldEmissionShader().uniformLayout!)],
  ['field-emission.frag', generateGlslUniformDeclarations(createFieldEmissionShader().uniformLayout!)],
]);

/**
 * Fragments that are chunks rather than stages: the transport walk and the two
 * bodies built on it are authored without a version directive, bindings or an
 * entry point of their own, because the module that assembles them has to put
 * the walk between the textures it reads and the body that calls it.
 *
 * They are compiled here in exactly the form that module produces, which is
 * the form the renderer submits - taken from the shaders themselves rather
 * than rebuilt, so a change to the assembly cannot pass this lane by.
 */
const composedCascade = transportCascadeShader(cascadeUniforms);
const composedGather = transportGatherShader(gatherUniforms);
const composedNormalGather = transportGatherShader(gatherUniforms, true);
const composedFragments: ReadonlyMap<string, string> = new Map([
  ...vfxShaderSources.map(({ name, shader }) => [`${name}.frag`, shader._resolveGlsl()!.fragment] as const),
  ['spatial.frag', spatialShaderSources.fragment],
  ['particle.frag', quadParticleShader.glsl!.fragment],
  ['particle.vert', quadParticleShader.glsl!.vertex!],
  ['particle-mesh.vert', meshParticleShader.glsl!.vertex!],
  ['ribbon.vert', stripParticleShader.glsl!.vertex!],
  ['lut-rgb1d.frag', lutRgb1dShaderSource._resolveGlsl()!.fragment],
  ['lut-3d.frag', lut3dShaderSource._resolveGlsl()!.fragment],
  ['drop-shadow.frag', dropShadowShader._resolveGlsl()!.fragment],
  ['displacement.frag', displacementShader._resolveGlsl()!.fragment],
  ['crt.frag', crtShader._resolveGlsl()!.fragment],
  ['color-matrix.frag', colorMatrixShader._resolveGlsl()!.fragment],
  ['blur.frag', blurShader._resolveGlsl()!.fragment],
  ['bloom-threshold.frag', bloomThresholdShader._resolveGlsl()!.fragment],
  ...Object.entries(spatialLightingShaderSources).map(([name, { glsl }]): [string, string] => [`${name}.frag`, glsl.fragment]),
  [
    'cascade-transport.frag',
    withGlslUniformDeclarations(composedCascade.glsl!.fragment, generateGlslUniformDeclarations(composedCascade.uniformLayout!)),
  ],
  [
    'cascade-gather-transport.frag',
    withGlslUniformDeclarations(composedGather.glsl!.fragment, generateGlslUniformDeclarations(composedGather.uniformLayout!)),
  ],
  [
    'cascade-gather-transport-normals.frag',
    withGlslUniformDeclarations(composedNormalGather.glsl!.fragment, generateGlslUniformDeclarations(composedNormalGather.uniformLayout!)),
  ],
  [
    'cascade-transport-emission.frag',
    withGlslUniformDeclarations(
      emissionCascadeShader.glsl!.fragment,
      generateGlslUniformDeclarations(emissionCascadeShader.uniformLayout!),
    ),
  ],
  [
    'cascade-transport-medium.frag',
    withGlslUniformDeclarations(mediumCascadeShader.glsl!.fragment, generateGlslUniformDeclarations(mediumCascadeShader.uniformLayout!)),
  ],
  ...mediumGatherShaders.map(
    (shader, index) =>
      [
        index === 0 ? 'cascade-gather-transport-medium.frag' : 'cascade-gather-transport-normals-medium.frag',
        withGlslUniformDeclarations(shader.glsl!.fragment, generateGlslUniformDeclarations(shader.uniformLayout!)),
      ] as [string, string],
  ),
  // Neither the chunk nor the preamble has a body of its own; the cascade's
  // composition is the smallest whole program that contains them.
  [
    'transport.frag',
    withGlslUniformDeclarations(composedCascade.glsl!.fragment, generateGlslUniformDeclarations(composedCascade.uniformLayout!)),
  ],
  [
    'transport-filter.frag',
    withGlslUniformDeclarations(composedCascade.glsl!.fragment, generateGlslUniformDeclarations(composedCascade.uniformLayout!)),
  ],
]);

const colorHelpers = new Map([
  ['mesh.frag', shaderSrgbToLinear.glsl],
  ['tile-chunk.vert', shaderSrgbToLinear.glsl],
  ['output.frag', shaderLinearToSrgb.glsl],
]);

// `WebGl2ShaderProgram` expands the engine's `#exo-include` directives before
// handing a source to the driver, so a shader that reads the shared transform
// store only compiles in its resolved form - the same form the renderer submits.
const composeRuntimeSource = (name: string, source: string): string => {
  if (analyticStageNames.has(name)) {
    // The native material already carries its version, color helpers and
    // instance contract. Only the backend's transform include remains.
    return resolveTransformTextureGlsl(source);
  }

  if (name === 'sprite.vert') {
    return resolveTransformTextureGlsl(spriteDefaultVertexGlsl);
  }

  if (name === 'sprite.frag') {
    return spriteFragmentGlsl;
  }

  if (name.startsWith('repeating-sprite-') && name.endsWith('.vert')) {
    return resolveTransformTextureGlsl(spliceGlslPrologue(source, spriteVertexPrologueGlsl));
  }

  if (name === 'particle-simulate.vert') {
    return composeParticleGlSource([], source);
  }

  if (name === 'transmission.frag') {
    return createPbrShaderSources(spatialShaderSources, transmissionBit).fragment;
  }

  const composedChunk = composedFragments.get(name) ?? composedSpatialChunks.get(name);

  if (composedChunk !== undefined) {
    return composedChunk;
  }

  const values = placeholderValues[name];
  const filled = values ? fillShaderSource(source, values) : source;
  const declarations = generatedUniformBlocks.get(name);
  // A sprite-material fragment is authored without the base-texture slot table
  // and `sampleBase()`: the renderer splices those in. `lit-sprite.frag` ships
  // from the lighting package and only compiles in that spliced form.
  // A vertex stage built on the instanced-batch contract carries no version
  // directive of its own: `INSTANCE_TRANSFORM_GLSL` is documented as going
  // between the directive and the body, and every material that uses it
  // assembles the source that way.
  const spliced = filled.includes('exoInstanceClipPosition(')
    ? `#version 300 es
${INSTANCE_TRANSFORM_GLSL}
${filled}`
    : name.startsWith('text-') && name.endsWith('.frag')
      ? composeTextAtlasFragmentGlsl(filled, name !== 'text-color.frag')
      : name.startsWith('lit-sprite')
        ? composeSpriteMaterialFragmentGlsl(filled)
        : filled;
  // Layered on top rather than chosen instead: a source can both be spliced by
  // its renderer and read a declared uniform block, and `lit-sprite.frag` does
  // both.
  const composed = declarations === undefined ? spliced : withGlslUniformDeclarations(spliced, declarations);
  const helper = colorHelpers.get(name);
  const withColorHelpers = helper ? spliceGlslPrologue(composed, helper) : composed;
  const withLights = needsSpatialLights.has(name)
    ? spliceGlslPrologue(composePbrLayers(withColorHelpers, 0, false), spatialLightSourceGlsl)
    : withColorHelpers;

  return resolveTransformTextureGlsl(withLights);
};

const shaders: readonly ShaderEntry[] = Object.entries(shaderModules)
  .map(([path, source]): ShaderEntry => {
    const name = path.endsWith('/renderModes/shaders/mesh.vert') ? 'particle-mesh.vert' : path.slice(path.lastIndexOf('/') + 1);

    return {
      name,
      source,
      runtimeSource: composeRuntimeSource(name, source),
      stage: path.endsWith('.vert') ? 'vertex' : 'fragment',
    };
  })
  .concat([
    {
      name: 'sprite-material.vert',
      source: spriteVertexGlsl,
      runtimeSource: resolveTransformTextureGlsl(spriteVertexGlsl),
      stage: 'vertex',
    } satisfies ShaderEntry,
    {
      name: 'sprite-indexed.vert',
      source: spriteIndexedVertexGlsl,
      runtimeSource: resolveTransformTextureGlsl(spriteIndexedVertexGlsl),
      stage: 'vertex',
    } satisfies ShaderEntry,
    {
      name: 'cascade-transport-emission.frag',
      source: emissionCascadeShader.glsl!.fragment,
      runtimeSource: composeRuntimeSource('cascade-transport-emission.frag', emissionCascadeShader.glsl!.fragment),
      stage: 'fragment',
    } satisfies ShaderEntry,
    {
      name: 'cascade-transport-medium.frag',
      source: mediumCascadeShader.glsl!.fragment,
      runtimeSource: composeRuntimeSource('cascade-transport-medium.frag', mediumCascadeShader.glsl!.fragment),
      stage: 'fragment',
    } satisfies ShaderEntry,
    {
      name: 'lit-sprite-density.frag',
      source: densityLitSpriteShader.glsl!.fragment,
      runtimeSource: composeRuntimeSource('lit-sprite-density.frag', densityLitSpriteShader.glsl!.fragment),
      stage: 'fragment',
    } satisfies ShaderEntry,
    ...particleGlShaderSources.map(({ name, source }): ShaderEntry => ({
      name: `${name}.vert`,
      source,
      runtimeSource: source,
      stage: 'vertex',
    })),
    {
      name: 'gallery-dissolve.frag',
      source: galleryDissolveShader.glsl!.fragment,
      runtimeSource: withGlslUniformDeclarations(
        galleryDissolveShader.glsl!.fragment,
        generateGlslUniformDeclarations(galleryDissolveShader.uniformLayout!),
      ),
      stage: 'fragment',
    } satisfies ShaderEntry,
    ...[
      ...analyticGraphicsShaderSources,
      ...analyticGraphicsStrokeShaderSources,
      ...gpuGraphicsStrokeShaderSources,
      ...densityMediumShaderSources,
      ...particleTransitionShaderSources,
      ...spatialContentShaderSources,
      ...spatialParticleGlShaderSources,
    ].flatMap(({ name, glsl }): ShaderEntry[] => [
      {
        name: `${name}.vert`,
        source: glsl.vertex,
        runtimeSource: composeRuntimeSource(`${name}.vert`, glsl.vertex),
        stage: 'vertex',
      },
      {
        name: `${name}.frag`,
        source: glsl.fragment,
        runtimeSource: composeRuntimeSource(`${name}.frag`, glsl.fragment),
        stage: 'fragment',
      },
    ]),
  ])
  .sort((a, b) => a.name.localeCompare(b.name));

const sourceByName: Record<string, string> = Object.fromEntries(shaders.map(entry => [entry.name, entry.runtimeSource]));

// Vertex/fragment pairs as wired up by the renderer sources; `text.vert` is
// shared across both text-fragment variants, while `particle.*`,
// `ribbon.*` and `particle-mesh.*` come from the particles package's render modes.
// Every file the
// globs pick up must appear here or in `standaloneStages` (guarded below) so a
// dead `.vert`/`.frag` cannot sit in the folder being compiled-but-never-used:
// it has to be wired, declared or removed.
const programPairs: ReadonlyArray<readonly [string, string]> = [
  ['default-vertex.vert', 'fluid.frag'],
  ['default-vertex.vert', 'vfx-distortion-field.frag'],
  ['default-vertex.vert', 'vfx-feedback.frag'],
  ['default-vertex.vert', 'vfx-fluid-display.frag'],
  ['default-vertex.vert', 'vfx-fluid-multigrid.frag'],
  ['default-vertex.vert', 'vfx-optical-glow.frag'],
  ['default-vertex.vert', 'vfx-refraction.frag'],
  ['sprite.vert', 'sprite.frag'],
  // Persistent-indexed sprite variant: same fragment stage, slot-fetching vertex stage.
  ['sprite-indexed.vert', 'sprite.frag'],
  ['mesh.vert', 'mesh.frag'],
  ...spatialProgramPairs,
  ...analyticProgramPairs,
  ['particle.vert', 'particle.frag'],
  ['particle-simulate.vert', 'particle-simulate.frag'],
  // Composed simulation variants share the transform-feedback fragment stage.
  ...particleProgramPairs,
  ['ribbon.vert', 'particle.frag'],
  ['particle-mesh.vert', 'particle.frag'],
  ['text.vert', 'text-color.frag'],
  ['text.vert', 'text-sdf.frag'],
  // Both repeating-sprite vertex paths (one quad per sprite, N quads per sprite)
  // link against the same fragment stage.
  ['repeating-sprite-shader-path.vert', 'repeating-sprite.frag'],
  ['repeating-sprite-geo-path.vert', 'repeating-sprite.frag'],
  ['tile-chunk.vert', 'tile-chunk.frag'],
  ['stencil-clip.vert', 'stencil-clip.frag'],
  ['mask-compose.vert', 'mask-compose.frag'],
  ['backdrop-blend.vert', 'backdrop-blend.frag'],
  // The upload-time colour normalization pass, on the same fullscreen quad.
  ['default-vertex.vert', 'texture-normalize.frag'],
  // The built-in filters: one pass-through fullscreen-quad vertex stage, one
  // fragment stage each, exactly as `ShaderFilter` assembles them.
  ['default-vertex.vert', 'bloom-threshold.frag'],
  ['default-vertex.vert', 'blur.frag'],
  ['default-vertex.vert', 'color-matrix.frag'],
  ['default-vertex.vert', 'crt.frag'],
  ['default-vertex.vert', 'displacement.frag'],
  ['default-vertex.vert', 'drop-shadow.frag'],
  ['default-vertex.vert', 'gallery-dissolve.frag'],
  ['default-vertex.vert', 'lut-3d.frag'],
  ['default-vertex.vert', 'lut-rgb1d.frag'],
  ['default-vertex.vert', 'output.frag'],
  ['default-vertex.vert', 'vfx-density-surface.frag'],
  ['default-vertex.vert', 'vfx-metaball-field.frag'],
  ['default-vertex.vert', 'vfx-distance-field.frag'],
  ['default-vertex.vert', 'vfx-transition.frag'],
  ['default-vertex.vert', 'vfx-field-copy.frag'],
  // The lighting package's shadow march runs on the same fullscreen quad: the
  // occluder mask in, one shadow row per light out.
  ['default-vertex.vert', 'shadow-march.frag'],
  ['default-vertex.vert', 'sun-shadow-march.frag'],
  ['default-vertex.vert', 'angular-average.frag'],
  // The reduction of the occluder mask to one texel per block, on the same quad.
  ['default-vertex.vert', 'mask-blocks.frag'],
  ['default-vertex.vert', 'mask-superblocks.frag'],
  // The custom sprite-material path: the engine owns the vertex stage, and the
  // lighting package's lit fragment is the in-repo counterpart it links with.
  ['sprite-material.vert', 'lit-sprite.frag'],
  ['sprite-material.vert', 'lit-sprite-density.frag'],
  // The lighting package's own instanced-batch programs: the light quads, the
  // composite that multiplies the frame by them, and the occluder debug view.
  ['light-quad.vert', 'light-quad.frag'],
  ['light-composite.vert', 'light-composite.frag'],
  ['occluder-debug.vert', 'occluder-debug.frag'],
  ['normal-prepass.vert', 'normal-prepass.frag'],
  ['alpha-mask.vert', 'alpha-mask.frag'],
  ['sun-quad.vert', 'sun-quad.frag'],
  ['occluder-mask.vert', 'occluder-mask.frag'],
  ['field-emission.vert', 'field-emission.frag'],
];

const programLinkCases = [
  ...programPairs.map(([vertex, fragment]) => [vertex, fragment, 'as authored'] as const),
  ...analyticProgramPairs.map(([vertex, fragment]) => [vertex, fragment, 'stripped'] as const),
  ...particleProgramPairs.map(([vertex, fragment]) => [vertex, fragment, 'stripped'] as const),
  ...spatialProgramPairs.map(([vertex, fragment]) => [vertex, fragment, 'stripped'] as const),
];

const referencedShaderFiles = new Set(programPairs.flat());

// Engine-owned stages whose counterpart is supplied by the application, so no
// fixed program exists to link here. They still get the coverage a standalone
// stage can have - `gl.compileShader` on the authored text and on the
// production-stripped text - from the two compile cases above; only the link
// case has no meaning for them. An entry is a claim that the missing half is
// the caller's, not that the stage is untested.
const standaloneStages: ReadonlyMap<string, string> = new Map();

interface CompiledShader {
  readonly shader: WebGLShader;
  readonly log: string | null;
}

const compileShader = (gl: WebGL2RenderingContext, stage: ShaderStage, source: string): CompiledShader => {
  const shader = gl.createShader(stage === 'vertex' ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER);

  if (shader === null) {
    throw new Error(`gl.createShader returned null for a ${stage} shader`);
  }

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  const compiled = gl.getShaderParameter(shader, gl.COMPILE_STATUS) as boolean;

  return { shader, log: compiled ? null : (gl.getShaderInfoLog(shader) ?? '<no info log>') };
};

describe('WebGL2 GLSL shader sources', () => {
  let canvas: HTMLCanvasElement;
  let gl: WebGL2RenderingContext;

  beforeAll(() => {
    canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;

    const context = canvas.getContext('webgl2');

    if (!context) {
      throw new Error('A WebGL2 context is required for the shader compile suite.');
    }

    gl = context;
  });

  afterAll(() => {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  });

  test.each([probeShader, blurShader])('linked shader $id agrees with the CPU block sizes, offsets and strides', source => {
    const glsl = source._resolveGlsl(true)!;
    const vertex = compileShader(gl, 'vertex', glsl.vertex!);
    const fragment = compileShader(gl, 'fragment', glsl.fragment);
    const program = gl.createProgram()!;

    try {
      gl.attachShader(program, vertex.shader);
      gl.attachShader(program, fragment.shader);
      gl.linkProgram(program);
      expect(gl.getProgramParameter(program, gl.LINK_STATUS) ? null : gl.getProgramInfoLog(program)).toBeNull();

      for (const block of source.uniformLayout!.blocks) {
        const index = gl.getUniformBlockIndex(program, block.typeName);
        expect({ [block.typeName]: index }).not.toEqual({ [block.typeName]: gl.INVALID_INDEX });
        expect({ [block.typeName]: gl.getActiveUniformBlockParameter(program, index, gl.UNIFORM_BLOCK_DATA_SIZE) }).toEqual({
          [block.typeName]: block.byteLength,
        });

        for (const { name, node } of block.members) {
          const field = `${block.typeName}.${name}`;
          const array = node.kind === 'array' ? node : null;
          const nested = array?.element.kind === 'struct' ? array.element : null;
          const paths = nested
            ? nested.members.map(member => [`${field}[0].${member.name}`, member.node.offset] as const)
            : [[array ? `${field}[0]` : field, node.offset] as const];

          for (const [path, offset] of paths) {
            const indices = gl.getUniformIndices(program, [path])!;

            if (indices[0] === gl.INVALID_INDEX) {
              throw new Error(`Missing linked uniform ${path}`);
            }

            const query = (parameter: number): number => gl.getActiveUniforms(program, indices, parameter)[0] as number;
            expect({ path, offset: query(gl.UNIFORM_OFFSET) }).toEqual({ path, offset });

            if (array && !nested) {
              expect({ path, stride: query(gl.UNIFORM_ARRAY_STRIDE), length: query(gl.UNIFORM_SIZE) }).toEqual({
                path,
                stride: array.stride,
                length: array.length,
              });
            }

            if (node.kind === 'leaf' && node.type.startsWith('mat')) {
              expect({ path, stride: query(gl.UNIFORM_MATRIX_STRIDE), rowMajor: Boolean(query(gl.UNIFORM_IS_ROW_MAJOR)) }).toEqual({
                path,
                stride: 16,
                rowMajor: false,
              });
            }
          }
        }
      }
    } finally {
      gl.deleteProgram(program);
      gl.deleteShader(vertex.shader);
      gl.deleteShader(fragment.shader);
    }
  });

  test('imports the real shader sources', () => {
    // A loader that returned a placeholder instead of the file would surface
    // here as empty strings rather than as a driver error further down.
    expect(shaders.length).toBeGreaterThanOrEqual(8);

    for (const { name, source, runtimeSource } of shaders) {
      expect(source.length, `${name} is empty — the shader text did not reach the test`).toBeGreaterThan(0);
      // The runtime form, not the authored one: a source composed with a
      // prologue gets its directive from the composition.
      expect(runtimeSource.startsWith('#version 300 es'), `${name} is missing its #version directive`).toBe(true);
    }
  });

  test('every shader file is accounted for (paired, composed, or standalone with a reason)', () => {
    // Guards against re-introducing an orphan .vert/.frag that the glob would
    // otherwise compile while no renderer ever uses it. A stage with no
    // engine-owned counterpart has to say so rather than simply not appear.
    for (const { name } of shaders) {
      expect(
        referencedShaderFiles.has(name) || standaloneStages.has(name) || composedFragments.has(name) || composedSpatialChunks.has(name),
        `${name} is neither in a program pair nor declared standalone — wire it up, declare it, or delete it`,
      ).toBe(true);
    }
  });

  test('every deformation chunk reaches its production composition', () => {
    for (const [name, composition] of composedSpatialChunks) {
      const chunk = shaders.find(shader => shader.name === name);

      expect(chunk, `${name} is declared composed but no longer exists`).toBeDefined();
      expect(stripShaderSource(composition), `${name} is absent from createDeformationShaderSources output`).toContain(
        stripShaderSource(chunk!.source),
      );
    }
  });

  test('every declared standalone stage still exists and carries a reason', () => {
    // Keeps the exemption list from outliving the file it exempts.
    for (const [name, reason] of standaloneStages) {
      expect(sourceByName[name], `${name} is declared standalone but no longer exists`).toBeDefined();
      expect(reason.trim().length, `${name} needs a reason`).toBeGreaterThan(0);
      expect(referencedShaderFiles.has(name), `${name} is declared standalone but is also in a program pair`).toBe(false);
    }
  });

  test.each(shaders)('compiles $name', ({ name, runtimeSource, stage }) => {
    const { shader, log } = compileShader(gl, stage, runtimeSource);

    try {
      expect(log, `${name} failed to compile:\n${log ?? ''}`).toBeNull();
    } finally {
      gl.deleteShader(shader);
    }
  });

  // The production build ships these sources comment-stripped (see
  // `shader-strip.test.ts` for the property that makes that safe); this is the
  // half that puts the stripped text in front of a real driver.
  test.each(shaders)('compiles $name (stripped)', ({ name, source, stage }) => {
    // Strip the completed composition too: chunk inventories resolve through
    // production builders, whose other imported chunks must also reach the
    // driver in the stripped form shipped by a consumer build.
    const runtimeSource = stripShaderSource(composeRuntimeSource(name, stripShaderSource(source)));
    const { shader, log } = compileShader(gl, stage, runtimeSource);

    try {
      expect(
        log,
        `stripped ${name} failed to compile:
${log ?? ''}`,
      ).toBeNull();
    } finally {
      gl.deleteShader(shader);
    }
  });

  test.each(programLinkCases)('links %s + %s (%s)', (vertName, fragName, variant) => {
    const vertSource = sourceByName[vertName];
    const fragSource = sourceByName[fragName];

    expect(vertSource, `${vertName} is missing`).toBeDefined();
    expect(fragSource, `${fragName} is missing`).toBeDefined();

    const vertex = compileShader(gl, 'vertex', variant === 'stripped' ? stripShaderSource(vertSource) : vertSource);
    const fragment = compileShader(gl, 'fragment', variant === 'stripped' ? stripShaderSource(fragSource) : fragSource);
    const program = gl.createProgram();

    if (program === null) {
      throw new Error('gl.createProgram returned null');
    }

    try {
      expect(vertex.log, `${vertName} failed to compile:\n${vertex.log ?? ''}`).toBeNull();
      expect(fragment.log, `${fragName} failed to compile:\n${fragment.log ?? ''}`).toBeNull();

      gl.attachShader(program, vertex.shader);
      gl.attachShader(program, fragment.shader);
      gl.linkProgram(program);

      const linked = gl.getProgramParameter(program, gl.LINK_STATUS) as boolean;
      const log = linked ? null : (gl.getProgramInfoLog(program) ?? '<no info log>');

      expect(log, `${vertName} + ${fragName} failed to link:\n${log ?? ''}`).toBeNull();
    } finally {
      gl.deleteShader(vertex.shader);
      gl.deleteShader(fragment.shader);
      gl.deleteProgram(program);
    }
  });

  test('text-color.frag avoids the GLSL ES 3.00 reserved word "sample"', () => {
    const source = sourceByName['text-color.frag'];

    expect(source, 'text-color.frag is missing').toBeDefined();
    // `sample` is reserved in GLSL ES 3.00; a local variable named `sample` is
    // rejected by strict drivers. Match a typed declaration so comments or
    // unrelated identifiers (e.g. `sampleColor`) don't trip the guard.
    expect(/\b(?:float|int|uint|bool|vec[234]|mat[234]|ivec[234]|uvec[234])\s+sample\b/.test(source)).toBe(false);
  });
});
