import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { Frame } from 'playwright';

export interface CaptureWindow extends Window {
  captureReady?: boolean;
  stepCapture?: (time: number) => Promise<void>;
  captureContexts?: WeakMap<HTMLCanvasElement, string>;
  /** The picture drawn by the last step, when `readsTexture` is set. */
  capturePixels?: string;
}

// Playwright serializes this whole function into the preview before its import map runs.
export const installCapture = ({
  seed,
  example,
  renderer,
  readsTexture = false,
}: {
  seed: number;
  example?: string;
  renderer: string;
  /** Draw WebGPU frames into a texture of our own and read that one. On Linux a software canvas hands out a blank picture. */
  readsTexture?: boolean;
}): void => {
  const state = window as CaptureWindow;

  // A preview frame that is inserted anew keeps the window of its blank first document, and only that one runs this script.
  if (window === window.top && !location.pathname.endsWith('/preview.html')) {
    return;
  }

  if (example) {
    sessionStorage.setItem(
      'exo-capture',
      `import(${JSON.stringify(example)}).then(() => { window.captureReady = true; }).catch(reportError);`,
    );
  }

  let random = seed;

  Math.random = () => {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;

    return random / 0x100000000;
  };

  const contexts = new WeakMap<HTMLCanvasElement, string>();
  const gl = new Set<WebGL2RenderingContext>();
  const devices = new Set<GPUDevice>();
  const surfaces = new Map<GPUCanvasContext, { configuration: GPUCanvasConfiguration; texture?: GPUTexture }>();
  const request = window.requestAnimationFrame.bind(window);
  const callbacks = new Map<number, FrameRequestCallback>();
  let id = 0;
  let clock = 0;

  // Window-local clock keeps the runtime's initial timestamp in the RAF time domain.
  const clockSource = {
    read(): number {
      return clock;
    },
  };
  Object.defineProperty(performance, 'now', { value: clockSource.read });

  window.requestAnimationFrame = callback => {
    callbacks.set(++id, callback);

    return id;
  };

  window.cancelAnimationFrame = handle => {
    callbacks.delete(handle);
  };

  state.captureContexts = contexts;

  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
    const context = Reflect.apply(getContext, this, [kind, ...args]) as WebGL2RenderingContext | null;

    if (context && (kind === 'webgl2' || kind === 'webgpu')) {
      contexts.set(this, kind);

      // Under WebGPU a WebGL2 context is only the engine's capability probe, which it discards at once.
      if (kind === 'webgl2' && renderer === 'webgl2') {
        gl.add(context);
      }
    }

    return context;
  } as typeof getContext;

  if (renderer === 'webgl2') {
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: undefined });
  } else {
    const adapter = globalThis.GPUAdapter?.prototype;

    if (adapter) {
      const requestDevice = adapter.requestDevice;

      adapter.requestDevice = async function (...args) {
        const device = await requestDevice.apply(this, args);
        devices.add(device);

        return device;
      };
    }

    if (readsTexture && globalThis.GPUCanvasContext) {
      const prototype = GPUCanvasContext.prototype;
      const configure = prototype.configure;

      prototype.configure = function (this: GPUCanvasContext, configuration) {
        configure.call(this, configuration);
        surfaces.get(this)?.texture?.destroy();
        surfaces.set(this, { configuration });
      };

      prototype.getCurrentTexture = function (this: GPUCanvasContext) {
        const surface = surfaces.get(this)!;
        const { width, height } = this.canvas;

        if (surface.texture?.width !== width || surface.texture.height !== height) {
          surface.texture?.destroy();
          surface.texture = surface.configuration.device.createTexture({
            size: [width, height],
            format: surface.configuration.format,
            viewFormats: surface.configuration.viewFormats,
            usage: (surface.configuration.usage ?? GPUTextureUsage.RENDER_ATTACHMENT) | GPUTextureUsage.COPY_SRC,
          });
        }

        return surface.texture;
      };
    }
  }

  // An object keeps the function free of a helper that the bundler would add outside the serialized body.
  const reader = {
    async read(): Promise<string | undefined> {
      const canvas = document.querySelector('canvas');
      const surface = [...surfaces].find(([context]) => context.canvas === canvas)?.[1];

      if (!surface?.texture) {
        return undefined;
      }

      const { texture } = surface;
      const { device } = surface.configuration;
      const { width, height } = texture;
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
      const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const source = new Uint8Array(buffer.getMappedRange());
      const image = new ImageData(width, height);
      const red = texture.format.startsWith('bgra') ? 2 : 0;

      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const from = y * bytesPerRow + x * 4;
          image.data.set([source[from + red]!, source[from + 1]!, source[from + 2 - red]!, 255], (y * width + x) * 4);
        }
      }

      buffer.destroy();
      const picture = document.createElement('canvas');
      picture.width = width;
      picture.height = height;
      picture.getContext('2d')!.putImageData(image, 0, 0);

      return picture.toDataURL('image/png');
    },
  };

  state.stepCapture = async time => {
    clock = time;

    for (const handle of [...callbacks.keys()]) {
      const callback = callbacks.get(handle);
      callbacks.delete(handle);
      callback?.(clock);
    }

    for (const context of gl) {
      if (context.isContextLost()) {
        throw new Error('The WebGL context was lost.');
      }

      // Chromium only flushes on finish(), so the screenshot would have to wait for frames that are still being drawn.
      const drawn = context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
      const deadline = Date.now() + 300_000;
      let result: GLenum;
      context.flush();

      while ((result = context.clientWaitSync(drawn, 0, 0)) === context.TIMEOUT_EXPIRED && Date.now() < deadline) {
        await new Promise(done => setTimeout(done, 5));
      }

      context.deleteSync(drawn);

      if (result === context.TIMEOUT_EXPIRED || result === context.WAIT_FAILED) {
        throw new Error('WebGL did not finish the frame: the context was lost or the frame took more than five minutes.');
      }
    }

    if (renderer === 'webgpu' && devices.size === 0) {
      throw new Error('No tracked WebGPU device submitted the capture frame.');
    }

    await Promise.all([...devices].map(device => device.queue.onSubmittedWorkDone()));

    if (readsTexture) {
      state.capturePixels = await reader.read();
    }

    await new Promise<void>(done => request(() => done()));
  };
};

export const stepPreview = (frame: Frame, time: number): Promise<void> =>
  frame.evaluate(timestamp => (window as CaptureWindow).stepCapture!(timestamp), time);

export const previewCodecs = {
  vp9: { extension: 'webm', args: ['libvpx-vp9', '-crf', '32', '-b:v', '0'] },
  av1: { extension: 'webm', args: ['libaom-av1', '-crf', '35', '-b:v', '0', '-cpu-used', '6'] },
  h264: { extension: 'mp4', args: ['libx264', '-crf', '22', '-preset', 'fast', '-movflags', '+faststart'] },
} as const;

export const encodePreview = async (
  directory: string,
  fps: number,
  output: string,
  ffmpeg = 'ffmpeg',
  codec: keyof typeof previewCodecs = 'vp9',
): Promise<void> => {
  await promisify(execFile)(ffmpeg, [
    '-v',
    'error',
    '-y',
    '-framerate',
    String(fps),
    '-i',
    join(directory, '%04d.png'),
    '-an',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    ...previewCodecs[codec].args,
    output,
  ]);
};
