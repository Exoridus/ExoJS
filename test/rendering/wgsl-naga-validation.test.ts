/**
 * Independent WGSL validation with Naga, the wgpu front end.
 *
 * The WebGPU browser lane compiles every one of these sources against Dawn,
 * which means Tint. Firefox's WebGPU implementation is wgpu, which means Naga -
 * a second, independently written WGSL front end whose accepted language is
 * measurably narrower. `browser-webgpu-firefox` exists for exactly that reason,
 * but it needs a headed session with a real display, so CI runs it
 * non-blocking and without an adapter (see the `unit` lane in `scripts/ci/lanes.ts`). Nothing that
 * blocks a merge currently sees WGSL through anything but Tint.
 *
 * A concrete instance of the gap: a function taking a
 * `ptr<storage, f32, read_write>` parameter (WGSL's unrestricted pointer
 * parameters) compiles with zero errors in Chromium and is rejected outright by
 * Naga. Such a shader would pass every gate in this repository and fail for
 * every Firefox user.
 *
 * This spec closes it without a browser: the same composed sources the WebGPU
 * compile suite feeds to `createShaderModule`, in both the authored and the
 * production-stripped form, handed to the `naga` binary.
 *
 * It validates rather than translates - no backend output is requested - so a
 * construct Naga can represent but not lower to, say, Metal is not reported
 * here. Accepting the WGSL is the contract that matters to a Firefox user.
 *
 * The binary is not an npm dependency. Install it with
 * `cargo install naga-cli --version 26.0.0 --locked`, or point `EXOJS_NAGA` at
 * an existing one. Without it every case skips; `EXOJS_REQUIRE_NAGA=1` turns
 * the absence into a failure, which is how CI runs it.
 */
import { spawnSync } from 'node:child_process';

import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test } from 'vitest';

import { bloomThresholdShader } from '#rendering/filters/BloomFilter';
import { colorMatrixShader } from '#rendering/filters/ColorMatrixFilter';
import { crtShader } from '#rendering/filters/CrtFilter';
import { dropShadowShader } from '#rendering/filters/DropShadowFilter';
import { INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';
import { spriteMaterialPrologueWgsl } from '#rendering/sprite/materialSources';
import { filterUniformGroup, materialUniformGroup } from '#rendering/uniforms/uniformLayout';
import { compositorShaderSource as backdropBlendCompositorWgsl } from '#rendering/webgpu/WebGpuBackdropBlendCompositor';
import { mipmapWgsl } from '#rendering/webgpu/WebGpuBackend';
import { compositorShaderSource as maskCompositorWgsl } from '#rendering/webgpu/WebGpuMaskCompositor';
import { instancedMeshShaderSource, meshShaderSource } from '#rendering/webgpu/WebGpuMeshRenderer';
import { scalableSpriteShaderSource } from '#rendering/webgpu/WebGpuScalableSpriteRenderer';
import {
  buildPersistentSpriteShaderSource,
  buildSpriteShaderSource,
  spriteBatchTextureSlotTiers,
} from '#rendering/webgpu/WebGpuSpriteRenderer';
import { stencilWriteShaderSource } from '#rendering/webgpu/WebGpuStencilClipper';
import { textShaderSource } from '#rendering/webgpu/WebGpuTextRenderer';
import { textureNormalizeWgsl } from '#rendering/webgpu/WebGpuTextureNormalizer';

import { galleryDissolveShader } from '../../examples/shared/gallery-transitions';
import { alphaMaskShader } from '../../packages/exojs-lighting/src/backends/alphaMask';
import { lightQuadUniforms, sunQuadShader } from '../../packages/exojs-lighting/src/backends/FrameLightingBackend';
import lightQuadWgsl from '../../packages/exojs-lighting/src/backends/shaders/light-quad.wgsl';
import { shadowMarchShader, sunShadowMarchShader } from '../../packages/exojs-lighting/src/backends/shadowMarch';
import { createFieldEmissionShader } from '../../packages/exojs-lighting/src/FieldEmission';
import { litSpriteShader } from '../../packages/exojs-lighting/src/LitMaterial';
import sceneColorWgsl from '../../packages/exojs-spatial/src/rendering/shaders/sceneColor.wgsl';
import spatialVisibilityWgsl from '../../packages/exojs-spatial/src/rendering/shaders/spatialVisibility.wgsl';
import spatialViewportClearWgsl from '../../packages/exojs-spatial/src/rendering/shaders/viewportClear.wgsl';
import spatialCompositeWgsl from '../../packages/exojs-spatial/src/rendering/shaders/wboitComposite.wgsl';
import { spatialShaderSources } from '../../packages/exojs-spatial/src/rendering/spatialShaderSources';
import { tileShaderSource } from '../../packages/exojs-tilemap/src/webgpu/WebGpuTileChunkRenderer';
import { analyticGraphicsShaderSources } from './analyticGraphicsShaderSources';
import { analyticGraphicsStrokeShaderSources } from './analyticGraphicsStrokeShaderSources';
import { densityMediumShaderSources } from './densityMediumShaderSources';
import { gpuGraphicsStrokeShaderSources } from './gpuGraphicsStrokeShaderSources';
import { particleWgslShaderSources } from './particleShaderSources';
import { particleTransitionShaderSources } from './particleTransitionShaderSources';
import { spatialContentShaderSources } from './spatialContentShaderSources';
import { spatialLightingShaderSources } from './spatialLightingShaderSources';
import { particleFieldShaderSources, vfxShaderSources } from './vfxShaderSources';

// Match FrameLightingBackend's instanced material and WebGpuSpriteRenderer's
// custom sprite-material composition, including their generated uniform blocks.
const lightQuadShader = new Shader({ uniformSchema: lightQuadUniforms, wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${lightQuadWgsl}` });
const litSpriteWgsl = `${spriteMaterialPrologueWgsl}\n${litSpriteShader._resolveWgsl(materialUniformGroup)!}`;

/** Kept in step with the entries in `test/rendering/browser/webgpu-shader-compile.test.ts`. */
const shaders: ReadonlyArray<readonly [name: string, source: string]> = [
  ...Object.entries(spatialLightingShaderSources).map(([name, { wgsl }]): readonly [string, string] => [`spatial lighting ${name}`, wgsl]),
  ...particleFieldShaderSources.map(({ name, source }): readonly [string, string] => [name, source]),
  ...[...densityMediumShaderSources, ...particleTransitionShaderSources].map(({ name, wgsl }): readonly [string, string] => [name, wgsl]),
  ...particleWgslShaderSources.map(({ name, source }): readonly [string, string] => [name, source]),
  ...vfxShaderSources.map(({ name, shader }): readonly [string, string] => [name, shader._resolveWgsl(filterUniformGroup)!]),
  ['WebGpuBackend mipmap pipeline', mipmapWgsl],
  ['WebGpuTileChunkRenderer', tileShaderSource],
  // texture_external is covered by Dawn. The fallback uses ordinary 2D sampling.
  ['WebGpuVideoRenderer (fallback)', buildSpriteShaderSource(1)],
  ['WebGpuTextureNormalizer', textureNormalizeWgsl],
  ['WebGpuBackdropBlendCompositor', backdropBlendCompositorWgsl],
  ['WebGpuMaskCompositor', maskCompositorWgsl],
  ['WebGpuMeshRenderer (default)', meshShaderSource],
  ['WebGpuMeshRenderer (instanced)', instancedMeshShaderSource],
  ['WebGpuSpatialRenderer (scene, shadows and weighted transparency)', spatialShaderSources.gpu],
  ...spatialContentShaderSources.map(({ name, wgsl }): readonly [string, string] => [`WebGpuSpatialRenderer (${name})`, wgsl]),
  ['WebGpuSpatialRenderer (viewport clear)', spatialViewportClearWgsl],
  ['WebGpuSpatialRenderer (weighted composite)', spatialCompositeWgsl],
  ['WebGpuSpatialRenderer (scene color)', sceneColorWgsl],
  ['WebGpuSpatialVisibility (reset and compaction)', spatialVisibilityWgsl],
  ...[...analyticGraphicsShaderSources, ...analyticGraphicsStrokeShaderSources, ...gpuGraphicsStrokeShaderSources].map(
    ({ name, wgsl }): readonly [string, string] => [name, wgsl],
  ),
  ['WebGpuScalableSpriteRenderer (combined)', scalableSpriteShaderSource],
  ...spriteBatchTextureSlotTiers.map((tier): readonly [string, string] => [
    `WebGpuSpriteRenderer (${tier} texture slots)`,
    buildSpriteShaderSource(tier),
  ]),
  ...spriteBatchTextureSlotTiers.map((tier): readonly [string, string] => [
    `WebGpuSpriteRenderer persistent-indexed (${tier} texture slots)`,
    buildPersistentSpriteShaderSource(tier),
  ]),
  ['WebGpuStencilClipper', stencilWriteShaderSource],
  ['WebGpuTextRenderer', textShaderSource],
  ['spriteMaterialSources spriteMaterialPrologueWgsl (custom-material prelude)', spriteMaterialPrologueWgsl],
  // The stock filters that declare a typed uniform schema: what a backend
  // compiles is the author's body plus the generated block, so that is what has
  // to validate.
  ['BloomFilter (generated uniform block)', bloomThresholdShader._resolveWgsl(filterUniformGroup)!],
  ['ColorMatrixFilter (generated uniform block)', colorMatrixShader._resolveWgsl(filterUniformGroup)!],
  ['CrtFilter (generated uniform block)', crtShader._resolveWgsl(filterUniformGroup)!],
  ['DropShadowFilter (generated uniform block)', dropShadowShader._resolveWgsl(filterUniformGroup)!],
  ['transition gallery dissolve (generated uniform block)', galleryDissolveShader._resolveWgsl(filterUniformGroup)!],
  ['lighting shadow march (generated uniform block)', shadowMarchShader._resolveWgsl(filterUniformGroup)!],
  ['lighting sun shadow march (generated uniform block)', sunShadowMarchShader._resolveWgsl(filterUniformGroup)!],
  ['lighting alpha mask (instanced)', alphaMaskShader._resolveWgsl(materialUniformGroup)!],
  ['lighting light quad (generated uniform block, instanced)', lightQuadShader._resolveWgsl(materialUniformGroup)!],
  ['lighting sun quad (generated uniform block, instanced)', sunQuadShader._resolveWgsl(materialUniformGroup)!],
  ['lighting field emission (generated uniform block, instanced)', createFieldEmissionShader()._resolveWgsl(materialUniformGroup)!],
  ['lighting lit sprite (composed, generated uniform block)', litSpriteWgsl],
];

const nagaBinary = process.env['EXOJS_NAGA'] ?? 'naga';
const nagaRequired = process.env['EXOJS_REQUIRE_NAGA'] === '1';

interface NagaResult {
  readonly valid: boolean;
  readonly log: string;
}

/**
 * Validates one source, or returns `null` when the binary is not installed.
 *
 * Naga reads the module from stdin; `--stdin-file-path` only supplies the name
 * its diagnostics are anchored to. Requesting no output file leaves it at
 * parse plus validate, which is the whole point here.
 */
const validate = (name: string, source: string): NagaResult | null => {
  const result = spawnSync(nagaBinary, ['--stdin-file-path', `${name}.wgsl`], { input: source, encoding: 'utf8' });

  if (result.error) {
    const missing = (result.error as NodeJS.ErrnoException).code === 'ENOENT';

    if (missing && !nagaRequired) {
      return null;
    }

    throw new Error(
      `Could not run the Naga validator (\`${nagaBinary}\`): ${result.error.message}\n` +
        'Install it with `cargo install naga-cli --version 26.0.0 --locked`, or set EXOJS_NAGA to an existing binary.',
    );
  }

  return { valid: result.status === 0, log: `${result.stdout}${result.stderr}`.trim() };
};

describe('WGSL sources validate under Naga', () => {
  for (const [name, source] of shaders) {
    for (const [variant, code] of [
      ['as authored', source],
      ['stripped', stripShaderSource(source, 'wgsl')],
    ] as const) {
      test(`validates ${name} (${variant})`, ctx => {
        const result = validate(`${name} ${variant}`, code);

        if (result === null) {
          // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: the validator is an optional local install, and CI sets EXOJS_REQUIRE_NAGA
          ctx.skip("Naga is not installed; see this file's header for how to install it.");

          return;
        }

        expect(result.valid, `${name} (${variant}) was rejected by Naga:\n${result.log}`).toBe(true);
      });
    }
  }
});
