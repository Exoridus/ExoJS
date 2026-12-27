import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { Frame } from 'playwright';

export interface CaptureWindow extends Window {
  captureReady?: boolean;
  stepCapture?: (time: number) => Promise<void>;
  captureContexts?: WeakMap<HTMLCanvasElement, string>;
  /** The canvas as drawn by the last step, for a renderer whose frames may never reach the page's compositor. */
  capturePixels?: string;
}

// Playwright serializes this whole function into the preview before its import map runs.
export const installCapture = ({ seed, example, renderer }: { seed: number; example?: string; renderer: string }): void => {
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
  const gl = new Set<WebGLRenderingContext>();
  const devices = new Set<GPUDevice>();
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
    const context = Reflect.apply(getContext, this, [kind, ...args]) as WebGLRenderingContext | null;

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
  }

  state.stepCapture = async time => {
    clock = time;

    for (const handle of [...callbacks.keys()]) {
      const callback = callbacks.get(handle);
      callbacks.delete(handle);
      callback?.(clock);
    }

    if (renderer === 'webgpu') {
      // Only readable in the task that drew it.
      state.capturePixels = document.querySelector('canvas')?.toDataURL('image/png');
    }

    for (const context of gl) {
      if (context.isContextLost()) {
        throw new Error('The WebGL context was lost.');
      }

      context.finish();
    }

    if (renderer === 'webgpu' && devices.size === 0) {
      throw new Error('No tracked WebGPU device submitted the capture frame.');
    }

    await Promise.all([...devices].map(device => device.queue.onSubmittedWorkDone()));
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
