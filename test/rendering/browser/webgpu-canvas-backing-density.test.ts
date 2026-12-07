/**
 * The frame is rasterized at the density of the canvas backing store, not at
 * `logical x pixelRatio`. A sizing policy that holds the logical view while the
 * render resolution follows the host would otherwise have every frame resampled
 * once more on its way to the canvas: magnified (blurred) under
 * `ResponsiveCanvasSizing` on a host larger than the base view, rendered at the
 * full base resolution and thrown away under `CappedResolutionCanvasSizing` on
 * a smaller one.
 *
 * Runs in the WebGPU lane because it is the only browser project with both
 * backends available:  pnpm test:browser:webgpu
 */

import { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import type { CanvasSizing } from '#core/sizing/CanvasSizing';
import { CappedResolutionCanvasSizing } from '#core/sizing/CappedResolutionCanvasSizing';
import { FixedResolutionCanvasSizing } from '#core/sizing/FixedResolutionCanvasSizing';
import { ResponsiveCanvasSizing } from '#core/sizing/ResponsiveCanvasSizing';
import { Graphics } from '#rendering/primitives/Graphics';
import type { RenderingContext } from '#rendering/RenderingContext';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { webGpuAvailable } from './_backendSetup';

type BackendChoice = 'webgl2' | 'webgpu';

const BASE_WIDTH = 64;
const BASE_HEIGHT = 36;

const live: Array<{ app: Application; host: HTMLElement }> = [];

afterEach(async () => {
  for (const { app, host } of live.splice(0)) {
    await app.destroy();
    host.remove();
  }
});

const nextFrame = async (): Promise<void> => {
  await new Promise<void>(resolve => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
};

/** One application under `sizing` in a host of the given CSS size, drawing `draw` once. */
const runFrame = async (
  backend: BackendChoice,
  sizing: CanvasSizing,
  hostWidth: number,
  hostHeight: number,
  draw: (context: RenderingContext) => void,
): Promise<Application> => {
  const host = document.createElement('div');

  host.style.cssText = `position: absolute; left: 0; top: 0; width: ${hostWidth}px; height: ${hostHeight}px;`;
  document.body.append(host);

  class ProbeScene extends Scene {
    public override draw(context: RenderingContext): void {
      draw(context);
    }
  }

  const app = new Application({
    backend: { type: backend },
    clearColor: Color.black,
    hello: false,
    canvas: { width: BASE_WIDTH, height: BASE_HEIGHT, pixelRatio: 1, sizing, mount: host },
    scenes: { ProbeScene },
    rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true, depth: false } },
  });

  live.push({ app, host });
  await app.start(ProbeScene);
  await nextFrame();
  app.update();

  return app;
};

/** One row of the canvas as red bytes, read back in the same task as the frame. */
const readRow = (app: Application, y: number): number[] => {
  const { width, height } = app.canvas;
  const backend = app.backend;
  let pixels: Uint8ClampedArray | Uint8Array;
  let rowOffset: number;

  if (backend instanceof WebGl2Backend) {
    const gl = backend.context;

    pixels = new Uint8Array(width * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, height - 1 - y, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    rowOffset = 0;
  } else {
    const readback = document.createElement('canvas');

    readback.width = width;
    readback.height = height;

    const ctx = readback.getContext('2d')!;

    ctx.drawImage(app.canvas as HTMLCanvasElement, 0, 0);
    pixels = ctx.getImageData(0, 0, width, height).data;
    rowOffset = y * width * 4;
  }

  return Array.from({ length: width }, (_, x) => pixels[rowOffset + x * 4]!);
};

const surfacePixelRatio = (app: Application): number => (app.backend as WebGl2Backend | WebGpuBackend).surfacePixelRatio;

const describeBackend = (backend: BackendChoice): void => {
  describe(backend, () => {
    beforeEach(async ctx => {
      if (backend === 'webgpu' && !(await webGpuAvailable())) {
        ctx.skip('no WebGPU adapter');
      }
    });

    test('a responsive canvas larger than the base view draws edges on its own pixel grid', async () => {
      // Logical 64x36 across a 96x54 backing store: one logical unit is 1.5
      // device pixels, so stripes 8 logical units wide end on whole device
      // pixels (12, 24, 36, ...). Drawn straight into the backing store they
      // are pure black and white; magnified from a 64x36 frame they are not.
      const stripes = new Graphics();

      stripes.fillColor = Color.white;

      for (let x = 0; x < BASE_WIDTH; x += 16) {
        stripes.drawRectangle(x, 0, 8, BASE_HEIGHT);
      }

      const app = await runFrame(backend, new ResponsiveCanvasSizing(), 96, 54, context => context.render(stripes));

      expect([app.width, app.height, app.canvas.width, app.canvas.height]).toEqual([64, 36, 96, 54]);
      expect(readRow(app, 27).filter(red => red !== 0 && red !== 255)).toEqual([]);
      expect(app.frameTexture.width).toBe(96);
      expect(surfacePixelRatio(app)).toBe(1.5);
      stripes.destroy();
    });

    test('the frame and the glyph raster density follow a host resize across a quarter step', async () => {
      const app = await runFrame(backend, new ResponsiveCanvasSizing(), 96, 54, () => {});
      const host = (app.canvas as HTMLCanvasElement).parentElement!;

      host.style.width = '128px';
      host.style.height = '72px';
      // Observed after layout; a host change may also wait for a quiet period.
      await new Promise<void>(resolve => {
        setTimeout(resolve, 400);
      });
      app.update();

      expect([app.canvas.width, app.canvas.height]).toEqual([128, 72]);
      expect([app.frameTexture.width, app.frameTexture.height]).toEqual([128, 72]);
      expect(surfacePixelRatio(app)).toBe(2);
    });

    test('a capped canvas below the base resolution renders no more pixels than it shows', async () => {
      const app = await runFrame(backend, new CappedResolutionCanvasSizing(), 32, 18, () => {});

      expect([app.width, app.height, app.canvas.width, app.canvas.height]).toEqual([64, 36, 32, 18]);
      expect([app.frameTexture.width, app.frameTexture.height]).toEqual([32, 18]);
      expect(surfacePixelRatio(app)).toBe(0.5);
    });

    test('a fixed-resolution canvas keeps the configured raster density', async () => {
      const app = await runFrame(backend, new FixedResolutionCanvasSizing(), 96, 54, () => {});

      expect([app.canvas.width, app.canvas.height, app.frameTexture.width]).toEqual([64, 36, 64]);
      expect(surfacePixelRatio(app)).toBe(1);
    });
  });
};

describeBackend('webgl2');
describeBackend('webgpu');
