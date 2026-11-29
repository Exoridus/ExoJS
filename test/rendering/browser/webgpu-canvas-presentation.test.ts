/**
 * Presentation compensation and resize settlement against a real layout
 * engine: CSS transforms a `ResizeObserver` never reports, rotation that only
 * enlarges the bounding box, hidden hosts, and continuous resizing that must
 * not reallocate the backing store on every frame.
 *
 * Runs in the WebGPU lane because it is the only browser project with both
 * backends available:  pnpm test:browser:webgpu
 */

import { Application } from '#core/Application';
import type { CanvasSizing } from '#core/sizing/CanvasSizing';
import { CappedResolutionCanvasSizing } from '#core/sizing/CappedResolutionCanvasSizing';
import { FixedResolutionCanvasSizing } from '#core/sizing/FixedResolutionCanvasSizing';
import { ResponsiveCanvasSizing } from '#core/sizing/ResponsiveCanvasSizing';

import { webGpuAvailable } from './_backendSetup';

type BackendChoice = 'webgl2' | 'webgpu';

const BASE_WIDTH = 640;
const BASE_HEIGHT = 360;
/** Longest a pure transform change can take to commit: one probe interval plus the longest quiet period, with slack. */
const PRESENTATION_LATENCY_MS = 500 + 250 + 250;

interface Mounted {
  readonly app: Application;
  readonly host: HTMLDivElement;
  readonly frame: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  /** Every write to the canvas backing store, as [width, height] after the write. */
  readonly backingWrites: Array<[number, number]>;
}

const live: Mounted[] = [];

afterEach(async () => {
  for (const { app, frame } of live.splice(0)) {
    await app.destroy();
    frame.remove();
  }
});

const nextFrame = async (): Promise<void> => {
  await new Promise<void>(resolve => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
};

const wait = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => {
    setTimeout(resolve, ms);
  });
};

/**
 * An application under `sizing` in a host of the given CSS size, inside a
 * frame element a test can transform. The canvas counts its backing-store
 * writes so a test can tell a settled commit from a reallocation per event.
 */
const mount = async (
  backend: BackendChoice,
  sizing: CanvasSizing,
  hostWidth: number,
  hostHeight: number,
  options: { pixelRatio?: number } = {},
): Promise<Mounted> => {
  const frame = document.createElement('div');
  const host = document.createElement('div');
  const canvas = document.createElement('canvas');
  const backingWrites: Array<[number, number]> = [];
  const widthSetter = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!.set!;
  const heightSetter = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height')!.set!;

  // Both setters run for every commit that moves the backing store; record once, on the height.
  Object.defineProperty(canvas, 'width', {
    configurable: true,
    get: () => Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width')!.get!.call(canvas) as number,
    set: (value: number) => {
      widthSetter.call(canvas, value);
    },
  });
  Object.defineProperty(canvas, 'height', {
    configurable: true,
    get: () => Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height')!.get!.call(canvas) as number,
    set: (value: number) => {
      heightSetter.call(canvas, value);
      backingWrites.push([canvas.width, value]);
    },
  });

  frame.style.cssText = 'position: absolute; left: 0; top: 0; transform-origin: 0 0;';
  host.style.cssText = `width: ${hostWidth}px; height: ${hostHeight}px;`;
  host.append(canvas);
  frame.append(host);
  document.body.append(frame);

  const app = new Application({
    hello: false,
    backend: { type: backend },
    canvas: { element: canvas, width: BASE_WIDTH, height: BASE_HEIGHT, sizing, ...options },
  });
  const mounted = { app, host, frame, canvas, backingWrites };

  live.push(mounted);
  await nextFrame();
  await nextFrame();
  backingWrites.length = 0;

  return mounted;
};

const backing = (app: Application): [number, number] => [app.canvas.width, app.canvas.height];

const describeBackend = (backend: BackendChoice): void => {
  describe(backend, () => {
    beforeEach(async ctx => {
      if (backend === 'webgpu' && !(await webGpuAvailable())) {
        ctx.skip('no WebGPU adapter');
      }
    });

    test('a responsive canvas inside a 0.8125 CSS scale renders at the size it is shown', async () => {
      const { app, frame, canvas, backingWrites } = await mount(backend, new ResponsiveCanvasSizing(), 1280, 720);

      expect(backing(app)).toEqual([1280, 720]);

      frame.style.transform = 'scale(0.8125)';
      await wait(PRESENTATION_LATENCY_MS);

      expect(backing(app)).toEqual([1040, 585]);
      expect(backingWrites).toHaveLength(1);
      // The layout box and the logical view are the policy's, untouched.
      expect(canvas.style.width).toBe('1280px');
      expect([app.width, app.height]).toEqual([640, 360]);
    });

    test('a capped canvas follows a CSS downscale but never renders above the base resolution', async () => {
      const { app, frame } = await mount(backend, new CappedResolutionCanvasSizing(), 640, 360);

      frame.style.transform = 'scale(0.5)';
      await wait(PRESENTATION_LATENCY_MS);
      expect(backing(app)).toEqual([320, 180]);

      frame.style.transform = 'scale(2)';
      await wait(PRESENTATION_LATENCY_MS);
      expect(backing(app)).toEqual([640, 360]);
    });

    test('a fixed-resolution canvas and an explicit pixel ratio leave CSS scaling to the browser', async () => {
      const fixed = await mount(backend, new FixedResolutionCanvasSizing(), 640, 360);
      const explicit = await mount(backend, new ResponsiveCanvasSizing(), 640, 360, { pixelRatio: 1 });

      fixed.frame.style.transform = 'scale(0.5)';
      explicit.frame.style.transform = 'scale(0.5)';
      await wait(PRESENTATION_LATENCY_MS);

      expect(backing(fixed.app)).toEqual([640, 360]);
      expect(backing(explicit.app)).toEqual([640, 360]);
      expect(fixed.backingWrites).toEqual([]);
      expect(explicit.backingWrites).toEqual([]);
    });

    test('rotation never reads as extra density, even where it enlarges the bounding box evenly', async () => {
      // A square host rotated 45 degrees has a bounding box sqrt(2) larger on
      // both axes - indistinguishable from a uniform scale by the box alone.
      const square = await mount(backend, new ResponsiveCanvasSizing(), 400, 400);
      const wide = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);
      // Control: the same probe on an unrotated scale does compensate.
      const control = await mount(backend, new ResponsiveCanvasSizing(), 400, 400);

      square.frame.style.transform = 'rotate(45deg)';
      wide.frame.style.transform = 'rotate(90deg) scale(0.5)';
      control.frame.style.transform = 'scale(0.5)';
      await wait(PRESENTATION_LATENCY_MS);

      expect(backing(control.app)).toEqual([200, 200]);
      expect(backing(square.app)).toEqual([400, 400]);
      expect(backing(wide.app)).toEqual([640, 360]);
      expect(square.backingWrites).toEqual([]);
      expect(wide.backingWrites).toEqual([]);
    });

    test('continuous resizing reallocates the backing store once, after it stops', async () => {
      const { app, host, canvas, backingWrites } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);
      const started = performance.now();

      for (let step = 1; step <= 30; step++) {
        host.style.width = `${640 + step * 8}px`;
        await nextFrame();
        // The CSS box follows every frame, the backing store does not.
        expect.soft(canvas.style.width).toBe(`${640 + step * 8}px`);
      }

      // A runner stalling a frame for longer than the quiet period may commit
      // once mid-drag; reallocating per frame would be thirty writes.
      expect(backingWrites.length).toBeLessThanOrEqual(1);

      while (app.canvas.width !== 880 && performance.now() - started < 5000) {
        await nextFrame();
      }

      expect(backing(app)).toEqual([880, 360]);
      expect(backingWrites.length).toBeLessThanOrEqual(2);
      expect(backingWrites.at(-1)).toEqual([880, 360]);
      expect(app.width).toBeCloseTo((360 * 880) / 360, 5);
    });

    test('a rotation inside a shadow tree or a perspective scale is not mistaken for density', async () => {
      const shadowed = await mount(backend, new ResponsiveCanvasSizing(), 400, 400);
      const shadowHost = document.createElement('div');
      const root = shadowHost.attachShadow({ mode: 'open' });

      // Move the host (with its canvas) into a shadow tree whose host is rotated.
      shadowed.frame.replaceWith(shadowHost);
      root.append(shadowed.frame);
      shadowHost.style.cssText = 'position: absolute; left: 0; top: 0; transform: rotate(45deg); transform-origin: 0 0;';

      const deep = await mount(backend, new ResponsiveCanvasSizing(), 400, 400);

      deep.frame.style.perspective = '200px';
      deep.host.style.transform = 'translateZ(100px)';
      await wait(PRESENTATION_LATENCY_MS);

      expect(backing(shadowed.app)).toEqual([400, 400]);
      expect(backing(deep.app)).toEqual([400, 400]);
      shadowHost.remove();
    });

    test('repeated identical measurements write nothing', async () => {
      const { host, backingWrites } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      for (let step = 0; step < 5; step++) {
        host.style.width = '641px';
        await nextFrame();
        host.style.width = '640px';
        await nextFrame();
      }

      await wait(400);
      expect(backingWrites).toEqual([]);
    });

    test('a percentage-sized host follows its container', async () => {
      const { app, host, frame } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      frame.style.width = '800px';
      host.style.width = '50%';
      await wait(400);

      expect(backing(app)).toEqual([400, 360]);
    });

    test('a hidden host is sat out and its first size after being revealed commits at once', async () => {
      const { app, host } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      host.style.display = 'none';
      await nextFrame();
      await nextFrame();
      host.style.width = '500px';
      host.style.display = '';
      await nextFrame();
      await nextFrame();

      expect(backing(app)).toEqual([500, 360]);
    });

    test('an explicit resize while a change is settling takes over at once', async () => {
      const { app, host } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      host.style.width = '700px';
      await nextFrame();
      await nextFrame();
      app.resize(320, 180);

      // The policy re-attaches against the host as it is now, at once.
      expect(backing(app)).toEqual([700, 360]);
      expect(app.height).toBe(180);

      await wait(400);
      expect(backing(app)).toEqual([700, 360]);
    });

    test('replacing the policy or destroying the application drops a change still settling', async () => {
      const replaced = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      replaced.host.style.width = '700px';
      await nextFrame();
      await nextFrame();
      replaced.app.sizing = new FixedResolutionCanvasSizing();
      await wait(400);
      expect(backing(replaced.app)).toEqual([640, 360]);

      const destroyed = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      destroyed.host.style.width = '700px';
      await nextFrame();
      await nextFrame();
      live.splice(live.indexOf(destroyed), 1);
      await destroyed.app.destroy();
      await wait(400);
      expect(destroyed.backingWrites).toEqual([]);
      destroyed.frame.remove();
    });

    test('pointer coordinates stay on the logical view before, during and after settling', async () => {
      const { app, host, frame, canvas } = await mount(backend, new ResponsiveCanvasSizing(), 640, 360);

      const centre = (): { x: number; y: number } => {
        const rect = canvas.getBoundingClientRect();
        const surface = app.platform.getSurfaceMetrics();
        const u = (rect.left + rect.width / 2 - surface.left) / surface.width;
        const v = (rect.top + rect.height / 2 - surface.top) / surface.height;

        return app._backingStoreToLogical(u * surface.backingWidth, v * surface.backingHeight);
      };

      frame.style.transform = 'scale(0.75)';
      host.style.width = '720px';
      await nextFrame();
      await nextFrame();

      // Pending: CSS box moved, backing store and logical view not yet.
      expect(centre().x).toBeCloseTo(app.width / 2, 1);
      expect(centre().y).toBeCloseTo(app.height / 2, 1);

      await wait(PRESENTATION_LATENCY_MS);
      expect(backing(app)).toEqual([540, 270]);
      expect(centre().x).toBeCloseTo(app.width / 2, 1);
      expect(centre().y).toBeCloseTo(app.height / 2, 1);
    });
  });
};

describeBackend('webgl2');
describeBackend('webgpu');
