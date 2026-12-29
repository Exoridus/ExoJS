import {
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Scene,
  SceneTransition,
  type SceneTransitionEnvironment,
  type SceneTransitionRequirements,
  type SceneTransitionSelection,
  type SceneTransitionSession,
  type Seconds,
  Time,
} from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { ColorMatrixFilter, FilterPass, Graphics, type RenderingContext, Sprite, Texture } from '@codexo/exojs/rendering';
import {
  BurnAwaySceneTransition,
  ParticleDissolveSceneTransition,
  ParticleMorphSceneTransition,
  ParticleReconstructSceneTransition,
  PixelDissolveSceneTransition,
  StarIrisSceneTransition,
} from '@codexo/exojs/vfx';

/** Browser-side measurement harness; bundled and driven by compare.ts. Frames are stepped manually, never by requestAnimationFrame. */
export interface CaseSpec {
  readonly backend: 'webgpu' | 'webgl2';
  readonly kind: 'native' | 'pixelfx';
  readonly id: string;
  readonly totalSeconds: number;
  readonly atlasUrl?: string;
  readonly effect?: { frameCount: number; columns: number; coverEnd: number; width: number; height: number; fps: number };
  readonly dump?: number[];
}

const width = 320;
const height = 180;
const fps = 30;

const pattern = (night: boolean): Graphics => {
  const graphics = new Graphics();

  for (let band = 0; band < 16; band++) {
    const t = band / 15;
    graphics.fillColor = night
      ? new Color(40 + 60 * t, 70 + 40 * (1 - t), 150 + 90 * t)
      : new Color(230 - 70 * t, 150 + 80 * t, 60 + 40 * (1 - t));
    graphics.drawRectangle(band * 20, 0, 20, height);
  }

  for (let index = 0; index < 40; index++) {
    graphics.fillColor = night ? new Color(240, 240, 120) : new Color(30, 80, 120);
    graphics.drawCircle((index * 53) % width, (index * 37) % height, 3 + (index % 5));
  }

  graphics.fillColor = night ? new Color(20, 40, 90) : new Color(150, 60, 40);
  graphics.drawPolygon([0, 150, 70, 90, 140, 140, 220, 70, 320, 150, 320, 180, 0, 180]);

  return graphics;
};

class SceneA extends Scene {
  public override init(): void {
    this.root.addChild(this.track(pattern(false)));
  }
}

class SceneB extends Scene {
  public override init(): void {
    this.root.addChild(this.track(pattern(true)));
  }
}

interface Effect {
  frameCount: number;
  columns: number;
  coverEnd: number;
}

class AtlasSession implements SceneTransitionSession {
  public readonly placement = 'screen';
  private readonly sprite: Sprite;
  private readonly frame = new Rectangle();
  private phase: 'closing' | 'covering' | 'holding' | 'opening' | 'done' = 'closing';
  private elapsed = 0;
  private index = 0;

  public constructor(
    private readonly effect: Effect,
    texture: Texture,
    private readonly environment: SceneTransitionEnvironment,
  ) {
    this.sprite = new Sprite(texture);
  }

  public get done(): boolean {
    return this.phase === 'done';
  }

  public update(delta: Seconds): void {
    if (this.phase === 'done') {
      return;
    }

    if (this.phase === 'covering') {
      this.phase = 'holding';
      this.environment.commit();

      return;
    }

    if (this.phase === 'holding') {
      if (this.environment.committed) {
        this.phase = 'opening';
        this.index = this.effect.coverEnd;
        this.elapsed = 0;
      }

      return;
    }

    this.elapsed += Math.max(0, delta);

    if (this.phase === 'closing') {
      this.index = Math.min(this.effect.coverEnd, Math.floor(this.elapsed * fps));
      this.phase = this.index === this.effect.coverEnd ? 'covering' : 'closing';
    } else {
      this.index = Math.min(this.effect.frameCount - 1, this.effect.coverEnd + Math.floor(this.elapsed * fps));
      this.phase = this.index === this.effect.frameCount - 1 ? 'done' : 'opening';
    }
  }

  public render(context: RenderingContext): void {
    this.frame.set((this.index % this.effect.columns) * width, Math.floor(this.index / this.effect.columns) * height, width, height);
    this.sprite.setTextureFrame(this.frame);
    context.render(this.sprite, { view: context.screenView });
  }

  public destroy(): void {
    this.sprite.destroy();
    this.frame.destroy();
  }
}

class AtlasTransition extends SceneTransition {
  public constructor(
    private readonly effect: Effect,
    private readonly texture: Texture,
  ) {
    super();
  }

  public override getRequirements(): SceneTransitionRequirements {
    return { outgoingFrame: 'none', currentFrame: 'direct' };
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    return new AtlasSession(this.effect, this.texture, environment);
  }
}

const nativeTransition = (id: string, total: number): SceneTransitionSelection => {
  const phase = Time.seconds(total / 2);
  const options = { duration: phase, seed: 42 };
  const particles = { duration: phase, seed: 42, particleCount: 32768, dispersion: 200 };

  switch (id) {
    case 'burn-away':
      return new BurnAwaySceneTransition(options);
    case 'pixel-dissolve':
      return new PixelDissolveSceneTransition(options);
    case 'star-iris':
      return new StarIrisSceneTransition(options);
    case 'particle-dissolve-reconstruct':
      return { exit: new ParticleDissolveSceneTransition(particles), enter: new ParticleReconstructSceneTransition(particles) };
    case 'particle-morph':
      return new ParticleMorphSceneTransition({ duration: Time.seconds(total), seed: 42, particleCount: 32768, arc: 120 });
    default:
      throw new Error(`Unknown native transition ${id}`);
  }
};

const maxDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray, offset: number): number => {
  const d0 = Math.abs(a[offset]! - b[offset]!);
  const d1 = Math.abs(a[offset + 1]! - b[offset + 1]!);
  const d2 = Math.abs(a[offset + 2]! - b[offset + 2]!);

  return Math.max(d0, d1, d2);
};

const digest = async (data: Uint8ClampedArray): Promise<string> => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data as unknown as BufferSource));

  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
};

export const runCase = async (spec: CaseSpec) => {
  // Frames advance only through app.update(timestamp).
  (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
  const app = new Application({
    scenes: { SceneA, SceneB },
    canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    clearColor: Color.black,
    backend: { type: spec.backend },
  });
  // The frame is drawn into frameTexture, which a readback needs, only while a frame pass exists.
  app.framePasses.addPass(new FilterPass(app.frameTexture, [new ColorMatrixFilter()]));
  await app.start(SceneA);
  const backend = app.backend as unknown as {
    backendType: string;
    stats: Record<string, number | null>;
    setGpuTimingEnabled(enabled: boolean): boolean;
  };
  const gpuTiming = backend.setGpuTimingEnabled(true);
  let timestamp = 1000;

  const read = async (): Promise<Uint8ClampedArray> => {
    const frame = await app.rendering.readImageData(app.frameTexture);

    return new Uint8ClampedArray(frame.data);
  };

  const yieldTask = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

  const step = async (): Promise<number> => {
    const start = performance.now();
    app.update(timestamp);
    const cpu = performance.now() - start;
    timestamp += 1000 / fps;
    await yieldTask();

    return cpu;
  };

  for (let index = 0; index < 4; index++) {
    await step();
  }

  const baselineMemory = backend.stats['gpuMemoryBytes'] as number;
  const sceneA = await read();
  let transition: SceneTransitionSelection;

  if (spec.kind === 'native') {
    transition = nativeTransition(spec.id, spec.totalSeconds);
  } else {
    const image = new Image();
    image.src = spec.atlasUrl!;
    await image.decode();
    transition = new AtlasTransition(spec.effect!, new Texture(image));
  }

  let finished = false;
  void app.scenes.change(SceneB, { transition }).then(() => {
    finished = true;
  });

  const frames: Uint8ClampedArray[] = [];
  const cpu: number[] = [];
  const gpu: Array<number | null> = [];
  const drawCalls: number[] = [];
  const passes: number[] = [];
  const memory: number[] = [];
  const uploads: number[] = [];

  for (let index = 0; index < 600 && !(finished && index > 2); index++) {
    cpu.push(await step());
    frames.push(await read());
    const stats = backend.stats;
    gpu.push((stats['gpuFrameTimeMs'] as number | null) ?? null);
    drawCalls.push(stats['drawCalls'] as number);
    passes.push(stats['renderPasses'] as number);
    memory.push(stats['gpuMemoryBytes'] as number);
    uploads.push(stats['textureUploadBytes'] as number);
  }

  for (let index = 0; index < 4; index++) {
    await step();
  }

  const sceneB = await read();
  const pixels = width * height;
  const neither: number[] = [];
  const luma: number[] = [];
  const delta: number[] = [];

  for (const [index, frame] of frames.entries()) {
    let changed = 0;
    let sum = 0;

    for (let p = 0; p < pixels; p++) {
      const offset = p * 4;

      if (maxDiff(frame, sceneA, offset) > 8 && maxDiff(frame, sceneB, offset) > 8) {
        changed++;
      }

      sum += 0.2126 * frame[offset]! + 0.7152 * frame[offset + 1]! + 0.0722 * frame[offset + 2]!;
    }

    neither.push(changed / pixels);
    luma.push(sum / pixels);

    if (index > 0) {
      const previous = frames[index - 1]!;
      let total = 0;

      for (let p = 0; p < pixels; p++) {
        const offset = p * 4;
        total +=
          Math.abs(frame[offset]! - previous[offset]!) +
          Math.abs(frame[offset + 1]! - previous[offset + 1]!) +
          Math.abs(frame[offset + 2]! - previous[offset + 2]!);
      }

      delta.push(total / (pixels * 3));
    }
  }

  const meanAbs = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
    let total = 0;

    for (let p = 0; p < pixels; p++) {
      const offset = p * 4;
      total += Math.abs(a[offset]! - b[offset]!) + Math.abs(a[offset + 1]! - b[offset + 1]!) + Math.abs(a[offset + 2]! - b[offset + 2]!);
    }

    return total / (pixels * 3);
  };

  const hashes = await Promise.all(frames.map(digest));
  const sheet = document.createElement('canvas');
  const columns = 4;
  const picks = Array.from({ length: 12 }, (_, i) => Math.round((i * (frames.length - 1)) / 11));
  sheet.width = columns * width;
  sheet.height = 3 * height;
  const sheetContext = sheet.getContext('2d')!;

  for (const [slot, frameIndex] of picks.entries()) {
    sheetContext.putImageData(
      new ImageData(new Uint8ClampedArray(frames[frameIndex]!), width, height),
      (slot % columns) * width,
      Math.floor(slot / columns) * height,
    );
  }

  const dumpSheet = document.createElement('canvas');
  const dump = spec.dump ?? [];
  dumpSheet.width = Math.max(1, dump.length) * width;
  dumpSheet.height = height;
  const dumpContext = dumpSheet.getContext('2d')!;

  for (const [slot, frameIndex] of dump.entries()) {
    dumpContext.putImageData(new ImageData(new Uint8ClampedArray(frames[frameIndex]!), width, height), slot * width, 0);
  }

  const info = (app.backend as unknown as { device?: { adapterInfo?: { description?: string; vendor?: string } } }).device?.adapterInfo;
  const result = {
    backend: backend.backendType,
    adapter: info === undefined ? null : [info.vendor, info.description].join(' '),
    gpuTiming,
    baselineMemory,
    frameCount: frames.length,
    neither,
    luma,
    delta,
    cpu,
    gpu,
    drawCalls,
    passes,
    memory,
    uploads,
    firstFrameVersusA: meanAbs(frames[0]!, sceneA),
    lastFrameVersusB: meanAbs(frames[frames.length - 1]!, sceneB),
    sceneAVersusB: meanAbs(sceneA, sceneB),
    hashes,
    sheet: sheet.toDataURL('image/png'),
    dump: dump.length === 0 ? null : dumpSheet.toDataURL('image/png'),
  };

  app.destroy();

  return result;
};

(window as unknown as { runCase: typeof runCase }).runCase = runCase;
