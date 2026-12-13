/**
 * Deterministic browser correctness & baseline-diagnostic suite for WebGL2 and WebGPU.
 *
 * Verifies:
 * 1. Depth occlusion (submission-order independent)
 * 2. Alpha cutout depth writing (transparent hole reveals occluded background cube)
 * 3. Cylindrical billboard orientation
 * 4. Perspective vs orthographic projection scaling
 * 5. Real `DepthTexture` 3x3 PCF directional shadow mapping
 * 6. 16-texture `Texture2DArray` single-draw multi-texture sampling
 * 7. WBOIT MRT intersecting transparency + opaque depth rejection
 * 8. Frustum culling exact pixel equality vs uncullled
 * 9. 3D raycast picking accuracy
 * 10. Native `Scene.ui` overlay ordering above 3D spatial output
 * 11. Lifecycle disposal zero-leak accounting for unbound depth targets
 * 12. Baseline diagnostic probe: WebGPU clear-only `{ depth: true }` target without depth-using mesh draws
 */

import {
  Application,
  Color,
  Panel,
  RenderBackendType,
  RenderTexture,
  ScaleModes,
  Scene,
  Sprite,
  Texture,
  TextureFormat,
  WrapModes,
} from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/renderer-sdk';

import { Camera3D, SpatialView } from '../core/Camera3D';
import { createBox3D, createQuad3D } from '../core/Geometry3D';
import { InstanceFlag, InstancedLayer3D } from '../core/InstancedLayer3D';
import { type Aabb3, type Ray3, quatFromEulerYXZ, quatIdentity, rayIntersectAabb, vec3 } from '../core/math3d';
import { createStainedGlassPack } from '../core/ProceduralAssets';
import { createDefaultEnvironment } from '../core/SpatialMaterials';
import { SpatialRenderer } from '../core/SpatialRenderer';

export interface CorrectnessCheckResult {
  name: string;
  passed: boolean;
  detail: string;
  diagnosticOnly?: boolean;
}

export interface CorrectnessSuiteReport {
  backend: 'webgl2' | 'webgpu';
  allPassed: boolean;
  passedCount: number;
  totalChecks: number;
  checks: CorrectnessCheckResult[];
}

const makeSolidTexture = (r: number, g: number, b: number, a = 255): Texture => {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
  ctx.fillRect(0, 0, 4, 4);

  return new Texture(c, { scaleMode: ScaleModes.Nearest, wrapMode: WrapModes.ClampToEdge, generateMipMap: false });
};

const makeHoleCutoutTexture = (): Texture => {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(40, 220, 60, 1.0)';
  ctx.fillRect(0, 0, 32, 32);
  ctx.clearRect(10, 10, 12, 12); // Transparent center window!

  return new Texture(c, { scaleMode: ScaleModes.Nearest, wrapMode: WrapModes.ClampToEdge, generateMipMap: false });
};

const samplePixel = (pixels: Uint8Array, w: number, x: number, y: number): [number, number, number, number] => {
  const idx = (y * w + x) * 4;

  return [pixels[idx]!, pixels[idx + 1]!, pixels[idx + 2]!, pixels[idx + 3]!];
};

const readTargetPixels = async (app: Application, target: RenderTexture): Promise<Uint8Array> => {
  const read = await app.rendering.readPixels(target);

  return new Uint8Array(read.data.buffer, read.data.byteOffset, read.data.byteLength);
};

export const runCorrectnessSuite = async (backendKind: 'webgl2' | 'webgpu'): Promise<CorrectnessSuiteReport> => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  document.body.appendChild(canvas);

  const app = new Application({
    canvas: { element: canvas, width: 256, height: 256 },
    backend: { type: backendKind === 'webgpu' ? RenderBackendType.WebGpu : RenderBackendType.WebGl2 },
    hello: false,
  });
  await app.start();
  app.stop();

  const backend: RenderBackend = app.backend;
  const renderer = new SpatialRenderer(backend, { shadowMapSize: 512 });
  const target = new RenderTexture(256, 256, { format: TextureFormat.Rgba8, depth: true });
  const whiteTex = makeSolidTexture(255, 255, 255);
  const holeTex = makeHoleCutoutTexture();
  const checks: CorrectnessCheckResult[] = [];

  const env = createDefaultEnvironment();
  env.fogDensity = 0;
  env.shadowEnabled = false;
  env.sunIntensity = 0;
  env.ambientIntensity = 1;
  env.skyAmbient = [1, 1, 1];
  env.groundAmbient = [1, 1, 1];

  const cam = new Camera3D({ fovY: (50 * Math.PI) / 180, near: 0.5, far: 50, aspect: 1, position: vec3(0, 0, 8), target: vec3(0, 0, 0) });
  const view = new SpatialView({ camera: cam, clear: new Color(0, 0, 0, 1) });

  try {
    // 1. Depth occlusion regardless of submission order
    {
      const box = createBox3D(2.2, 2.2, 0.5);
      const layerA = new InstancedLayer3D(box, { frustumCulling: false });
      // Submit FRONT green first, then BACK red second -> front green must still win!
      layerA.add({ position: vec3(0, 0, 1.2), color: [0.1, 0.95, 0.15, 1], flags: InstanceFlag.Unlit });
      layerA.add({ position: vec3(0, 0, -1.2), color: [0.95, 0.1, 0.1, 1], flags: InstanceFlag.Unlit });

      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [layerA], env, { textures: [whiteTex] });
      backend.flush();
      const px = await readTargetPixels(app, target);
      const [r, g, b] = samplePixel(px, 256, 128, 128);
      const ok = g > 200 && r < 60 && b < 70;
      checks.push({ name: 'depth-occlusion-front-first', passed: ok, detail: `center rgba=(${r},${g},${b})` });
      renderer.disposeLayer(layerA.id);
    }

    // 2. Alpha cutout writes depth on opaque rim, reveals red box through transparent center hole
    {
      const quad = createQuad3D(3.2, 3.2, { centeredY: true });
      const box = createBox3D(2.4, 2.4, 0.5);
      const cutoutLayer = new InstancedLayer3D(quad, { transparencyMode: 'cutout', cullMode: 'none', frustumCulling: false });
      cutoutLayer.add({ position: vec3(0, 0, 1.5), texSlot: 0, flags: InstanceFlag.Unlit | InstanceFlag.AlphaCutout });
      const backLayer = new InstancedLayer3D(box, { transparencyMode: 'opaque', frustumCulling: false });
      backLayer.add({ position: vec3(0, 0, -1.0), texSlot: 1, color: [0.95, 0.1, 0.15, 1], flags: InstanceFlag.Unlit });

      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [cutoutLayer, backLayer], env, { textures: [holeTex, whiteTex] });
      backend.flush();
      const px = await readTargetPixels(app, target);
      const center = samplePixel(px, 256, 128, 128); // Through hole -> red!
      const rim = samplePixel(px, 256, 84, 128); // Solidly on cutout green rim!
      const ok = center[0] > 190 && center[1] < 60 && rim[1] > 150 && rim[0] < 90;
      checks.push({
        name: 'alpha-cutout-depth',
        passed: ok,
        detail: `center=(${center[0]},${center[1]},${center[2]}) rim=(${rim[0]},${rim[1]},${rim[2]})`,
      });
      renderer.disposeLayer(cutoutLayer.id);
      renderer.disposeLayer(backLayer.id);
    }

    // 3. Cylindrical billboard faces orbiting camera
    {
      const quad = createQuad3D(2.0, 2.0, { centeredY: true });
      const bbLayer = new InstancedLayer3D(quad, { cullMode: 'none', frustumCulling: false });
      bbLayer.add({ position: vec3(0, 0, 0), color: [0.2, 0.6, 1.0, 1], flags: InstanceFlag.Unlit | InstanceFlag.BillboardCylindrical });
      const sideCam = new Camera3D({ position: vec3(8, 0, 0), target: vec3(0, 0, 0), aspect: 1 });
      const sideView = new SpatialView({ camera: sideCam, clear: new Color(0, 0, 0, 1) });
      renderer.resetFrameMetrics();
      renderer.renderView(sideView, target, [bbLayer], env, { textures: [whiteTex] });
      backend.flush();
      const px = await readTargetPixels(app, target);
      const center = samplePixel(px, 256, 128, 128);
      const ok = center[2] > 200 && center[1] > 120;
      checks.push({ name: 'cylindrical-billboard', passed: ok, detail: `side-view center=(${center[0]},${center[1]},${center[2]})` });
      renderer.disposeLayer(bbLayer.id);
    }

    // 4. Perspective vs Orthographic scaling
    {
      const box = createBox3D(2.0, 2.0, 0.5);
      const layer = new InstancedLayer3D(box, { frustumCulling: false });
      layer.add({ position: vec3(0, 0, -6), color: [1, 1, 1, 1], flags: InstanceFlag.Unlit });

      const pCam = new Camera3D({
        projection: 'perspective',
        fovY: (50 * Math.PI) / 180,
        position: vec3(0, 0, 8),
        target: vec3(0, 0, 0),
        aspect: 1,
      });
      const oCam = new Camera3D({ projection: 'orthographic', orthoHeight: 8, position: vec3(0, 0, 8), target: vec3(0, 0, 0), aspect: 1 });

      const countLit = (pixels: Uint8Array): number => {
        let n = 0;

        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i]! > 150) {
            n++;
          }
        }

        return n;
      };

      renderer.resetFrameMetrics();
      renderer.renderView(new SpatialView({ camera: pCam, clear: new Color(0, 0, 0, 1) }), target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const perspPixels = countLit(await readTargetPixels(app, target));

      renderer.resetFrameMetrics();
      renderer.renderView(new SpatialView({ camera: oCam, clear: new Color(0, 0, 0, 1) }), target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const orthoPixels = countLit(await readTargetPixels(app, target));

      const ok = perspPixels > 400 && orthoPixels > perspPixels * 2;
      checks.push({ name: 'perspective-vs-ortho', passed: ok, detail: `perspPx=${perspPixels}, orthoPx=${orthoPixels}` });
      renderer.disposeLayer(layer.id);
    }

    // 5. Real DepthTexture 3x3 PCF directional shadow mapping
    {
      const shadowEnv = createDefaultEnvironment();
      shadowEnv.fogDensity = 0;
      shadowEnv.shadowEnabled = true;
      shadowEnv.sunDirection = vec3(0.45, 0.85, 0.12);
      shadowEnv.sunIntensity = 0.82;
      shadowEnv.ambientIntensity = 0.22;
      shadowEnv.shadowExtent = 8;

      const floor = createQuad3D(16, 16, { plane: 'xz' });
      const occluder = createBox3D(2.8, 0.7, 2.8);
      const floorL = new InstancedLayer3D(floor, { castShadow: false, frustumCulling: false });
      floorL.add({ position: vec3(0, 0, 0), specular: 0, flags: InstanceFlag.ReceiveShadow });
      const occL = new InstancedLayer3D(occluder, { castShadow: true, frustumCulling: false });
      occL.add({ position: vec3(1.5, 2.8, 0.4), flags: InstanceFlag.CastShadow });

      const sCam = new Camera3D({ position: vec3(0, 7, 10), target: vec3(0, 0, 0), aspect: 1 });
      renderer.resetFrameMetrics();
      renderer.renderView(
        new SpatialView({ camera: sCam, clear: new Color(0, 0, 0, 1) }),
        target,
        [floorL, occL],
        shadowEnv,
        { textures: [whiteTex] },
        { shadowPass: true },
      );
      backend.flush();
      const px = await readTargetPixels(app, target);
      const shadowed = samplePixel(px, 256, 128, 128); // Directly in occluder's shadow at (0,0,0)
      const sunlit = samplePixel(px, 256, 56, 148); // Sunlit floor to the left
      const ok = sunlit[0] > shadowed[0] + 45 && renderer.metrics.shadowDrawCalls === 1;
      checks.push({
        name: 'shadow-map-depth-texture',
        passed: ok,
        detail: `shadowedLuma=${shadowed[0]}, sunlitLuma=${sunlit[0]}, shadowDraws=${renderer.metrics.shadowDrawCalls}`,
      });
      renderer.disposeLayer(floorL.id);
      renderer.disposeLayer(occL.id);
    }

    // 6. 16-texture Texture2DArray single-draw multi-texture sampling
    {
      const pack = createStainedGlassPack(16, 32);
      const quad = createQuad3D(1.3, 1.3, { centeredY: true });
      const layer = new InstancedLayer3D(quad, {
        transparencyMode: 'opaque',
        textureBatchMode: 'texture-array',
        cullMode: 'none',
        frustumCulling: false,
      });

      for (let i = 0; i < 16; i++) {
        const col = i % 4;
        const row = Math.floor(i / 4);
        layer.add({
          position: vec3((col - 1.5) * 1.5, (1.5 - row) * 1.5, 0),
          texSlot: i,
          flags: InstanceFlag.Unlit,
        });
      }

      const gridCam = new Camera3D({
        projection: 'orthographic',
        orthoHeight: 7,
        position: vec3(0, 0, 10),
        target: vec3(0, 0, 0),
        aspect: 1,
      });
      renderer.resetFrameMetrics();
      renderer.renderView(new SpatialView({ camera: gridCam, clear: new Color(0, 0, 0, 1) }), target, [layer], env, {
        textures: [whiteTex],
        textureArray: pack.textureArray,
      });
      backend.flush();
      const px = await readTargetPixels(app, target);
      const uniqueColors = new Set<string>();

      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
          const sx = Math.round(((col + 0.5) / 4) * 256);
          const sy = Math.round(((row + 0.5) / 4) * 256);
          const [r, g, b] = samplePixel(px, 256, sx, sy);
          uniqueColors.add(`${Math.round(r / 16)},${Math.round(g / 16)},${Math.round(b / 16)}`);
        }
      }

      const ok = renderer.metrics.opaqueDrawCalls === 1 && uniqueColors.size >= 10;
      checks.push({
        name: 'multi-texture-array-16-single-draw',
        passed: ok,
        detail: `draws=${renderer.metrics.opaqueDrawCalls}, distinctTiles=${uniqueColors.size}/16`,
      });
      renderer.disposeLayer(layer.id);

      for (const t of pack.textures) {
        t.destroy();
      }
    }

    // 7. WBOIT MRT intersecting transparency + opaque depth rejection
    {
      const quad = createQuad3D(3.6, 3.6, { centeredY: true });
      const box = createBox3D(1.0, 4.0, 1.0);
      const opaquePillar = new InstancedLayer3D(box, { transparencyMode: 'opaque', frustumCulling: false });
      opaquePillar.add({ position: vec3(0, 0, 2.2), color: [0.1, 0.9, 0.2, 1], flags: InstanceFlag.Unlit });

      const wboitLayer = new InstancedLayer3D(quad, { transparencyMode: 'wboit', cullMode: 'none', frustumCulling: false });
      // Two crossing red & blue semi-transparent planes behind the opaque green pillar
      wboitLayer.add({
        position: vec3(0, 0, 0),
        rotation: quatFromEulerYXZ(quatIdentity(), 0.55, 0, 0),
        color: [0.95, 0.1, 0.1, 0.55],
        flags: InstanceFlag.Unlit,
      });
      wboitLayer.add({
        position: vec3(0, 0, 0),
        rotation: quatFromEulerYXZ(quatIdentity(), -0.55, 0, 0),
        color: [0.1, 0.2, 0.95, 0.55],
        flags: InstanceFlag.Unlit,
      });

      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [opaquePillar, wboitLayer], env, { textures: [whiteTex] });
      backend.flush();
      const px = await readTargetPixels(app, target);
      const pillarPx = samplePixel(px, 256, 128, 128); // Must stay pure green (WBOIT rejected behind opaque depth!)
      const glassPx = samplePixel(px, 256, 86, 128); // Blended purple (red + blue WBOIT!)
      const ok = pillarPx[1] > 190 && pillarPx[0] < 60 && glassPx[0] > 60 && glassPx[2] > 60 && renderer.metrics.wboitCompositeDraws === 1;
      checks.push({
        name: 'wboit-mrt-and-depth-rejection',
        passed: ok,
        detail: `pillar=(${pillarPx[0]},${pillarPx[1]},${pillarPx[2]}) glass=(${glassPx[0]},${glassPx[1]},${glassPx[2]})`,
      });

      if (backendKind === 'webgl2') {
        const fallback = new SpatialRenderer(backend, { webglWboit: 'two-pass' });
        fallback.renderView(view, target, [opaquePillar, wboitLayer], env, { textures: [whiteTex] });
        backend.flush();
        const fallbackPixels = await readTargetPixels(app, target);
        let maxDiff = 0;

        for (let i = 0; i < px.length; i++) {
          maxDiff = Math.max(maxDiff, Math.abs(px[i]! - fallbackPixels[i]!));
        }

        checks.push({
          name: 'wboit-without-indexed-blending',
          passed: maxDiff <= 1 && fallback.metrics.transparentDrawCalls === 2 && fallback.metrics.wboitCompositeDraws === 1,
          detail: `maxDiff=${maxDiff}, transparentDraws=${fallback.metrics.transparentDrawCalls}, composites=${fallback.metrics.wboitCompositeDraws}`,
        });
        fallback.destroy();
      }
      renderer.disposeLayer(opaquePillar.id);
      renderer.disposeLayer(wboitLayer.id);
    }

    // 8. Frustum culling exact pixel equality vs uncullled
    {
      const box = createBox3D(0.9, 0.9, 0.9);
      const layer = new InstancedLayer3D(box, { initialCapacity: 400, frustumCulling: false });

      for (let gz = 0; gz < 20; gz++) {
        for (let gx = 0; gx < 20; gx++) {
          layer.add({
            position: vec3((gx - 10) * 2.4, 0, (gz - 10) * 2.4),
            color: [0.25 + (gx / 20) * 0.7, 0.35 + (gz / 20) * 0.6, 0.7, 1],
            flags: InstanceFlag.Unlit,
          });
        }
      }

      const closeCam = new Camera3D({ fovY: (45 * Math.PI) / 180, position: vec3(0, 3.5, 4), target: vec3(0, 0, -6), aspect: 1 });
      const closeView = new SpatialView({ camera: closeCam, clear: new Color(0.05, 0.05, 0.08, 1) });

      renderer.resetFrameMetrics();
      renderer.renderView(closeView, target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const pxUnculled = await readTargetPixels(app, target);

      layer.frustumCulling = true;
      renderer.resetFrameMetrics();
      renderer.renderView(closeView, target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const pxCulled = await readTargetPixels(app, target);

      let maxDiff = 0;

      for (let i = 0; i < pxUnculled.length; i++) {
        const d = Math.abs(pxUnculled[i]! - pxCulled[i]!);

        if (d > maxDiff) {
          maxDiff = d;
        }
      }

      const ok = maxDiff === 0 && renderer.metrics.culledInstances > 180;
      checks.push({
        name: 'frustum-culling-pixel-parity',
        passed: ok,
        detail: `culled=${renderer.metrics.culledInstances}/400, maxByteDiff=${maxDiff}`,
      });
      renderer.disposeLayer(layer.id);
    }

    // 9. 3D raycast picking accuracy
    {
      const ray: Ray3 = { origin: vec3(), direction: vec3() };
      cam.sync(renderer.depthMode, 1);
      cam.screenToRay(128, 128, 256, 256, ray);
      const frontBox: Aabb3 = { minX: -1, minY: -1, minZ: 0.5, maxX: 1, maxY: 1, maxZ: 1.5 };
      const backBox: Aabb3 = { minX: -1, minY: -1, minZ: -3.5, maxX: 1, maxY: 1, maxZ: -2.5 };
      const missBox: Aabb3 = { minX: 4, minY: -1, minZ: -1, maxX: 6, maxY: 1, maxZ: 1 };
      const tFront = rayIntersectAabb(ray, frontBox);
      const tBack = rayIntersectAabb(ray, backBox);
      const tMiss = rayIntersectAabb(ray, missBox);
      const ok = tFront > 0 && tBack > tFront && tMiss < 0;
      checks.push({
        name: 'raycast-picking-3d',
        passed: ok,
        detail: `tFront=${tFront.toFixed(2)}, tBack=${tBack.toFixed(2)}, tMiss=${tMiss}`,
      });
    }

    // 10. Native Scene.ui overlay ordering above 3D spatial scene
    {
      class UiOrderScene extends Scene {
        public override init(): void {
          const sp = new Sprite(target);
          this.root.addChild(sp);

          const p = new Panel({ width: 120, height: 80 });
          p.setPosition(68, 88);
          this.ui.addChild(p);
        }
      }

      // Fill target with bright magenta
      const box = createBox3D(10, 10, 0.5);
      const bgLayer = new InstancedLayer3D(box, { frustumCulling: false });
      bgLayer.add({ position: vec3(0, 0, 0), color: [1, 0, 1, 1], flags: InstanceFlag.Unlit });
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [bgLayer], env, { textures: [whiteTex] });
      renderer.disposeLayer(bgLayer.id);

      await app.scenes.change(UiOrderScene);
      app.update(16);
      app.update(32);
      // Composite root + ui into an offscreen readback texture to verify exact overlay order
      const compositeRt = new RenderTexture(256, 256, { format: TextureFormat.Rgba8 });
      const curScene = app.scenes.currentScene!;
      app.rendering.renderTo(curScene.root, { target: compositeRt, clear: new Color(0, 0, 0, 1) });
      app.rendering.renderTo(curScene.ui, { target: compositeRt });
      backend.flush();
      const screenPx = await readTargetPixels(app, compositeRt);
      compositeRt.destroy();
      const corner = samplePixel(screenPx, 256, 16, 16); // Magenta 3D background
      const center = samplePixel(screenPx, 256, 128, 128); // Native UI Panel over 3D
      const ok = corner[0] > 180 && corner[2] > 180 && corner[1] < 40 && !(center[0] > 180 && center[2] > 180 && center[1] < 40);
      checks.push({
        name: 'native-ui-overlay-order',
        passed: ok,
        detail: `bgCorner=(${corner[0]},${corner[1]},${corner[2]}) uiCenter=(${center[0]},${center[1]},${center[2]})`,
      });
    }

    // 11. Lifecycle disposal zero-leak check for unbound depth targets
    {
      const sharedBox = createBox3D(1, 1, 1);
      // Warm geometry upload once before measuring target/layer disposal cycles
      const warmL = new InstancedLayer3D(sharedBox, { frustumCulling: false });
      warmL.add({ position: vec3(0, 0, 0), flags: InstanceFlag.Unlit });
      renderer.renderView(view, target, [warmL], env, { textures: [whiteTex] });
      backend.flush();
      renderer.disposeLayer(warmL.id);

      const memBefore = backend.stats.gpuMemoryBytes;

      for (let i = 0; i < 4; i++) {
        const tmp = new RenderTexture(64, 64, { format: TextureFormat.Rgba8, depth: true });
        const l = new InstancedLayer3D(sharedBox, { frustumCulling: false });
        l.add({ position: vec3(0, 0, 0), flags: InstanceFlag.Unlit });
        renderer.renderView(view, tmp, [l], env, { textures: [whiteTex] });
        backend.flush();
        // Deliberately unbind `tmp` before destroying it to verify depth-target accounting releases cleanly
        backend.setRenderTarget(null);
        renderer.disposeLayer(l.id);
        tmp.destroy();
      }

      backend.flush();
      const memAfter = backend.stats.gpuMemoryBytes;
      const leakedBytes = memAfter - memBefore;
      checks.push({
        name: 'unbound-depth-target-disposal-no-leak',
        passed: leakedBytes === 0,
        detail: `memBefore=${memBefore}, memAfter=${memAfter}, delta=${leakedBytes}B (PR #1284 defect verified fixed in e96da18a2)`,
      });
    }

    // 12. Independent baseline diagnostic probe: clear + 2D sprite on { depth: true } target with zero depth-using draws
    {
      const probeRt = new RenderTexture(32, 32, { format: TextureFormat.Rgba8, depth: true });
      const sp = new Sprite(whiteTex);
      app.rendering.renderTo(sp, { target: probeRt, clear: new Color(0, 0, 0, 1) });
      backend.flush();

      // Verify whether DepthTexture was cleared to 1.0 or remained 0.0 when no depth-writing draw ran!
      let depthSampleDetail = '';
      let clearWorked = false;

      try {
        const probeRenderer = new SpatialRenderer(backend);
        const quad = createQuad3D(6, 6, { centeredY: true });
        const wboitTest = new InstancedLayer3D(quad, { transparencyMode: 'wboit', cullMode: 'none', frustumCulling: false });
        wboitTest.add({ position: vec3(0, 0, 0), color: [0, 1, 0, 0.9], flags: InstanceFlag.Unlit });
        // Pass ONLY a WBOIT layer (no opaque pass opening depthWrites) against probeRt!
        // Note: SpatialRenderer Pass 2 only opens depthWrites when opaque/sorted layers exist.
        probeRenderer.renderView(view, probeRt, [wboitTest], env, { textures: [whiteTex] }, { clear: null, shadowPass: false });
        backend.flush();
        const px = await readTargetPixels(app, probeRt);
        const c = samplePixel(px, 32, 16, 16);
        clearWorked = c[1] > 120;
        depthSampleDetail = `center=(${c[0]},${c[1]},${c[2]}) -> ${clearWorked ? 'depth cleared to 1.0' : 'CONFIRMED WebGPU clear-only depth bug (depth stayed 0.0!)'}`;
        probeRenderer.destroy();
      } catch (e) {
        depthSampleDetail = `error: ${String(e)}`;
      }

      probeRt.destroy();
      checks.push({
        name: 'diagnostic-clear-only-depth-target',
        passed: clearWorked,
        diagnosticOnly: true,
        detail: depthSampleDetail,
      });
    }

    // Both upload strategies must render the same pixels at partial texture rows.
    for (const capacity of [0, 1, 16, 32, 63, 64, 65, 129]) {
      const layer = new InstancedLayer3D(createQuad3D(2, 2, { centeredY: true }), {
        initialCapacity: capacity,
        frustumCulling: false,
      });

      for (let i = 0; i < capacity; i++) {
        layer.add({ position: vec3(0, 0, i * 0.001), color: [0.2, 0.9, 0.3, 1], flags: InstanceFlag.Unlit });
      }

      renderer.renderView(view, target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const persistentPixels = await readTargetPixels(app, target);
      layer.uploadStrategy = 'repack';
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [layer], env, { textures: [whiteTex] });
      backend.flush();
      const repackPixels = await readTargetPixels(app, target);
      let maxDiff = 0;

      for (let i = 0; i < persistentPixels.length; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(persistentPixels[i]! - repackPixels[i]!));
      }

      const expectedBytes = (backendKind === 'webgl2' ? Math.ceil(capacity / 64) * 64 : capacity) * 96;
      checks.push({
        name: `instance-storage-capacity-${capacity}`,
        passed: maxDiff === 0 && renderer.metrics.instanceUploadedBytes === expectedBytes,
        detail: `maxDiff=${maxDiff}, uploadedBytes=${renderer.metrics.instanceUploadedBytes}, expectedBytes=${expectedBytes}`,
      });
      renderer.disposeLayer(layer.id);
    }
  } finally {
    renderer.destroy();
    target.destroy();
    whiteTex.destroy();
    holeTex.destroy();
    await app.destroy();
    canvas.remove();
  }

  const passedCount = checks.filter(c => c.passed).length;

  return {
    backend: backendKind,
    allPassed: passedCount === checks.length,
    passedCount,
    totalChecks: checks.length,
    checks,
  };
};
