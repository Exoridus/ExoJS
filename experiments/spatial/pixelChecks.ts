import { Color, Graphics, RenderTexture, type Application } from '@codexo/exojs';

import type { LabScene } from './LabScene';
import type { LabSettings, SpatialItem } from './SpatialPopulation';

type Rgba = readonly [number, number, number, number];
interface Assertion {
  readonly name: string;
  readonly passed: boolean;
  readonly evidence: unknown;
}
interface PlaneHit {
  readonly u: number;
  readonly v: number;
  readonly eyeDepth: number;
}
interface ScreenVertex {
  readonly x: number;
  readonly y: number;
  readonly u: number;
  readonly v: number;
}

const tolerance = 3;
const fixtureFov = 0.85;
const fixtureDistance = 6;
const fixtureNear = 0.1;
const fixtureFar = 100;
const linearToSrgb = (value: number): number =>
  Math.round(255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * Math.pow(value, 1 / 2.4) - 0.055));
const encoded = (r: number, g: number, b: number, a = 1): Rgba => [linearToSrgb(r), linearToSrgb(g), linearToSrgb(b), Math.round(a * 255)];
const colorMatch = (actual: Rgba, expected: Rgba): boolean =>
  actual.every((value, index) => Math.abs(value - expected[index]!) <= tolerance);
const pixelAt = (pixels: Uint8ClampedArray, width: number, x: number, y: number): Rgba => {
  const index = (y * width + x) * 4;
  return [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!, pixels[index + 3]!];
};
const quad = (id: number, z: number, color: Rgba, options: Partial<SpatialItem> = {}): SpatialItem => ({
  id,
  geometry: 'quad',
  texture: 0,
  position: [0, 0, z],
  scale: [3, 3, 1],
  color,
  billboard: 0,
  cutout: 0,
  lit: 0,
  transparent: color[3] < 1,
  fixed: true,
  ...options,
});

// These scalar ray/plane equations intentionally do not call the camera's
// project/unproject or matrix helpers. Pixel centers are top-left-origin.
const planeHit = (x: number, y: number, width: number, height: number, angle: number, z: number, sx: number, sy: number): PlaneHit => {
  const tangent = Math.tan(fixtureFov / 2);
  const dx = ((((2 * (x + 0.5)) / width - 1) * width) / height) * tangent;
  const dy = (1 - (2 * (y + 0.5)) / height) * tangent;
  const sine = Math.sin(angle);
  const cosine = Math.cos(angle);
  const eyeDepth = ((fixtureDistance - z) * cosine) / (cosine - sine * dx);
  const worldX = eyeDepth * dx;
  const worldY = eyeDepth * dy;
  const localX = cosine * worldX - sine * (fixtureDistance - eyeDepth - z);
  return { u: localX / sx + 0.5, v: 0.5 - worldY / sy, eyeDepth };
};
const covers = (hit: PlaneHit): boolean =>
  hit.eyeDepth >= fixtureNear && hit.eyeDepth <= fixtureFar && hit.u > 0 && hit.u < 1 && hit.v > 0 && hit.v < 1;
const checker = (u: number, v: number): number => ((Math.floor(u * 16) >> 2) + (Math.floor(v * 16) >> 2)) % 2;
const awayFromCheckerEdge = (coordinate: number): boolean => {
  const fraction = coordinate * 4 - Math.floor(coordinate * 4);
  return fraction > 0.12 && fraction < 0.88;
};
const projectedVertex = (lx: number, ly: number, u: number, v: number, width: number, height: number, angle: number): ScreenVertex => {
  const tangent = Math.tan(fixtureFov / 2);
  const x = Math.cos(angle) * lx;
  const eyeDepth = fixtureDistance + Math.sin(angle) * lx;
  return {
    x: width * (0.5 + (x / (((eyeDepth * width) / height) * tangent)) * 0.5),
    y: height * (0.5 - (ly / (eyeDepth * tangent)) * 0.5),
    u,
    v,
  };
};
const affineUv = (x: number, y: number, vertices: readonly ScreenVertex[]): readonly [number, number] | null => {
  for (const [ia, ib, ic] of [
    [0, 1, 2],
    [0, 2, 3],
  ]) {
    const a = vertices[ia!]!;
    const b = vertices[ib!]!;
    const c = vertices[ic!]!;
    const denominator = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    const wa = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / denominator;
    const wb = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / denominator;
    const wc = 1 - wa - wb;
    if (Math.min(wa, wb, wc) > 0.01) return [wa * a.u + wb * b.u + wc * c.u, wa * a.v + wb * b.v + wc * c.v];
  }
  return null;
};

/** Deterministic native-backend pixel oracles, separate from performance sampling. */
export const runPixelChecks = async (
  app: Application,
  scene: LabScene,
  step: (time: number) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> => {
  const savedSettings = { ...scene.settings };
  const savedTime = scene.time;
  const savedCamera = {
    yaw: scene.camera.yaw,
    pitch: scene.camera.pitch,
    distance: scene.camera.distance,
    target: [...scene.camera.target] as [number, number, number],
    fov: scene.camera.fov,
    near: scene.camera.near,
    far: scene.camera.far,
    orthographic: scene.camera.orthographic,
    width: scene.camera.width,
    height: scene.camera.height,
  };
  const width = app.width;
  const height = app.height;
  const centerX = Math.floor(width / 2);
  const centerY = Math.floor(height / 2);
  const checks: Assertion[] = [];
  const assert = (name: string, passed: boolean, evidence: unknown): void => {
    checks.push({ name, passed, evidence });
  };
  const fixture = (items: SpatialItem[], settings: Partial<LabSettings> = {}, keepChecker = false): void => {
    scene.configure({
      mode: 'spatial-sprites',
      count: Math.max(4, items.length),
      ui: false,
      diagnostic: false,
      dynamic: false,
      orbit: false,
      depth: true,
      transparent: items.some(item => item.transparent),
      textureCount: 1 + Math.max(0, ...items.map(item => item.texture)),
      geometryCount: 1,
      orthographic: false,
      culling: false,
      ...settings,
    });
    Object.assign(scene.camera, {
      yaw: 0,
      pitch: 0,
      distance: fixtureDistance,
      target: [0, 0, 0],
      fov: fixtureFov,
      near: fixtureNear,
      far: fixtureFar,
    });
    scene.camera.update();
    scene.population.items.splice(0, scene.population.items.length, ...items);
    if (!keepChecker)
      for (const texture of scene.population.textures) {
        texture.buffer.fill(255);
        texture.commit();
      }
  };
  const read = async (target: RenderTexture = scene.spatial!.target): Promise<Uint8ClampedArray> =>
    app.backend.readPixels(target, 0, 0, width, height);
  const sample = async (x = centerX, y = centerY, target: RenderTexture = scene.spatial!.target): Promise<Rgba> => {
    const pixels = await app.backend.readPixels(target, x, y, 1, 1);
    return [pixels[0]!, pixels[1]!, pixels[2]!, pixels[3]!];
  };

  try {
    const nearRed = quad(0, 1, [1, 0, 0, 1]);
    const farBlue = quad(1, 0, [0, 0, 1, 1]);
    for (const depth of [true, false]) {
      for (const nearFirst of [true, false]) {
        fixture(nearFirst ? [nearRed, farBlue] : [farBlue, nearRed], { depth });
        await step(0);
        const actual = await sample();
        const expected = depth || !nearFirst ? encoded(1, 0, 0) : encoded(0, 0, 1);
        assert(`${depth ? 'opaque-depth' : 'painter-control'}-${nearFirst ? 'near-first' : 'far-first'}`, colorMatch(actual, expected), {
          actual,
          expected,
          tolerance,
          submissionIds: scene.population.order.map(index => scene.population.items[index]!.id),
        });
      }
    }

    fixture([quad(0, 1, [1, 0, 0, 1]), quad(1, 0, [0, 0, 1, 0.5])]);
    await step(0);
    const hiddenTransparent = await sample();
    assert('transparent-fragments-test-against-opaque-depth', colorMatch(hiddenTransparent, encoded(1, 0, 0)), {
      actual: hiddenTransparent,
      expected: encoded(1, 0, 0),
      tolerance,
    });

    fixture([quad(0, 0, [0, 0, 1, 1]), quad(1, 1, [1, 0, 0, 0.5], { texture: 1 })]);
    const alphaTexture = scene.population.textures[1]!;
    for (let index = 3; index < alphaTexture.buffer.length; index += 4) alphaTexture.buffer[index] = 128;
    alphaTexture.commit();
    await step(0);
    const alpha = (128 / 255) * 0.5;
    const alphaActual = await sample();
    const alphaExpected = encoded(alpha, 0, 1 - alpha);
    assert('straight-texel-alpha-times-tint-with-premultiplied-blending', colorMatch(alphaActual, alphaExpected), {
      actual: alphaActual,
      expected: alphaExpected,
      tolerance,
      textureAlpha: 128 / 255,
      tintAlpha: 0.5,
      equation: 'linear source [alpha,0,0,alpha] over opaque blue -> [alpha,0,1-alpha,1], then sRGB encode',
    });

    const intersectionX = Math.floor(width * 0.57);
    fixture([
      quad(10, -1, [0, 1, 0, 1], { scale: [8, 8, 1] }),
      quad(11, 1, [1, 0, 0, 0.5], { rotation: -Math.PI / 3 }),
      quad(12, 1.3, [0, 0, 1, 0.25]),
    ]);
    await step(0);
    const redHit = planeHit(intersectionX, centerY, width, height, -Math.PI / 3, 1, 3, 3);
    const blueHit = planeHit(intersectionX, centerY, width, height, 0, 1.3, 3, 3);
    const intersectionActual = await sample(intersectionX, centerY);
    const intersectionExpected = encoded(0.375, 0.375, 0.25);
    const intersectionOrder = scene.population.order.map(index => scene.population.items[index]!.id);
    assert(
      'intersecting-transparent-planes-do-not-write-depth',
      covers(redHit) &&
        covers(blueHit) &&
        redHit.eyeDepth < blueHit.eyeDepth &&
        intersectionOrder.join(',') === '10,11,12' &&
        colorMatch(intersectionActual, intersectionExpected),
      {
        actual: intersectionActual,
        expected: intersectionExpected,
        tolerance,
        pixel: [intersectionX, centerY],
        redHit,
        blueHit,
        submissionIds: intersectionOrder,
        equation: 'red 0.5 over green, then blue 0.25 -> linear [0.375,0.375,0.25,1]',
        limitation:
          'The expected order is the renderer object-center sort. This verifies disabled transparent writes, not physically correct sorting of intersecting transparency.',
      },
    );

    fixture([quad(0, 1, [1, 0, 0, 0.25], { transparent: false, cutout: 0.5 }), farBlue]);
    await step(0);
    const cutoutActual = await sample();
    assert('alpha-cutout-discards-color-and-depth', colorMatch(cutoutActual, encoded(0, 0, 1)), {
      actual: cutoutActual,
      expected: encoded(0, 0, 1),
      tolerance,
      alpha: 0.25,
      threshold: 0.5,
    });

    const angle = 0.95;
    fixture([quad(0, 0, [1, 1, 1, 1], { rotation: angle, scale: [4, 3, 1] })], {}, true);
    await step(0);
    const obliquePixels = await read();
    const vertices = [
      projectedVertex(-2, -1.5, 0, 1, width, height, angle),
      projectedVertex(2, -1.5, 1, 1, width, height, angle),
      projectedVertex(2, 1.5, 1, 0, width, height, angle),
      projectedVertex(-2, 1.5, 0, 0, width, height, angle),
    ];
    const uvSamples: Array<{ pixel: number[]; uv: number[]; affineUv: number[]; expected: Rgba; actual: Rgba; passed: boolean }> = [];
    const occupied = new Set<string>();
    for (let y = 8; y < height - 8 && uvSamples.length < 16; y += 11) {
      for (let x = 8; x < width - 8 && uvSamples.length < 16; x += 11) {
        const hit = planeHit(x, y, width, height, angle, 0, 4, 3);
        if (!covers(hit) || !awayFromCheckerEdge(hit.u) || !awayFromCheckerEdge(hit.v)) continue;
        const affine = affineUv(x + 0.5, y + 0.5, vertices);
        if (
          affine === null ||
          !awayFromCheckerEdge(affine[0]) ||
          !awayFromCheckerEdge(affine[1]) ||
          checker(hit.u, hit.v) === checker(...affine)
        )
          continue;
        const key = `${Math.floor(x / 40)},${Math.floor(y / 40)}`;
        if (occupied.has(key)) continue;
        occupied.add(key);
        const expected = checker(hit.u, hit.v) === 0 ? encoded(245 / 255, 245 / 255, 245 / 255) : encoded(125 / 255, 145 / 255, 170 / 255);
        const actual = pixelAt(obliquePixels, width, x, y);
        uvSamples.push({
          pixel: [x, y],
          uv: [hit.u, hit.v],
          affineUv: [...affine],
          expected,
          actual,
          passed: colorMatch(actual, expected),
        });
      }
    }
    assert('oblique-plane-perspective-correct-texture-interpolation', uvSamples.length >= 12 && uvSamples.every(value => value.passed), {
      tolerance,
      samples: uvSamples,
      oracle:
        'Independent ray-plane UV intersection at pixel centers, nearest 16x16 linear-data checker, then sRGB encode. Every sample predicts a different checker tile under affine screen-space interpolation.',
    });

    fixture([quad(0, 5.78, [1, 0, 0, 1], { rotation: 1.1, scale: [2, 1.5, 1] })]);
    await step(0);
    const clippingPixels = await read();
    const clippingSamples = [0.03, 0.12, 0.3, 0.5, 0.7, 0.9].map(fraction => {
      const x = Math.floor(width * fraction);
      const hit = planeHit(x, centerY, width, height, 1.1, 5.78, 2, 1.5);
      const expected: Rgba = covers(hit) ? encoded(1, 0, 0) : [15, 23, 31, 255];
      const actual = pixelAt(clippingPixels, width, x, centerY);
      return { pixel: [x, centerY], hit, expected, actual, passed: colorMatch(actual, expected) };
    });
    assert(
      'quad-crossing-near-and-camera-planes-clips-in-homogeneous-space',
      clippingSamples.every(value => value.passed) &&
        clippingSamples.some(value => value.hit.eyeDepth > 0 && value.hit.eyeDepth < fixtureNear) &&
        clippingSamples.some(value => covers(value.hit)) &&
        clippingSamples.some(value => value.hit.eyeDepth < 0),
      {
        tolerance,
        samples: clippingSamples,
        oracle:
          'Analytic ray-plane intersection, finite quad bounds and eye-space near/far interval; clear color is the known sRGB [15,23,31].',
      },
    );

    fixture([nearRed]);
    const green = new Graphics();
    green.fillColor = new Color(0, 255, 0);
    green.lineWidth = 0;
    green.drawRectangle(centerX - 18, centerY - 18, 36, 36);
    const magenta = new Graphics();
    magenta.fillColor = new Color(255, 0, 255);
    magenta.lineWidth = 0;
    magenta.drawRectangle(centerX - 6, centerY - 6, 12, 12);
    scene.ui.addChild(green, magenta);
    const rendering = app.rendering;
    const originalRender = rendering.render;
    const originalDescriptor = Object.getOwnPropertyDescriptor(rendering, 'render');
    const uiTargets: RenderTexture[] = [];
    rendering.render = (...args: Parameters<typeof originalRender>): void => {
      if (args[0] === scene.ui && app.backend.renderTarget instanceof RenderTexture) uiTargets.push(app.backend.renderTarget);
      originalRender.call(rendering, ...args);
    };
    try {
      await step(0);
    } finally {
      if (originalDescriptor === undefined) Reflect.deleteProperty(rendering, 'render');
      else Object.defineProperty(rendering, 'render', originalDescriptor);
    }
    const uiTarget = uiTargets.at(-1);
    if (uiTarget === undefined)
      assert('native-ui-graphics-painter-order-after-spatial', false, {
        error: 'Automatic Scene.ui pass did not expose a RenderTexture output target.',
      });
    else {
      const spatialCenter = await sample();
      const overlayCenter = await sample(centerX, centerY, uiTarget);
      const overlayRing = await sample(centerX + 12, centerY, uiTarget);
      const spatialOutsideOverlay = await sample(centerX + 36, centerY, uiTarget);
      assert(
        'native-ui-graphics-painter-order-after-spatial',
        colorMatch(spatialCenter, encoded(1, 0, 0)) &&
          colorMatch(overlayCenter, encoded(1, 0, 1)) &&
          colorMatch(overlayRing, encoded(0, 1, 0)) &&
          colorMatch(spatialOutsideOverlay, encoded(1, 0, 0)),
        {
          spatialCenter,
          overlayCenter,
          overlayRing,
          spatialOutsideOverlay,
          expected: {
            spatialCenter: encoded(1, 0, 0),
            overlayCenter: encoded(1, 0, 1),
            overlayRing: encoded(0, 1, 0),
            spatialOutsideOverlay: encoded(1, 0, 0),
          },
          uiPasses: uiTargets.length,
          outputFormat: uiTarget.format,
          tolerance,
          oracle:
            'Actual automatic Scene.ui pass: later magenta Graphics covers earlier green Graphics, both cover the spatial composite; spatial target itself remains red.',
        },
      );
    }

    const liveBytes: number[] = [];
    const lifecycleColors: Rgba[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      fixture([nearRed]);
      await step(0);
      lifecycleColors.push(await sample());
      liveBytes.push(app.backend.stats.gpuMemoryBytes);
    }
    const warmed = liveBytes.slice(1);
    assert(
      'recreated-spatial-resources-stabilize-after-warmup',
      warmed.every(value => value === warmed[0]) && lifecycleColors.every(value => colorMatch(value, encoded(1, 0, 0))),
      {
        liveBytes,
        lifecycleColors,
        warmupCycles: 1,
        measuredCycles: 3,
        limitation: 'Engine accountant covers declared buffer/texture bytes; driver allocations and shader caches are not measured.',
      },
    );
    const beforeDestroy = app.backend.stats.gpuMemoryBytes;
    scene.spatial!.destroy();
    const afterDestroy = app.backend.stats.gpuMemoryBytes;
    scene.spatial!.destroy();
    const afterSecondDestroy = app.backend.stats.gpuMemoryBytes;
    assert('spatial-disposal-releases-resources-and-is-idempotent', afterDestroy < beforeDestroy && afterDestroy === afterSecondDestroy, {
      beforeDestroy,
      afterDestroy,
      afterSecondDestroy,
      limitation: 'This destroys the spatial renderer only. Population textures remain scene-owned until the following configure call.',
    });
  } catch (error) {
    assert('pixel-suite-completed', false, { error: error instanceof Error ? error.message : String(error) });
  } finally {
    try {
      scene.configure(savedSettings);
      Object.assign(scene.camera, savedCamera);
      scene.camera.update();
      await step(savedTime);
    } catch (error) {
      assert('scene-restored-after-pixel-suite', false, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    passed: checks.length > 0 && checks.every(check => check.passed),
    backend: app.backend.backendType,
    resolution: [width, height],
    pixelRatio: app.pixelRatio,
    tolerance,
    checks,
    limitations: [
      'Deterministic bounded fixtures are correctness evidence, not hardware performance qualification.',
      'Object-center transparent sorting remains approximate for intersecting surfaces; the no-write oracle preserves and exposes that limitation.',
      'The texture oracle covers nearest sampled linear DataTexture content. Imported sRGB/PMA assets, mipmaps, anisotropy and normal maps are not qualified here.',
      'Recovery from context/device loss is tested separately; this suite only recreates and disposes resources on the current device.',
      'Restoration recreates the configured scene and restores camera/time; it does not preserve prior scene object identities or transient widget state.',
    ],
  };
};
