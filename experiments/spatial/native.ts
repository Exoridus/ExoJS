import {
  Application,
  BrowserPlatform,
  Color,
  Container,
  DataTexture,
  Scene,
  Sprite,
  TextureFormat,
  type RenderingContext,
} from '@codexo/exojs';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

// Independent ordinary-2D entry: no runtime spatial import until explicitly
// requested by the available-2d control. Setup projects a frozen fixture once.
class ManualPlatform extends BrowserPlatform {
  public override requestFrame(_callback: (timestamp: number) => void): number {
    return 1;
  }
  public override cancelFrame(_handle: number): void {}
}
const encode = (linear: number): number =>
  Math.round((linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055) * 255);
interface Settings {
  mode: string;
  count: number;
  dynamic: boolean;
  textureCount: number;
  orthographic: boolean;
  transparent: boolean;
  ui: boolean;
}
class NativeScene extends Scene {
  public settings: Settings = {
    mode: 'native-2d',
    count: 128,
    dynamic: false,
    textureCount: 1,
    orthographic: false,
    transparent: false,
    ui: false,
  };
  public time = 0;
  public prepareMs = 0;
  public drawMs = 0;
  public startupMs = 0;
  public container = new Container();
  private readonly textures: DataTexture[] = [];
  private readonly sprites: Sprite[] = [];
  private positions = new Float32Array(0);
  public override init(): void {
    this.configure({});
  }
  public configure(settings: Partial<Settings>): void {
    const start = performance.now();
    this.container.destroy();
    this.container = new Container();
    this.sprites.length = 0;
    for (const texture of this.textures) texture.destroy();
    this.textures.length = 0;
    this.settings = { ...this.settings, ...settings };
    if (this.settings.ui) throw new Error('Pure 2D reference intentionally excludes UI; use mixed UI diagnostics separately.');
    for (let t = 0; t < this.settings.textureCount; t++) {
      const pixels = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
          const offset = (y * 16 + x) * 4;
          const checker = ((x >> 2) + (y >> 2)) % 2 === 0;
          pixels[offset] = checker ? 245 : 125;
          pixels[offset + 1] = checker ? 245 : 145;
          pixels[offset + 2] = checker ? 245 : 170;
          pixels[offset + 3] = 255;
        }
      this.textures.push(new DataTexture({ width: 16, height: 16, format: TextureFormat.Rgba8, data: pixels }));
    }
    const side = Math.ceil(Math.sqrt(this.settings.count));
    const spacing = 12 / side;
    const size = Math.min(0.65, spacing * 0.72);
    const f = 1 / Math.tan(0.85 / 2);
    const cy = Math.cos(0.65);
    const sy = Math.sin(0.65);
    const cp = Math.cos(0.55);
    const sp = Math.sin(0.55);
    this.positions = new Float32Array(this.settings.count * 2);
    for (let i = 0; i < this.settings.count; i++) {
      const x = ((i % side) - (side - 1) / 2) * spacing;
      const y = (i % 7) * size * 0.1;
      const z = (Math.floor(i / side) - (side - 1) / 2) * spacing;
      const distance = this.settings.orthographic ? 19 : 19 - (sy * cp * x + sp * y + cy * cp * z);
      const pixelsPerUnit = (300 * f) / distance;
      const sx = 480 + (cy * x - sy * z) * pixelsPerUnit;
      const syScreen = 300 - (-sy * sp * x + cp * y - cy * sp * z) * pixelsPerUnit;
      const sprite = new Sprite(this.textures[i % this.settings.textureCount]!);
      sprite.setAnchor(0.5).setPosition(sx, syScreen);
      sprite.width = size * pixelsPerUnit;
      sprite.height = size * pixelsPerUnit;
      sprite.setTint(
        new Color(encode(0.16 + (i % 3) * 0.12), encode(0.6 + (i % 2) * 0.16), encode(0.88), this.settings.transparent ? 0.45 : 1),
      );
      this.positions[i * 2] = sx;
      this.positions[i * 2 + 1] = syScreen;
      this.container.addChild(sprite);
      this.sprites.push(sprite);
    }
    this.time = 0;
    this.startupMs = performance.now() - start;
  }
  public override draw(context: RenderingContext): void {
    const start = performance.now();
    if (this.settings.dynamic)
      for (let i = 0; i < this.sprites.length; i++)
        this.sprites[i]!.setPosition(this.positions[i * 2]!, this.positions[i * 2 + 1]! + Math.sin(this.time + i * 0.17) * 5);
    this.prepareMs = performance.now() - start;
    const drawStart = performance.now();
    context.render(this.container, { view: context.screenView });
    this.drawMs = performance.now() - drawStart;
  }
  public override destroy(): void {
    this.container.destroy();
    for (const texture of this.textures) texture.destroy();
    super.destroy();
  }
}

const params = new URLSearchParams(location.search);
const backendType = params.get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const platform = new ManualPlatform(canvas);
const app = new Application({
  canvas: { element: canvas, width: 960, height: 600, pixelRatio: 1 },
  backend: { type: backendType },
  platform,
  scenes: { NativeScene },
  clearColor: new Color(15, 23, 31),
  rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true } },
});
await app.start(NativeScene);
if (app.backend.backendType !== backendType) throw new Error(`Requested ${backendType}, got ${app.backend.backendType}.`);
const scene = app.scenes.currentScene as NativeScene;
const errors: string[] = [];
app.backend.onRenderError.add(error => errors.push(String(error)));
const timing = app.backend.setGpuTimingEnabled(true);
let imported = false;
const waitGpu = async (): Promise<void> => {
  if (app.backend instanceof WebGpuBackend) await app.backend.device.queue.onSubmittedWorkDone();
  else (app.backend as WebGl2Backend).context.finish();
};
const api = {
  ready: true,
  app,
  scene,
  configure: async (settings: Partial<Settings>): Promise<void> => {
    await waitGpu();
    if (settings.mode === 'available-2d') {
      await import('./SpatialRenderer');
      imported = true;
    }
    if (settings.mode === 'native-2d' && imported)
      throw new Error('Reload native.html before measuring a pristine reference after optional import.');
    scene.configure(settings);
  },
  setCamera: (): void => {
    throw new Error('The ordinary 2D reference uses a frozen camera fixture.');
  },
  step: async (time: number): Promise<Record<string, unknown>> => {
    scene.time = time;
    const start = performance.now();
    app.update(performance.now());
    const cpuMs = performance.now() - start;
    const stats = { ...app.backend.stats };
    const waitStart = performance.now();
    await waitGpu();
    const completionWaitMs = performance.now() - waitStart;
    if (errors.length > 0) throw new Error(errors.join('\n'));
    return {
      time,
      cpuMs,
      completionWaitMs,
      prepareMs: scene.prepareMs,
      drawMs: scene.drawMs,
      sortMs: 0,
      transformMs: 0,
      cullMs: 0,
      ...stats,
      spatialDraws: 0,
      pipelineChanges: null,
      bindingRequests: null,
      uploadCalls: null,
      spatialInstanceBytes: 0,
      spatialTargetBytes: 0,
      population: scene.settings.count,
      spatialSubmitted: 0,
      spatialCulled: 0,
    };
  },
  metadata: async (): Promise<Record<string, unknown>> => {
    let adapter: Record<string, unknown>;
    if (app.backend instanceof WebGl2Backend) {
      const gl = app.backend.context;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      adapter = {
        vendor: ext === null ? null : gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),
        renderer: ext === null ? null : gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
        version: gl.getParameter(gl.VERSION),
      };
    } else {
      const info = (app.backend as WebGpuBackend).device.adapterInfo;
      adapter = {
        vendor: info?.vendor,
        architecture: info?.architecture,
        device: info?.device,
        description: info?.description,
        source: 'actual ExoJS GPUDevice.adapterInfo',
      };
    }
    return {
      backend: app.backend.backendType,
      adapter,
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      resolution: [960, 600],
      devicePixelRatio: 1,
      timing,
      manual: true,
      errors: [...errors],
      optionalSpatialModuleImported: imported,
      ordinary2DEntry: true,
      gpuTimingCaveat: 'Asynchronous last resolved frame; not paired to this CPU sample.',
    };
  },
  verify: async (): Promise<Record<string, unknown>> => ({
    ordinary2DEntry: true,
    noSpatialResourcesConstructed: true,
    errors: [...errors],
  }),
  dispose: async (): Promise<void> => {
    await waitGpu();
    await app.destroy();
    platform.destroy();
  },
};
(window as unknown as { spatialLab: typeof api }).spatialLab = api;
await api.step(0);
