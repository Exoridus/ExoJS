/// <reference lib="dom" />

import { Application, buildInfo, Color, Scene } from '@codexo/exojs';
import { type AnimationController, type AnimationParameters } from '@codexo/exojs/animation';
import { BrowserPlatform } from '@codexo/exojs/platform';
import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { Texture } from '@codexo/exojs/rendering';
import { Skeleton } from '@codexo/exojs/skeleton';
import { parseSpineAtlas } from '@codexo/exojs/skeleton/spine';

import { inspectSpinePose, loadSpineCase, type SpineCase } from './spine-case.ts';

const width = 800;
const height = 700;

const deviceInfo = (app: Application, canvas: HTMLCanvasElement) => {
  if (app.backend.backendType === 'webgpu') {
    const device = (app.backend as WebGpuBackend).device;
    const info = device.adapterInfo;

    return {
      source: 'active WebGPU device',
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      isFallbackAdapter: info.isFallbackAdapter,
    };
  }

  const gl = canvas.getContext('webgl2')!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');

  return {
    source: 'active WebGL2 context',
    vendor: String(gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL ?? gl.VENDOR)),
    renderer: String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)),
    version: String(gl.getParameter(gl.VERSION)),
  };
};

/** The public platform seam lets screenshots name exact native simulation times. */
class SteppedPlatform extends BrowserPlatform {
  private _time = 0;
  private _callback: ((timestamp: number) => void) | null = null;

  public override now(): number {
    return this._time;
  }

  public override requestFrame(callback: (timestamp: number) => void): number {
    this._callback = callback;

    return 1;
  }

  public override cancelFrame(): void {
    this._callback = null;
  }

  public advance(seconds: number): void {
    const callback = this._callback;

    if (callback === null) {
      throw new Error('The application frame loop stopped during qualification.');
    }

    this._callback = null;
    this._time += seconds * 1000;
    callback(this._time);
  }
}

const fetchText = async (path: string): Promise<string> => {
  const response = await fetch(`/assets/${path}`);

  if (!response.ok) {
    throw new Error(`Asset ${path}: HTTP ${response.status}`);
  }

  return response.text();
};

const readCanvas = (canvas: HTMLCanvasElement) => {
  const copy = document.createElement('canvas');

  copy.width = width;
  copy.height = height;

  const context = copy.getContext('2d')!;

  context.drawImage(canvas, 0, 0);

  const pixels = context.getImageData(0, 0, width, height).data;
  let visiblePixels = 0;
  let hash = 2166136261;

  for (let index = 0; index < pixels.length; index += 4) {
    const contrast =
      Math.abs(pixels[index] - pixels[0]) + Math.abs(pixels[index + 1] - pixels[1]) + Math.abs(pixels[index + 2] - pixels[2]);

    if (contrast > 24) {
      visiblePixels++;
    }

    hash = Math.imul(hash ^ pixels[index], 16777619);
    hash = Math.imul(hash ^ pixels[index + 1], 16777619);
    hash = Math.imul(hash ^ pixels[index + 2], 16777619);
  }

  return { visiblePixels, pixelHash: (hash >>> 0).toString(16).padStart(8, '0') };
};

const createSpineBrowserCase = async (fixture: SpineCase, backend: 'webgl2' | 'webgpu') => {
  const [jsonText, atlasText] = await Promise.all([fetchText(fixture.json), fetchText(fixture.atlas)]);
  const json = JSON.parse(jsonText) as { skeleton: { spine: string; x?: number; y?: number; width?: number; height?: number } };
  const atlas = parseSpineAtlas(atlasText);
  const base = fixture.atlas.slice(0, fixture.atlas.lastIndexOf('/') + 1);
  const pages: Record<string, Texture> = {};

  for (const name of atlas.pages) {
    const image = new Image();

    image.src = `/assets/${base}${name}`;
    await image.decode();
    pages[name] = new Texture(image, { generateMipMap: false });
  }

  const { data, warnings, attachments } = loadSpineCase(json, atlasText, pages);
  const skeleton = new Skeleton(data, { skin: fixture.skin });
  const sourceWidth = json.skeleton.width || 600;
  const sourceHeight = json.skeleton.height || 600;
  const scale = Math.min((width - 120) / sourceWidth, (height - 120) / sourceHeight);

  skeleton.setScale(scale);
  skeleton.position.set(
    width / 2 - ((json.skeleton.x ?? 0) + sourceWidth / 2) * scale,
    height / 2 + ((json.skeleton.y ?? 0) + sourceHeight / 2) * scale,
  );

  class FixtureScene extends Scene {
    public override init(): void {
      this.root.addChild(skeleton);
    }
  }

  const canvas = document.createElement('canvas');

  canvas.dataset['spine'] = fixture.id;
  document.body.append(canvas);

  const platform = new SteppedPlatform(canvas);
  const app = new Application({
    backend: { type: backend },
    platform,
    canvas: { element: canvas, width, height, pixelRatio: 1 },
    rendering: { webglAttributes: { preserveDrawingBuffer: true, antialias: false } },
    scenes: { FixtureScene },
    clearColor: new Color(22, 30, 42),
    hello: false,
  });
  const errors: string[] = [];

  app.onError.add(error => errors.push(error.message));
  await app.start(FixtureScene);

  if (app.backend.backendType !== backend) {
    throw new Error(`Requested ${backend}, but the application selected ${app.backend.backendType}.`);
  }

  const check = (): void => {
    if (errors.length > 0) {
      throw new Error(errors.join('\n'));
    }

    inspectSpinePose(skeleton);
  };

  const frame = () => {
    platform.advance(0);
    check();

    return { ...readCanvas(canvas), drawCalls: app.backend.stats.drawCalls };
  };

  const setup = frame();

  if (setup.visiblePixels < 64 || setup.drawCalls === 0) {
    throw new Error('Setup pose did not produce visible textured geometry.');
  }

  let controller: AnimationController<AnimationParameters, 'clip'> | null = null;

  const play = (name: string, loop = false): void => {
    controller?.destroy();
    skeleton.setToSetupPose();
    controller = skeleton.animate({ states: { clip: { clip: data.animation(name), loop } } });
    controller.play('clip');
  };

  return {
    metadata: {
      fixture,
      backend: app.backend.backendType,
      device: deviceInfo(app, canvas),
      build: buildInfo,
      spineVersion: json.skeleton.spine,
      warnings,
      attachments,
      setup,
    },
    sample(name: string, time: number) {
      play(name);
      controller!.seek(time);

      return { animation: name, time, ...frame() };
    },
    sweep() {
      const clips = [];

      for (const [name, clip] of data.animations) {
        play(name);

        const poses = new Set<string>();
        const pictures = new Set<string>();
        let nonblankSamples = 0;

        for (let sample = 0; sample <= 16; sample++) {
          controller!.seek((clip.duration * sample) / 16);

          const pixels = frame();

          poses.add(inspectSpinePose(skeleton).signature);
          pictures.add(pixels.pixelHash);
          nonblankSamples += pixels.visiblePixels >= 64 ? 1 : 0;
        }

        clips.push({
          name,
          duration: clip.duration,
          samples: 17,
          distinctPoses: poses.size,
          distinctImages: pictures.size,
          nonblankSamples,
        });
      }

      return clips;
    },
    async motion(name: string, seconds: number) {
      play(name, true);

      const start = performance.now();
      let previous = start;
      let frames = 0;
      let simulationSeconds = 0;
      const poses = new Set<string>();

      while (performance.now() - start < seconds * 1000) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

        const now = performance.now();
        const delta = Math.min((now - previous) / 1000, 0.1);

        platform.advance(delta);
        check();
        poses.add(inspectSpinePose(skeleton).signature);
        simulationSeconds += delta;
        previous = now;
        frames++;
      }

      if (frames < 2 || poses.size < 2) {
        throw new Error('The native animation did not advance during the motion capture.');
      }

      return {
        animation: name,
        frames,
        distinctPoses: poses.size,
        simulationSeconds,
        wallSeconds: (performance.now() - start) / 1000,
        timing: 'wall-clock observation',
      };
    },
    async destroy() {
      await app.destroy();
      platform.destroy();

      for (const texture of Object.values(pages)) {
        texture.destroy();
      }

      canvas.remove();
    },
  };
};

export interface SpineBrowserHarness {
  create: typeof createSpineBrowserCase;
  active: Awaited<ReturnType<typeof createSpineBrowserCase>> | null;
}

declare global {
  interface Window {
    spineQualification: SpineBrowserHarness;
  }
}

window.spineQualification = { create: createSpineBrowserCase, active: null };
