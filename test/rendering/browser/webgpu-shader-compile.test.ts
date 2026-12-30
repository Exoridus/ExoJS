/// <reference types="@webgpu/types" />

/**
 * Real WGSL shader compile coverage.
 *
 * Mirrors `webgl2-shader-compile.test.ts` (real GLSL compile coverage) for the
 * WebGPU renderer path. Unlike `gl.compileShader`, WGSL compilation is async
 * and non-throwing: `device.createShaderModule({ code })` never throws on a
 * syntax error - the error only surfaces later, off the main thread, via
 * `shaderModule.getCompilationInfo()`. Nothing else in the test suite calls
 * that API, so a WGSL syntax error anywhere in the WebGPU renderer path would
 * ship completely silently.
 *
 * The sources under test are the exported constants each renderer actually
 * feeds to `createShaderModule`. Every one of them is an authored `.wgsl` file
 * inlined by the shader plugin, or a composition of several of them plus the
 * slot-count-dependent text the engine generates; importing the constant rather
 * than the file is what makes the composed form - the text a GPU really sees -
 * the thing under test. An edit to any contributing `.wgsl` file is therefore
 * covered automatically, without an `import.meta.glob` that would only ever
 * reach the fragments individually.
 *
 * Arbitrary caller-supplied shader bodies have no fixed source to cover:
 *  - `WebGpuComputePipeline.create` takes an arbitrary caller-supplied `wgsl`
 *    string as an option; it has no fixed source of its own, and currently no
 *    caller inside `src/` (it is exported SDK surface for extension authors).
 *  - `WebGpuSpriteRenderer`'s custom-material path and
 *    `WebGpuMeshRenderer._getOrCreateCustomShaderResources` compile
 *    user-authored `material.shader.wgsl` at runtime - there is no
 *    fixed string to assert against for those caller-supplied bodies. The
 *    engine-owned analytic Graphics materials and `spriteMaterialPrologueWgsl`,
 *    the fixed sprite-material prelude, ARE covered below.
 *
 * CI guarantees a real WebGPU adapter (the required Chromium-WebGPU lane runs
 * against SwiftShader); tests only skip when the software adapter drops the
 * device mid-test. Run via: pnpm test:browser:webgpu
 */

import { stripShaderSource } from '@codexo/exojs-build/shader-strip';

import { bloomThresholdShader } from '#rendering/filters/BloomFilter';
import { blurShader } from '#rendering/filters/BlurFilter';
import { colorMatrixShader } from '#rendering/filters/ColorMatrixFilter';
import { crtShader } from '#rendering/filters/CrtFilter';
import { displacementShader } from '#rendering/filters/DisplacementFilter';
import { dropShadowShader } from '#rendering/filters/DropShadowFilter';
import { lut3dShaderSource, lutRgb1dShaderSource } from '#rendering/filters/LutFilter';
import { INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';
import { spriteMaterialPrologueWgsl } from '#rendering/sprite/materialSources';
import { filterUniformGroup, materialUniformGroup } from '#rendering/uniforms/uniformLayout';
import { compositorShaderSource as backdropBlendCompositorWgsl } from '#rendering/webgpu/WebGpuBackdropBlendCompositor';
import { mipmapWgsl } from '#rendering/webgpu/WebGpuBackend';
import { compositorShaderSource as maskCompositorWgsl } from '#rendering/webgpu/WebGpuMaskCompositor';
import { instancedMeshShaderSource, meshShaderSource } from '#rendering/webgpu/WebGpuMeshRenderer';
import { outputPassShaderSource } from '#rendering/webgpu/WebGpuOutputPass';
import { scalableSpriteShaderSource } from '#rendering/webgpu/WebGpuScalableSpriteRenderer';
import {
  buildPersistentSpriteShaderSource,
  buildSpriteShaderSource,
  spriteBatchTextureSlotTiers,
} from '#rendering/webgpu/WebGpuSpriteRenderer';
import { stencilWriteShaderSource } from '#rendering/webgpu/WebGpuStencilClipper';
import { textShaderSource } from '#rendering/webgpu/WebGpuTextRenderer';
import { textureNormalizeWgsl } from '#rendering/webgpu/WebGpuTextureNormalizer';
import { videoExternalShaderSource } from '#rendering/webgpu/WebGpuVideoRenderer';

import { galleryDissolveShader } from '../../../examples/shared/gallery-transitions';
import { alphaMaskShader } from '../../../packages/exojs-lighting/src/backends/alphaMask';
import { lightQuadUniforms, sunQuadShader } from '../../../packages/exojs-lighting/src/backends/FrameLightingBackend';
import { cascadeUniforms, gatherUniforms } from '../../../packages/exojs-lighting/src/backends/radianceField';
import lightQuadWgsl from '../../../packages/exojs-lighting/src/backends/shaders/light-quad.wgsl';
import { shadowMarchShader, sunShadowMarchShader } from '../../../packages/exojs-lighting/src/backends/shadowMarch';
import { transportCascadeShader, transportGatherShader } from '../../../packages/exojs-lighting/src/backends/transportShaders';
import { createFieldEmissionShader } from '../../../packages/exojs-lighting/src/FieldEmission';
import { litSpriteShader } from '../../../packages/exojs-lighting/src/LitMaterial';
import sceneColorWgsl from '../../../packages/exojs-spatial/src/rendering/shaders/sceneColor.wgsl';
import spatialVisibilityWgsl from '../../../packages/exojs-spatial/src/rendering/shaders/spatialVisibility.wgsl';
import spatialViewportClearWgsl from '../../../packages/exojs-spatial/src/rendering/shaders/viewportClear.wgsl';
import spatialCompositeWgsl from '../../../packages/exojs-spatial/src/rendering/shaders/wboitComposite.wgsl';
import { spatialShaderSources } from '../../../packages/exojs-spatial/src/rendering/spatialShaderSources';
import { tileShaderSource } from '../../../packages/exojs-tilemap/src/webgpu/WebGpuTileChunkRenderer';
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
import { particleWgslShaderSources } from '../particleShaderSources';
import { particleTransitionShaderSources } from '../particleTransitionShaderSources';
import { spatialContentShaderSources } from '../spatialContentShaderSources';
import { spatialLightingShaderSources } from '../spatialLightingShaderSources';
import { particleFieldShaderSources, vfxShaderSources } from '../vfxShaderSources';

interface ShaderEntry {
  readonly name: string;
  readonly source: string;
}

// Composed rather than rebuilt here: the walk over the transport tables is a
// chunk, placed between the textures it reads and the body that calls it, so
// the composition is the only whole program there is to compile.
const composedCascade = transportCascadeShader(cascadeUniforms);
const composedGather = transportGatherShader(gatherUniforms);
const composedNormalGather = transportGatherShader(gatherUniforms, true);
// Match FrameLightingBackend's instanced material and WebGpuSpriteRenderer's
// custom sprite-material composition, including their generated uniform blocks.
const lightQuadShader = new Shader({ uniformSchema: lightQuadUniforms, wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${lightQuadWgsl}` });
const litSpriteWgsl = `${spriteMaterialPrologueWgsl}\n${litSpriteShader._resolveWgsl(materialUniformGroup)!}`;

const shaders: readonly ShaderEntry[] = [
  ...Object.entries(spatialLightingShaderSources).map(([name, { wgsl }]) => ({ name: `spatial lighting ${name}`, source: wgsl })),
  ...particleWgslShaderSources,
  { name: 'WebGpuVideoRenderer (external texture)', source: videoExternalShaderSource },
  { name: 'WebGpuVideoRenderer (fallback)', source: buildSpriteShaderSource(1) },
  { name: 'WebGpuTileChunkRenderer', source: tileShaderSource },
  ...particleFieldShaderSources,
  ...[...densityMediumShaderSources, ...particleTransitionShaderSources].map(({ name, wgsl }) => ({ name, source: wgsl })),
  ...vfxShaderSources.map(({ name, shader }) => ({ name, source: shader._resolveWgsl(filterUniformGroup)! })),
  { name: 'WebGpuBackend mipmap pipeline', source: mipmapWgsl },
  { name: 'WebGpuTextureNormalizer', source: textureNormalizeWgsl },
  { name: 'WebGpuBackdropBlendCompositor', source: backdropBlendCompositorWgsl },
  { name: 'WebGpuMaskCompositor', source: maskCompositorWgsl },
  { name: 'WebGpuMeshRenderer (default)', source: meshShaderSource },
  { name: 'WebGpuMeshRenderer (instanced)', source: instancedMeshShaderSource },
  // The scene module includes the native color helpers and every material pass;
  // clear and weighted composition are the renderer's two other fixed modules.
  { name: 'WebGpuSpatialRenderer (scene, shadows and weighted transparency)', source: spatialShaderSources.gpu },
  ...spatialContentShaderSources.map(({ name, wgsl }) => ({ name: `WebGpuSpatialRenderer (${name})`, source: wgsl })),
  { name: 'WebGpuSpatialRenderer (viewport clear)', source: spatialViewportClearWgsl },
  { name: 'WebGpuSpatialRenderer (weighted composite)', source: spatialCompositeWgsl },
  { name: 'WebGpuSpatialRenderer (scene color)', source: sceneColorWgsl },
  { name: 'WebGpuSpatialVisibility (reset and compaction)', source: spatialVisibilityWgsl },
  ...[...analyticGraphicsShaderSources, ...analyticGraphicsStrokeShaderSources, ...gpuGraphicsStrokeShaderSources].map(
    ({ name, wgsl }) => ({ name, source: wgsl }),
  ),
  { name: 'WebGpuOutputPass', source: outputPassShaderSource },
  // Combined exactly as `onConnect` feeds `createShaderModule`: shared struct/
  // binding declarations + both entry-point sets in one module.
  { name: 'WebGpuScalableSpriteRenderer (combined)', source: scalableSpriteShaderSource },
  // The sprite shader is generated per slot tier from the device limits
  // Every tier that can ever ship is compiled here.
  ...spriteBatchTextureSlotTiers.map(tier => ({
    name: `WebGpuSpriteRenderer (${tier} texture slots)`,
    source: buildSpriteShaderSource(tier),
  })),
  // The persistent-indexed variant is generated for the same tiers: same
  // fragment stage and same shared vertex core, fed from slot-addressed storage.
  ...spriteBatchTextureSlotTiers.map(tier => ({
    name: `WebGpuSpriteRenderer persistent-indexed (${tier} texture slots)`,
    source: buildPersistentSpriteShaderSource(tier),
  })),
  { name: 'WebGpuStencilClipper', source: stencilWriteShaderSource },
  { name: 'WebGpuTextRenderer', source: textShaderSource },
  { name: 'spriteMaterialSources spriteMaterialPrologueWgsl (custom-material prelude)', source: spriteMaterialPrologueWgsl },
  // The stock filters that declare a typed uniform schema: what a backend
  // compiles is the author's body plus the generated block, so that is what has
  // to compile.
  { name: 'BloomFilter (generated uniform block)', source: bloomThresholdShader._resolveWgsl(filterUniformGroup)! },
  { name: 'BlurFilter (generated uniform block)', source: blurShader._resolveWgsl(filterUniformGroup)! },
  { name: 'ColorMatrixFilter (generated uniform block)', source: colorMatrixShader._resolveWgsl(filterUniformGroup)! },
  { name: 'CrtFilter (generated uniform block)', source: crtShader._resolveWgsl(filterUniformGroup)! },
  { name: 'DropShadowFilter (generated uniform block)', source: dropShadowShader._resolveWgsl(filterUniformGroup)! },
  { name: 'transition gallery dissolve (generated uniform block)', source: galleryDissolveShader._resolveWgsl(filterUniformGroup)! },
  { name: 'DisplacementFilter (generated uniform block)', source: displacementShader._resolveWgsl(filterUniformGroup)! },
  { name: 'LutFilter 3D (generated uniform block)', source: lut3dShaderSource._resolveWgsl(filterUniformGroup)! },
  { name: 'LutFilter 1D (generated uniform block)', source: lutRgb1dShaderSource._resolveWgsl(filterUniformGroup)! },
  // Lighting programs include their actual material/filter declarations and
  // the native instanced-mesh or sprite prelude where their stage requires it.
  { name: 'lighting shadow march (generated uniform block)', source: shadowMarchShader._resolveWgsl(filterUniformGroup)! },
  { name: 'lighting sun shadow march (generated uniform block)', source: sunShadowMarchShader._resolveWgsl(filterUniformGroup)! },
  { name: 'lighting alpha mask (instanced)', source: alphaMaskShader._resolveWgsl(materialUniformGroup)! },
  { name: 'lighting light quad (generated uniform block, instanced)', source: lightQuadShader._resolveWgsl(materialUniformGroup)! },
  { name: 'lighting sun quad (generated uniform block, instanced)', source: sunQuadShader._resolveWgsl(materialUniformGroup)! },
  {
    name: 'lighting field emission (generated uniform block, instanced)',
    source: createFieldEmissionShader()._resolveWgsl(materialUniformGroup)!,
  },
  { name: 'lighting lit sprite (composed, generated uniform block)', source: litSpriteWgsl },
  {
    name: 'lighting lit sprite with density medium (stripped input, composed)',
    source: `${spriteMaterialPrologueWgsl}\n${densityLitSpriteShader._resolveWgsl(materialUniformGroup)!}`,
  },
  { name: 'lighting radiance cascade (composed, generated uniform block)', source: composedCascade._resolveWgsl(filterUniformGroup)! },
  {
    name: 'lighting radiance cascade with field emission (stripped input, composed)',
    source: emissionCascadeShader._resolveWgsl(filterUniformGroup)!,
  },
  {
    name: 'lighting radiance cascade with field emission and density medium (stripped input, composed)',
    source: mediumCascadeShader._resolveWgsl(filterUniformGroup)!,
  },
  ...mediumGatherShaders.map((shader, index) => ({
    name: `lighting radiance gather${index === 0 ? '' : ' with normals'} and density medium (stripped input, composed)`,
    source: shader._resolveWgsl(filterUniformGroup)!,
  })),
  { name: 'lighting radiance gather (composed, generated uniform block)', source: composedGather._resolveWgsl(filterUniformGroup)! },
  {
    name: 'lighting radiance gather with normals (composed, generated uniform block)',
    source: composedNormalGather._resolveWgsl(filterUniformGroup)!,
  },
];

// On the software (SwiftShader) adapter the WebGPU device can drop
// mid-test; treat that as an unavailable-adapter skip rather than a failure,
// matching every other WebGPU browser spec in this directory.
const isDeviceLoss = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError');

const requestTestDevice = async (): Promise<GPUDevice> => {
  const adapter = await navigator.gpu.requestAdapter();

  return adapter!.requestDevice();
};

interface CompileResult {
  readonly errorCount: number;
  readonly log: string;
}

const compileWgsl = async (device: GPUDevice, code: string): Promise<CompileResult> => {
  const module = device.createShaderModule({ code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(message => message.type === 'error');
  const log =
    info.messages.length > 0
      ? info.messages.map(message => `${message.type} ${message.lineNum}:${message.linePos} ${message.message}`).join('\n')
      : '<no messages>';

  return { errorCount: errors.length, log };
};

describe('WebGPU WGSL shader sources', () => {
  test('imports non-empty WGSL sources for every fixed createShaderModule call site', () => {
    // 10 renderer/compositor sources + the shared custom-material vertex
    // prelude; grows if a new WebGPU renderer is added.
    expect(shaders.length).toBeGreaterThanOrEqual(11);

    for (const { name, source } of shaders) {
      expect(source.length, `${name} is empty`).toBeGreaterThan(0);
    }
  });

  // One shader compile per `test()` call (rather than `test.each`) so each
  // gets its own device - matching the isolation-per-test pattern the other
  // WebGPU browser specs in this directory use (see `setupBackend` in
  // `webgpu-backdrop-blend.test.ts`), and keeping `ctx.skip` unambiguous.
  //
  // Every source is compiled twice: as authored, and as the comment-stripped
  // text the production build ships (see `shader-strip.test.ts`) - the stripped
  // form is the only one a consumer's driver ever sees.
  for (const { name, source } of shaders) {
    for (const [variant, code] of [
      ['as authored', source],
      ['stripped', stripShaderSource(source, 'wgsl')],
    ] as const) {
      test(`compiles ${name} (${variant})`, async ctx => {
        const device = await requestTestDevice();

        try {
          const { errorCount, log } = await compileWgsl(device, code);

          expect(
            errorCount,
            `${name} (${variant}) failed to compile:
${log}`,
          ).toBe(0);
        } catch (error) {
          if (isDeviceLoss(error)) {
            // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the software WebGPU adapter can drop the device mid-test
            ctx.skip('WebGPU device lost mid-test — unstable software adapter');

            return;
          }

          throw error;
        } finally {
          device.destroy();
        }
      });
    }
  }

  // ── Best-effort adapter-identity diagnostic ─────────────────────────────
  //
  // Records which adapter served the run. `GPUAdapter.info` (and the deprecated
  // async `requestAdapterInfo()` it replaced) are the only APIs that can answer
  // this from inside a test, but support and content differ across Chromium
  // versions and can be intentionally opaque for fingerprinting reasons - so this
  // is diagnostic logging only, not a pass/fail gate. The qualification preflight
  // (`pnpm qualify`) logs the same identity before the suite: on the CI runner
  // it is Chromium's bundled SwiftShader fallback adapter.
  test('logs the requested adapter identity (informational, non-blocking)', async () => {
    const adapter = await navigator.gpu.requestAdapter();
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;

    if (info) {
      console.info(
        `[webgpu-shader-compile] adapter.info: vendor="${info.vendor}" architecture="${info.architecture}" device="${info.device}" description="${info.description}"`,
      );

      return;
    }

    const legacyRequestInfo = (adapter as GPUAdapter & { requestAdapterInfo?: () => Promise<GPUAdapterInfo> }).requestAdapterInfo;

    if (typeof legacyRequestInfo === 'function') {
      const legacyInfo = await legacyRequestInfo.call(adapter);

      console.info(
        `[webgpu-shader-compile] adapter.requestAdapterInfo(): vendor="${legacyInfo.vendor}" architecture="${legacyInfo.architecture}" device="${legacyInfo.device}" description="${legacyInfo.description}"`,
      );

      return;
    }

    console.info(
      '[webgpu-shader-compile] adapter identity: neither adapter.info nor requestAdapterInfo() is available on this browser/version — cannot verify from inside the test which adapter served this run.',
    );
  });
});
