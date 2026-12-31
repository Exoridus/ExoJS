import { Color } from '#core/Color';
import { LinearGradient } from '#rendering/gradient/LinearGradient';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { BufferTypes, TextureFormat } from '#rendering/types';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGl2RenderBuffer } from '#rendering/webgl2/WebGl2RenderBuffer';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { isDeviceLoss } from './_backendSetup';

type Backend = WebGl2Backend | WebGpuBackend;

interface StrokeFixture {
  create(size: number): Promise<Backend>;
  createRoot(size: number, pixelRatio: number): Promise<Backend>;
  rootPixels(backend: Backend): Uint8ClampedArray;
}

const size = 128;
const alpha = (pixels: Uint8ClampedArray, x: number, y: number, width = size): number => pixels[(y * width + x) * 4 + 3]! / 255;

const area = (pixels: Uint8ClampedArray): number => {
  let total = 0;

  for (let index = 3; index < pixels.length; index += 4) {
    total += pixels[index]! / 255;
  }

  return total;
};

/** Exact vertical capsule intersections, integrated at subpixel midpoint samples along x. */
const capsuleReference = (x0: number, y0: number, x1: number, y1: number, width: number, samples: number): Float64Array => {
  const radius = width / 2;
  const length = Math.hypot(x1 - x0, y1 - y0);
  const nx = length === 0 ? 0 : (-(y1 - y0) * radius) / length;
  const ny = length === 0 ? 0 : ((x1 - x0) * radius) / length;
  const corners = [
    [x0 + nx, y0 + ny],
    [x1 + nx, y1 + ny],
    [x1 - nx, y1 - ny],
    [x0 - nx, y0 - ny],
  ];
  const result = new Float64Array(size * size);

  for (
    let column = Math.max(0, Math.floor(Math.min(x0, x1) - radius));
    column < Math.min(size, Math.ceil(Math.max(x0, x1) + radius));
    column++
  ) {
    for (let sample = 0; sample < samples; sample++) {
      const x = column + (sample + 0.5) / samples;
      let low = Infinity;
      let high = -Infinity;

      for (let edge = 0; edge < 4; edge++) {
        const from = corners[edge]!;
        const to = corners[(edge + 1) % 4]!;

        if (x >= Math.min(from[0]!, to[0]!) && x < Math.max(from[0]!, to[0]!)) {
          const y = from[1]! + ((x - from[0]!) * (to[1]! - from[1]!)) / (to[0]! - from[0]!);
          low = Math.min(low, y);
          high = Math.max(high, y);
        }
      }

      for (const [cx, cy] of [
        [x0, y0],
        [x1, y1],
      ]) {
        const distance = x - cx!;

        if (Math.abs(distance) < radius) {
          const halfChord = Math.sqrt(radius * radius - distance * distance);
          low = Math.min(low, cy! - halfChord);
          high = Math.max(high, cy! + halfChord);
        }
      }

      // The capsule is convex, so its vertical intersection is one interval.
      for (let row = Math.max(0, Math.floor(low)); row < Math.min(size, Math.ceil(high)); row++) {
        result[row * size + column]! += Math.max(0, Math.min(row + 1, high) - Math.max(row, low)) / samples;
      }
    }
  }

  return result;
};

const expectCapsuleCoverage = (pixels: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number, width: number): void => {
  const reference = capsuleReference(x0, y0, x1, y1, width, 256);
  const coarse = capsuleReference(x0, y0, x1, y1, width, 128);
  const exactArea = Math.hypot(x1 - x0, y1 - y0) * width + Math.PI * (width / 2) ** 2;
  let referenceArea = 0;
  let convergence = 0;
  let maximumPixelError = 0;
  let affectedPixels = 0;

  for (let index = 0; index < reference.length; index++) {
    const coverage = pixels[index * 4 + 3]! / 255;
    const expected = reference[index]!;
    referenceArea += expected;
    convergence += Math.abs(expected - coarse[index]!);
    maximumPixelError = Math.max(maximumPixelError, Math.abs(coverage - expected));
    affectedPixels += Number(expected > 0);
  }

  const label = `capsule width ${width}, (${x0},${y0}) to (${x1},${y1})`;
  expect(Math.abs(referenceArea - exactArea), `${label}: independent reference area`).toBeLessThan(0.005);
  expect(convergence, `${label}: 128/256-sample reference convergence`).toBeLessThan(0.005);
  expect(Math.abs(area(pixels) - exactArea), `${label}: measured area ${area(pixels)}`).toBeLessThan(affectedPixels / 510 + 0.01);
  expect(maximumPixelError, `${label}: maximum pixel coverage error`).toBeLessThan(0.025);
};

/** Coverage is measured from resolved alpha, independently of native stroke geometry. */
const render = async (backend: Backend, graphics: Graphics, target: RenderTexture): Promise<Uint8ClampedArray> => {
  const device = backend instanceof WebGpuBackend ? backend.device : null;
  device?.pushErrorScope('validation');
  backend.setRenderTarget(target);
  backend.clear(Color.transparent);
  graphics.render(backend);
  backend.flush();
  const pixels = await backend.readPixels(target, 0, 0, target.width, target.height);
  expect((await device?.popErrorScope())?.message ?? null).toBeNull();

  if (!(backend instanceof WebGpuBackend)) {
    expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
  }

  return pixels;
};

const release = (backend: Backend, graphics: Graphics, target: RenderTexture): void => {
  graphics.destroy();
  backend.setRenderTarget(null);
  target.destroy();
  backend.destroy();
};

const observeGeometryUploads = (backend: Backend): { count(): number; restore(): void } => {
  if (backend instanceof WebGpuBackend) {
    const uploads = vi.spyOn(backend.device.queue, 'writeBuffer');

    return {
      count: () =>
        uploads.mock.calls.filter(([buffer]) => /^mesh:(?:cached-geometry-|material-)?(?:vertex|index)-buffer$/.test(buffer.label)).length,
      restore: () => uploads.mockRestore(),
    };
  }

  // Native immutable geometry uses StaticDraw; transform/node-index streams
  // have independent dynamic storage and are allowed to change every frame.
  const uploads = vi.spyOn(WebGl2RenderBuffer.prototype, 'upload');

  return {
    count: () =>
      uploads.mock.contexts.filter(
        buffer =>
          buffer instanceof WebGl2RenderBuffer &&
          (buffer.type === Number(BufferTypes.ElementArrayBuffer) ||
            (buffer.type === Number(BufferTypes.ArrayBuffer) && buffer.data instanceof Float32Array)),
      ).length,
    restore: () => uploads.mockRestore(),
  };
};

export const graphicsStrokeSuite = (fixture: StrokeFixture): void => {
  test('round endpoint coverage matches a supersampled capsule through every quarter-pixel phase', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      for (const width of [0.125, 0.25, 1]) {
        for (const phase of [0, 0.25, 0.5, 0.75]) {
          graphics.clear();
          graphics.lineColor = Color.white;
          graphics.lineWidth = width;
          graphics.strokeOptions = { widthSpace: 'screen', cap: 'round' };
          graphics.drawLine(32 + phase, 64.25, 48 + phase, 64.25);
          const pixels = await render(backend, graphics, target);
          expectCapsuleCoverage(pixels, 32 + phase, 64.25, 48 + phase, 64.25, width);
        }
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('short round strokes preserve both endpoints and ideal area at fractional positions', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const angle = (23 * Math.PI) / 180;

    try {
      for (const width of [0.125, 0.25, 1]) {
        for (const length of [0, 0.125, 0.5, 2]) {
          for (const phase of [0.25, 0.75]) {
            const x0 = 64 + phase;
            const y0 = 64.25;
            const x1 = x0 + Math.cos(angle) * length;
            const y1 = y0 + Math.sin(angle) * length;
            graphics.clear();
            graphics.lineColor = Color.white;
            graphics.lineWidth = width;
            graphics.strokeOptions = { widthSpace: 'screen', cap: 'round' };
            graphics.drawLine(x0, y0, x1, y1);
            const pixels = await render(backend, graphics, target);
            expectCapsuleCoverage(pixels, x0, y0, x1, y1, width);
          }
        }
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('coincident square endpoints retain exact pixel area while butt endpoints paint nothing', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      for (const width of [0.125, 0.25, 1]) {
        for (const phase of [0, 0.25, 0.5, 0.75]) {
          const centerX = 64 + phase;
          const centerY = 64.25;

          for (const cap of ['square', 'butt'] as const) {
            graphics.clear();
            graphics.lineColor = Color.white;
            graphics.lineWidth = width;
            graphics.strokeOptions = { widthSpace: 'screen', cap };
            graphics.drawLine(centerX, centerY, centerX, centerY);
            const pixels = await render(backend, graphics, target);
            let affectedPixels = 0;

            for (let y = 62; y < 67; y++) {
              for (let x = 62; x < 67; x++) {
                const coveredX = Math.max(0, Math.min(x + 1, centerX + width / 2) - Math.max(x, centerX - width / 2));
                const coveredY = Math.max(0, Math.min(y + 1, centerY + width / 2) - Math.max(y, centerY - width / 2));
                const expected = cap === 'square' ? coveredX * coveredY : 0;
                affectedPixels += Number(expected > 0);
                expect(Math.abs(alpha(pixels, x, y) - expected), `${cap}, width ${width}, phase ${phase}, pixel ${x},${y}`).toBeLessThan(
                  0.5 / 255 + 0.0001,
                );
              }
            }

            const expectedArea = cap === 'square' ? width * width : 0;
            expect(Math.abs(area(pixels) - expectedArea)).toBeLessThan(affectedPixels / 510 + 0.0001);
          }
        }
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('a tiny nonzero square stroke preserves its authored tangent when shader squared length would underflow', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 8;
    graphics.strokeOptions = { widthSpace: 'screen', cap: 'square' };
    graphics.setPosition(64, 64);
    graphics.drawLine(0, 0, 1e-24, 1e-24);

    try {
      const pixels = await render(backend, graphics, target);
      // The limiting square has 45-degree edges and |x| + |y| <= 4*sqrt(2).
      // Its corner cuts a triangle from this pixel with the two equal legs below.
      const cornerLeg = 6 - 4 * Math.SQRT2;
      expect(Math.abs(alpha(pixels, 64, 68) - (1 - cornerLeg ** 2 / 2))).toBeLessThan(1 / 255);
      expect(alpha(pixels, 67, 67)).toBe(0);
      expect(Math.abs(area(pixels) - 64)).toBeLessThan(0.2);
    } finally {
      release(backend, graphics, target);
    }
  });

  test('diagonal subpixel strokes conserve area and interior coverage across pixel phases', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const length = Math.hypot(64, 64);

    try {
      for (const width of [0.125, 0.25, 1]) {
        const areas: number[] = [];

        for (const phase of [0, 0.25, 0.5, 0.75]) {
          graphics.clear();
          graphics.lineColor = Color.white;
          graphics.lineWidth = width;
          graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
          graphics.drawLine(32 + phase, 32, 96 + phase, 96);
          const pixels = await render(backend, graphics, target);
          const measured = area(pixels);
          areas.push(measured);
          // About 128 intersected pixels contribute at most 0.5 / 255 alpha quantization each.
          expect(Math.abs(measured - length * width), `width ${width}, phase ${phase}, measured area ${measured}`).toBeLessThan(0.3);

          for (let x = 40; x < 88; x++) {
            let column = 0;

            for (let y = 0; y < size; y++) {
              column += alpha(pixels, x, y);
            }

            expect(Math.abs(column - width * Math.SQRT2), `width ${width}, phase ${phase}, interior column ${x}`).toBeLessThan(0.008);
          }
        }

        expect(Math.max(...areas) - Math.min(...areas), `phase stability at width ${width}`).toBeLessThan(0.35);
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('subpixel butt and round strokes retain proportional coverage without interior gaps', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      for (const width of [0.125, 0.25]) {
        for (const center of [64, 64.5]) {
          for (const cap of ['butt', 'round'] as const) {
            graphics.clear();
            graphics.lineColor = Color.white;
            graphics.lineWidth = width;
            graphics.strokeOptions = { widthSpace: 'screen', cap };
            graphics.drawLine(32, center, 96, center);
            const pixels = await render(backend, graphics, target);
            const expected = 64 * width + (cap === 'round' ? Math.PI * (width / 2) ** 2 : 0);
            expect(Math.abs(area(pixels) - expected)).toBeLessThan(0.35);

            for (let x = 33; x < 95; x++) {
              let column = 0;

              for (let y = 62; y <= 66; y++) {
                column += alpha(pixels, x, y);
              }

              expect(Math.abs(column - width)).toBeLessThan(0.009);
            }
          }
        }
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('a default quadratic stroke that starts as two points follows its curve after zoom', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const fixed = new Graphics();
    const path = new GraphicsPath().moveTo(-1, 0).quadraticCurveTo(0, 0.2, 1, 0);
    target.view.resize(size, size).setCenter(0, 0).setZoom(1);

    for (const drawing of [graphics, fixed]) {
      drawing.lineColor = Color.white;
      drawing.lineWidth = 2;
      drawing.strokeOptions = { widthSpace: 'screen' };
    }

    graphics.drawShape(path);
    fixed.drawShape(path, 0.25);

    try {
      expect(path.contours()[0]!.points).toEqual([-1, 0, 1, 0]);
      const initial = await render(backend, graphics, target);
      expect(alpha(initial, 64, 64)).toBe(1);
      target.view.setZoom(50);
      const control = await render(backend, fixed, target);
      expect(alpha(control, 64, 64), 'explicit local tolerance keeps the authored chord').toBe(1);
      expect(alpha(control, 64, 69)).toBe(0);

      const enlarged = await render(backend, graphics, target);
      // B(1/2) = (0, 0.1), so the true midpoint is five target texels
      // from the chord at zoom 50. The pixel centers at (64.5, 69.5) and
      // (64.5, 64.5) lie inside and outside the width-two stroke respectively.
      expect(alpha(enlarged, 64, 69), 'opaque interior at the true quadratic midpoint').toBe(1);
      expect(alpha(enlarged, 64, 64), 'the chord midpoint is outside the enlarged curve stroke').toBe(0);
    } finally {
      fixed.destroy();
      release(backend, graphics, target);
    }
  });

  for (const zoom of [0.0001, 0.25, 1, 7, 10_000]) {
    test(`screen width stays 4.25 target texels at view zoom ${zoom}`, async () => {
      const backend = await fixture.create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      target.view.resize(size, size).setCenter(0, 0).setZoom(zoom);
      graphics.lineColor = Color.white;
      graphics.lineWidth = 4.25;
      graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
      graphics.drawLine(-40 / zoom, 0.3 / zoom, 40 / zoom, 0.3 / zoom);

      try {
        const pixels = await render(backend, graphics, target);
        expect(Math.abs(area(pixels) / 80 - 4.25)).toBeLessThan(0.15);
      } finally {
        release(backend, graphics, target);
      }
    });
  }

  test('an explicit target resize increases length but leaves screen width in target texels', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size * 2, size * 2);
    const graphics = new Graphics();
    target.view.resize(size, size).setCenter(0, 0);
    graphics.lineColor = Color.white;
    graphics.lineWidth = 4.25;
    graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
    graphics.drawLine(-40, 0.3, 40, 0.3);

    try {
      const pixels = await render(backend, graphics, target);
      expect(Math.abs(area(pixels) / 160 - 4.25)).toBeLessThan(0.15);
    } finally {
      release(backend, graphics, target);
    }
  });

  for (const policy of ['local', 'screen', 'minimum'] as const) {
    test(`${policy} width follows the perpendicular affine metric, including reflection and shear`, async () => {
      const backend = await fixture.create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.lineColor = Color.white;

      try {
        for (const [scaleX, scaleY, rotation, skew] of [
          [3, 0.25, 0, 0],
          [-2, 0.75, 23, 0],
          [1.4, 2.5, -17, 29],
        ] as const) {
          graphics.clear();
          graphics.lineColor = Color.white;
          graphics.lineWidth = policy === 'screen' ? 3.5 : 2;
          // The local floor selects analytic coverage without changing any expected width in this fixture.
          const minScreenWidth = policy === 'local' ? 0.1 : policy === 'minimum' ? 3.5 : 0;
          graphics.strokeOptions = { widthSpace: policy === 'screen' ? 'screen' : 'local', minScreenWidth };
          graphics.setPosition(64.2, 64.3).setScale(scaleX, scaleY).setRotation(rotation).setShear(skew, 0);
          const transform = graphics.getGlobalTransform();
          const tangent = Math.hypot(transform.a, transform.c);
          const expectedLocalWidth = (2 * Math.abs(transform.a * transform.d - transform.b * transform.c)) / tangent;
          const expectedWidth = policy === 'screen' ? 3.5 : policy === 'minimum' ? Math.max(3.5, expectedLocalWidth) : expectedLocalWidth;
          graphics.drawLine(-40 / tangent, 0, 40 / tangent, 0);
          const pixels = await render(backend, graphics, target);
          expect(Math.abs(area(pixels) / 80 - expectedWidth)).toBeLessThan(0.18);
        }
      } finally {
        release(backend, graphics, target);
      }
    });
  }

  for (const cap of ['butt', 'round', 'square'] as const) {
    test(`${cap} caps cover their independent mathematical silhouette at one sample`, async () => {
      const backend = await fixture.create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.lineColor = Color.white;
      graphics.lineWidth = 20;
      graphics.strokeOptions = { cap };
      graphics.drawLine(32, 64, 96, 64);

      try {
        const pixels = await render(backend, graphics, target);
        const expectedArea = 64 * 20 + (cap === 'round' ? Math.PI * 100 : cap === 'square' ? 400 : 0);
        expect(Math.abs(area(pixels) - expectedArea) / expectedArea).toBeLessThan(0.02);
        expect(alpha(pixels, 25, 64)).toBe(cap === 'butt' ? 0 : 1);
        expect(alpha(pixels, 25, 55)).toBe(cap === 'square' ? 1 : 0);

        if (cap === 'round') {
          const fractional = pixels.filter((value, index) => index % 4 === 3 && value > 0 && value < 255).length;
          expect(fractional).toBeGreaterThan(12);
        }
      } finally {
        release(backend, graphics, target);
      }
    });
  }

  test('miter, bevel, round and limited-miter joins occupy distinct corner regions', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const path = new GraphicsPath().moveTo(32, 80).lineTo(64, 32).lineTo(96, 80);

    try {
      for (const [join, miterLimit] of [
        ['miter', 10],
        ['round', 10],
        ['bevel', 10],
        ['miter', 1],
      ] as const) {
        graphics.clear();
        graphics.lineColor = Color.white;
        graphics.lineWidth = 16;
        graphics.strokeOptions = { join, miterLimit };
        graphics.drawShape(path);
        const pixels = await render(backend, graphics, target);
        expect(alpha(pixels, 64, 20)).toBe(join === 'miter' && miterLimit > 1 ? 1 : 0);
        expect(alpha(pixels, 64, 25)).toBe(join === 'round' || (join === 'miter' && miterLimit > 1) ? 1 : 0);
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('miter-limit boundaries remain distinct when authored limits share one Float32 value', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const path = new GraphicsPath().moveTo(-200, 0).lineTo(0, 0).lineTo(0, 200);
    const cases = [
      { label: 'at-limit', miterLimit: Math.SQRT2, expectedAlpha: 1 },
      { label: 'below-limit', miterLimit: Math.SQRT2 - 1e-9, expectedAlpha: 0 },
    ] as const;
    const probes: number[] = [];
    target.view.resize(size, size).setCenter(0, 0).setZoom(1);

    try {
      for (const entry of cases) {
        graphics.clear();
        graphics.lineColor = Color.white;
        graphics.lineWidth = 20;
        graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt', join: 'miter', miterLimit: entry.miterLimit };
        graphics.drawShape(path);
        const pixels = await render(backend, graphics, target);
        const probe = alpha(pixels, 72, 56);
        probes.push(probe);

        // Record both native results before asserting. Strategy is diagnostic;
        // an automatic CPU fallback is a valid way to preserve the boundary.
        const child = graphics.getChildAt(0);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), size, size), 0, 0);
        console.info(
          `GRAPHICS_MITER_BOUNDARY ${JSON.stringify({
            backend: backend instanceof WebGpuBackend ? 'webgpu' : 'webgl2',
            label: entry.label,
            miterLimit: entry.miterLimit,
            float32MiterLimit: Math.fround(entry.miterLimit),
            selectedGpuStroke: '_gpuStrokeActive' in child ? child._gpuStrokeActive === true : null,
            probe: { x: 72, y: 56, alpha: probe, expectedAlpha: entry.expectedAlpha },
            pngBase64: canvas.toDataURL('image/png').split(',')[1],
          })}`,
        );
      }

      // The exact outer corner is (10, -10), with ratio hypot(10, 10) / 10
      // equal to sqrt(2). Pixel center (8.5, -7.5) lies inside that miter but
      // outside the bevel triangle x - y <= 10; it is away from either edge.
      expect(probes).toEqual(cases.map(entry => entry.expectedAlpha));
    } finally {
      release(backend, graphics, target);
    }
  });

  test('transparent simple paths retain one layer of alpha across joins and a closed seam', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const opacity = 0.4;
    const open = new GraphicsPath().moveTo(-35, 25).lineTo(0, -25).lineTo(35, 25);
    const closed = new GraphicsPath().moveTo(-35, -25).lineTo(35, -25).lineTo(35, 25).lineTo(-35, 25).closePath();
    target.view.resize(size, size).setCenter(64, 64);

    try {
      for (const join of ['miter', 'bevel'] as const) {
        for (const path of [open, closed]) {
          graphics.clear();
          graphics.lineColor = new Color(31, 117, 185, opacity);
          graphics.lineWidth = 3;
          graphics.strokeOptions = { widthSpace: 'screen', join, miterLimit: 4 };
          graphics.drawShape(path);

          for (const zoom of [0.75, 1, 1.25]) {
            target.view.setZoom(zoom);
            graphics
              .setPosition(64, 64)
              .setScale(zoom === 1 ? -1 : 1, 1)
              .setRotation(23);
            const pixels = await render(backend, graphics, target);
            let maximum = 0;
            let interiorPixels = 0;

            for (let index = 3; index < pixels.length; index += 4) {
              const value = pixels[index]! / 255;
              maximum = Math.max(maximum, value);
              interiorPixels += Number(Math.abs(value - opacity) <= 1 / 255);
            }

            expect(maximum, `${join} path at zoom ${zoom}: overlapping join triangles`).toBeLessThanOrEqual(opacity + 1 / 255);
            expect(interiorPixels, `${join} path at zoom ${zoom}: intact stroke interiors`).toBeGreaterThan(40);
          }
        }
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('independent transparent strokes retain their authored tints and compound alpha only where they overlap', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      for (const opacity of [0.4, 128 / 255]) {
        graphics.clear();
        graphics.lineColor = new Color(31, 117, 185, opacity);
        graphics.strokeOptions = { widthSpace: 'screen' };
        graphics.lineWidth = 4;
        graphics.drawLine(24, 64, 104, 64);
        graphics.lineWidth = 9;
        graphics.drawLine(64, 24, 64, 104);
        const pixels = await render(backend, graphics, target);
        expect(Math.abs(alpha(pixels, 40, 64) - opacity)).toBeLessThan(1 / 255);
        expect(Math.abs(alpha(pixels, 64, 40) - opacity)).toBeLessThan(1 / 255);
        expect(Math.abs(alpha(pixels, 64, 64) - (1 - (1 - opacity) ** 2))).toBeLessThan(2 / 255);
        expect(pixels[(64 * size + 40) * 4 + 2]!).toBeGreaterThan(pixels[(64 * size + 40) * 4]!);
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  for (const { count, opacity } of [
    { count: 8, opacity: 1 },
    { count: 1, opacity: 0.4 },
  ]) {
    test(`${count} eligible straight strokes retain geometry and GPU buffers through projection changes`, async () => {
      const backend = await fixture.create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.lineColor = new Color(31, 117, 185, opacity);
      graphics.strokeOptions = { widthSpace: 'screen', cap: 'round' };
      graphics.setPosition(64, 64);
      target.view.resize(size, size).setCenter(64, 64);

      for (let index = 0; index < count; index++) {
        const y = (index - (count - 1) / 2) * 10;
        graphics.lineWidth = 0.75 + index * 0.5;
        graphics.drawLine(-20, y, 20, y);
      }

      let uploads: ReturnType<typeof observeGeometryUploads> | null = null;

      try {
        await render(backend, graphics, target);
        const snapshots = Array.from({ length: graphics.children.length }, (_value, index) => {
          const mesh = graphics.getChildAt(index);
          expect(mesh._renderColors, 'native stroke encoding must be active').not.toBeNull();
          expect(mesh._renderGeometry).not.toBeNull();

          return {
            mesh,
            geometry: mesh._renderGeometry!,
            version: mesh._renderGeometry!.version,
            vertices: mesh._renderVertices,
            uvs: mesh._renderUvs,
            indices: mesh._renderIndices,
            colors: mesh._renderColors,
          };
        });
        uploads = observeGeometryUploads(backend);

        for (const zoom of [0.5, 0.75, 1.25, 1]) {
          target.view.setZoom(zoom);
          graphics.setRotation(zoom * 12).setScale(zoom === 1 ? -1 : 1, zoom === 0.75 ? 0.8 : 1);
          const pixels = await render(backend, graphics, target);
          // All lines stay unclipped and separate. Their rectangular bodies
          // alone cover length * width * opacity; caps add coverage. Allow a
          // quarter of that body area for subpixel rasterization while ruling
          // out invisible geometry during this buffer-reuse check.
          const summedWidths = count * 0.75 + (count * (count - 1)) / 4;
          const projectedBodyArea = 40 * zoom * summedWidths * opacity;
          expect(area(pixels)).toBeGreaterThan(projectedBodyArea * 0.75);

          for (const snapshot of snapshots) {
            expect(snapshot.mesh._renderGeometry).toBe(snapshot.geometry);
            expect(snapshot.geometry.version).toBe(snapshot.version);
            expect(snapshot.mesh._renderVertices).toBe(snapshot.vertices);
            expect(snapshot.mesh._renderUvs).toBe(snapshot.uvs);
            expect(snapshot.mesh._renderIndices).toBe(snapshot.indices);
            expect(snapshot.mesh._renderColors).toBe(snapshot.colors);
          }
        }

        target.setSize(size * 2, size * 2);
        target.view.resize(size, size).setCenter(64, 64);
        await render(backend, graphics, target);
        expect(uploads.count(), 'only existing transform/uniform streams may upload after warmup').toBe(0);

        for (const snapshot of snapshots) {
          expect(snapshot.mesh._renderGeometry).toBe(snapshot.geometry);
          expect(snapshot.geometry.version).toBe(snapshot.version);
        }
      } finally {
        uploads?.restore();
        release(backend, graphics, target);
      }
    });
  }

  test('dash phase continues across a joined path corner', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 6;
    graphics.strokeOptions = { dash: [14, 10], cap: 'butt' };
    graphics.drawShape(new GraphicsPath().moveTo(20, 30).lineTo(70, 30).lineTo(70, 90));

    try {
      const pixels = await render(backend, graphics, target);
      expect(alpha(pixels, 70, 35)).toBe(1);
      expect(alpha(pixels, 70, 43)).toBe(0);
      expect(alpha(pixels, 70, 53)).toBe(1);
    } finally {
      release(backend, graphics, target);
    }
  });

  test('odd dash arrays repeat with alternating polarity and negative offsets wrap', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 6;
    graphics.strokeOptions = { dash: [7, 3, 2], dashOffset: -5 };
    graphics.drawLine(12, 32, 116, 32);
    graphics.strokeOptions = { dash: [7, 3, 2, 7, 3, 2], dashOffset: 19 };
    graphics.drawLine(12, 72, 116, 72);

    try {
      const pixels = await render(backend, graphics, target);

      for (let x = 0; x < size; x++) {
        expect(alpha(pixels, x, 32)).toBe(alpha(pixels, x, 72));
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('a minimum width preserves authored local dash lengths during zoom-out', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 1;
    graphics.strokeOptions = { widthSpace: 'local', minScreenWidth: 8, dash: [8, 8], cap: 'butt' };
    graphics.setPosition(16, 64).setScale(0.25);
    graphics.drawLine(0, 0, 80, 0);

    try {
      const pixels = await render(backend, graphics, target);
      expect(alpha(pixels, 17, 64)).toBe(1);
      expect(alpha(pixels, 19, 64)).toBe(0);
      expect(alpha(pixels, 21, 64)).toBe(1);
      expect(Math.abs(area(pixels) - 80)).toBeLessThan(3);
    } finally {
      release(backend, graphics, target);
    }
  });

  test('alignment offsets a simple closed contour on the declared side', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      for (const alignment of ['inside', 'center', 'outside'] as const) {
        graphics.clear();
        graphics.lineColor = Color.white;
        graphics.lineWidth = 12;
        graphics.strokeOptions = { alignment, join: 'miter' };
        graphics.drawRectangle(32, 32, 64, 64);
        const pixels = await render(backend, graphics, target);
        const expectedArea = alignment === 'inside' ? 64 ** 2 - 40 ** 2 : alignment === 'outside' ? 88 ** 2 - 64 ** 2 : 76 ** 2 - 52 ** 2;
        expect(Math.abs(area(pixels) - expectedArea)).toBeLessThan(5);
        expect(alpha(pixels, 27, 64)).toBe(alignment === 'inside' ? 0 : 1);
        expect(alpha(pixels, 37, 64)).toBe(alignment === 'outside' ? 0 : 1);
      }
    } finally {
      release(backend, graphics, target);
    }
  });

  test('draw calls snapshot cap and width settings in a single Graphics', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 12;
    graphics.strokeOptions = { cap: 'square' };
    graphics.drawLine(32, 32, 96, 32);
    graphics.lineWidth = 4;
    graphics.strokeOptions = { cap: 'butt' };
    graphics.drawLine(32, 72, 96, 72);

    try {
      const pixels = await render(backend, graphics, target);
      expect(alpha(pixels, 28, 32)).toBe(1);
      expect(alpha(pixels, 28, 72)).toBe(0);
      expect(alpha(pixels, 64, 36)).toBe(1);
      expect(alpha(pixels, 64, 76)).toBe(0);
    } finally {
      release(backend, graphics, target);
    }
  });

  test('a projected diagonal gradient stroke preserves its authored UV color mapping under zoom', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size, { format: TextureFormat.Rgba8Srgb });
    const graphics = new Graphics();
    const gradient = new LinearGradient([
      { offset: 0, color: Color.red },
      { offset: 1, color: Color.blue },
    ]);
    graphics.lineWidth = 6;
    graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
    graphics.strokeStyle = gradient;
    graphics.setPosition(64, 64);
    graphics.drawLine(-8, -16, 8, 16);
    const authoredHalfWidth = 8 + (3 * 16) / Math.hypot(8, 16);

    try {
      for (const zoom of [1, 3]) {
        target.view.resize(size, size).setCenter(64, 64).setZoom(zoom);
        const pixels = await render(backend, graphics, target);

        for (const sign of [-1, 1]) {
          const x = Math.floor(64 + sign * 4 * zoom);
          const y = Math.floor(64 + sign * 8 * zoom);
          const authoredX = (x + 0.5 - 64) / zoom;
          const u = (authoredX + authoredHalfWidth) / (authoredHalfWidth * 2);
          const index = (y * size + x) * 4;
          expect(pixels[index + 3], `opaque gradient interior at zoom ${zoom}`).toBe(255);
          expect(Math.abs(pixels[index]! - (1 - u) * 255), `red UV sample at zoom ${zoom}`).toBeLessThan(5);
          expect(Math.abs(pixels[index + 2]! - u * 255), `blue UV sample at zoom ${zoom}`).toBeLessThan(5);
          expect(pixels[index + 1]).toBe(0);
        }
      }
    } finally {
      gradient.destroy();
      release(backend, graphics, target);
    }
  });

  test('a detached analytic alpha mask keeps the enclosing screen metric and restores explicit target units', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const independent = new RenderTexture(size * 2, size * 2);
    const graphics = new Graphics();
    const mask = new Graphics();
    graphics.fillColor = Color.white;
    graphics.drawRectangle(0, 0, size, size);
    mask.lineColor = Color.white;
    mask.lineWidth = 2;
    mask.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
    mask.drawLine(56, 64, 72, 64);
    graphics.mask = mask;
    target.view.resize(size, size).setCenter(64, 64).setZoom(4);
    independent.view.resize(size, size).setCenter(64, 64).setZoom(4);

    try {
      expect(mask.parent).toBeNull();
      const masked = await render(backend, graphics, target);
      expect(Math.abs(area(masked) - 64 * 2), `masked area ${area(masked)}`).toBeLessThan(1);

      // This ordinary target has twice as many texels but no inherited capture metric.
      const direct = await render(backend, mask, independent);
      expect(Math.abs(area(direct) - 128 * 2), `independent target area ${area(direct)}`).toBeLessThan(1);
    } finally {
      backend.setRenderTarget(null);
      mask.destroy();
      independent.destroy();
      release(backend, graphics, target);
    }
  });

  test('a cached screen stroke preserves its projected width after view zoom and target density change', async () => {
    const backend = await fixture.create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.lineColor = Color.white;
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
    graphics.drawLine(56, 64, 72, 64);
    graphics.cacheAsTexture = true;
    target.view.resize(size, size).setCenter(64, 64);

    const check = (pixels: Uint8ClampedArray, dimension: number, projectedLength: number): void => {
      let activePixels = 0;

      for (let index = 3; index < pixels.length; index += 4) {
        activePixels += Number(pixels[index]! > 0);
      }

      // Cache capture and final composition each round RGBA8 alpha by at most
      // 0.5/255. Bilinear interpolation is a convex combination of those samples.
      const quantizationBudget = activePixels / 255 + 0.0001;
      expect(
        Math.abs(area(pixels) - projectedLength * 2),
        `cached area ${area(pixels)}, quantization budget ${quantizationBudget}`,
      ).toBeLessThan(quantizationBudget);

      for (const x of [dimension / 2 - projectedLength / 4, dimension / 2, dimension / 2 + projectedLength / 4]) {
        let column = 0;
        let active = 0;

        for (let y = 0; y < dimension; y++) {
          const coverage = alpha(pixels, x, y, dimension);
          column += coverage;
          active += Number(coverage > 0);
        }

        expect(Math.abs(column - 2), `cached interior width ${column} at column ${x}`).toBeLessThan(active / 255 + 0.0001);
      }
    };

    try {
      const initial = await render(backend, graphics, target);
      check(initial, size, 16);
      target.view.setZoom(4);
      const zoomed = await render(backend, graphics, target);
      check(zoomed, size, 64);
      target.setSize(size * 2, size * 2);
      target.view.resize(size, size).setCenter(64, 64).setZoom(4);
      const denser = await render(backend, graphics, target);
      check(denser, size * 2, 128);
    } finally {
      release(backend, graphics, target);
    }
  });

  for (const pixelRatio of [1, 2]) {
    test(`the root canvas maps six screen units to ${6 * pixelRatio} device pixels at DPR ${pixelRatio}`, async ctx => {
      const backend = await fixture.createRoot(size, pixelRatio);
      const graphics = new Graphics();
      const device = backend instanceof WebGpuBackend ? backend.device : null;
      graphics.lineColor = Color.white;
      graphics.lineWidth = 6;
      graphics.strokeOptions = { widthSpace: 'screen', cap: 'butt' };
      graphics.setPosition(64, 64).setScale(5, 0.25);
      graphics.drawLine(-8, 0, 8, 0);

      try {
        device?.pushErrorScope('validation');
        expect(backend.rootResolution).toBe(pixelRatio);
        backend.clear(Color.black);
        graphics.render(backend);
        backend.flush();
        expect((await device?.popErrorScope())?.message ?? null).toBeNull();
        const pixels = fixture.rootPixels(backend);
        const physical = size * pixelRatio;
        let lit = 0;

        for (let y = 0; y < physical; y++) {
          lit += Number(pixels[(y * physical + physical / 2) * 4]! > 127);
        }

        expect(lit).toBe(6 * pixelRatio);
      } catch (error) {
        if (backend instanceof WebGpuBackend && isDeviceLoss(error)) {
          // eslint-disable-next-line vitest/no-disabled-tests -- intentional runtime guard: software adapters can lose the root presentation device
          ctx.skip('WebGPU device lost during root-canvas rendering; this host did not qualify root DPR stroke widths.');

          return;
        }

        throw error;
      } finally {
        graphics.destroy();
        backend.destroy();
      }
    });
  }
};
