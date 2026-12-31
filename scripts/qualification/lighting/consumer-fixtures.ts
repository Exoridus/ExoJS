/** Public installed-package consumers; no source aliases or internal module imports. */
export const LIGHTING_INSTALLED_TYPES = `
import { RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d'; import { type SpatialIllumination } from '@codexo/exojs/rendering/3d';
import { ScreenSpaceLighting, type ScreenSpaceLightingMetrics, type ScreenSpaceLightingOptions, type ScreenSpaceLightingQuality, type ScreenSpaceLightingTechnique } from '@codexo/exojs/rendering/3d';

const quality: ScreenSpaceLightingQuality = 'high';
const technique: ScreenSpaceLightingTechnique = 'ray-march';
const options: ScreenSpaceLightingOptions = { quality, technique, resolutionScale: 0.5, radius: 4, thickness: 0.1 };
const light = new ScreenSpaceLighting(options);
const borrowed: SpatialIllumination = light;
const world = new Node3D();
const camera = new Camera3D({ far: 80 });
const view = new SpatialView(world, camera, { illumination: borrowed, format: TextureFormat.Rgba16F, present: false });
const destination: RenderTexture = view.texture;
const metrics: ScreenSpaceLightingMetrics = light.metrics;
const profile: readonly number[] = [metrics.rayCount, metrics.sliceCount, metrics.maxSteps];
light.enabled = false;
view.illumination = null;
void destination;
void profile;
// @ts-expect-error quality is an explicit bounded selection.
light.quality = 'ultra';
// @ts-expect-error a 2D light option is not a spatial illumination capability.
new SpatialView(world, camera, { illumination: { radius: 4 } });
view.destroy();
light.destroy();
camera.destroy();
world.destroy();
`;

export const LIGHTING_INSTALLED_RUNTIME = `
import assert from 'node:assert/strict';
import { RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { ScreenSpaceLighting } from '@codexo/exojs/rendering/3d';

const light = new ScreenSpaceLighting({ enabled: false, quality: 'high' });
const root = new Node3D();
const camera = new Camera3D({ far: 80 });
const view = new SpatialView(root, camera, { width: 64, height: 32, illumination: light, format: TextureFormat.Rgba16F, present: false });
assert(view.texture instanceof RenderTexture, 'The optional entry must share the installed Core identity.');
assert.equal(view.illumination, light);
assert.equal(light.metrics.textureBytes, 0, 'Construction does not allocate illumination targets.');
assert.equal(light.indirectTexture, null);
const version = light.version;
light.intensity = 0.5;
assert(light.version > version);
view.destroy();
assert.equal(light.destroyed, false, 'The view borrows its illumination.');
assert.equal(camera.destroyed, false);
assert.equal(root.destroyed, false);
light.destroy();
light.destroy();
assert.equal(light.destroyed, true);
assert.throws(() => { light.enabled = true; }, /destroyed/);
camera.destroy();
root.destroy();
console.log('installed-spatial-lighting-runtime: passed');
`;
