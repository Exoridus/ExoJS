import { Application, Color, ResponsiveCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import {
  Container,
  Graphics,
  GraphicsPath,
  Mesh,
  type RenderingContext,
  RenderTexture,
  Sprite,
  Text,
  TextureFormat,
} from '@codexo/exojs/rendering';
import { choice, demoPanel, slider, startExample, toggle } from '@examples/runtime';

/** Shared presentation and measurement plumbing; every mark is drawn by ExoJS. */
export interface GraphicsLabOptions {
  kind: 'quality' | 'curves' | 'zoom' | 'static' | 'dynamic' | 'reuse' | 'antialiasing';
  title: string;
  description: string;
  hint: string;
  count: number;
  maxCount: number;
  complexity: number;
  motion: boolean;
  zoom?: number;
  maxZoom?: number;
  experimentLabel: string;
  experiments: readonly string[];
}

const ground = new Color(239, 242, 235);
const ink = new Color(31, 57, 48);
const muted = new Color(92, 111, 101);
const paper = new Color(250, 251, 247);
const palette = [new Color(43, 120, 94), new Color(215, 120, 58), new Color(80, 113, 143)];
const techniques = ['Automatic', 'Legacy arrays', 'Texture cache'] as const;

const bytes = (value: number): string =>
  value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(1)} MB` : `${(value / 1024).toFixed(1)} KB`;

/** Use the largest square cells; equal sizes favor a more complete final row. */
const gridColumns = (count: number, width: number, height: number): number => {
  let columns = 1;
  let bestSize = 0;

  for (let candidate = 1; candidate <= count; candidate++) {
    const cellWidth = width / candidate;

    if (cellWidth < bestSize) {
      break;
    }

    const size = Math.min(cellWidth, height / Math.ceil(count / candidate));

    if (size > bestSize) {
      columns = candidate;
      bestSize = size;
    }
  }

  return columns;
};

/** A closed, curved source that can be borrowed by many Graphics instances. */
const writeRosette = (path: GraphicsPath, complexity: number): void => {
  path.clear();
  const lobes = complexity + 3;
  const step = (Math.PI * 2) / lobes;

  path.moveTo(20, 0);

  for (let index = 0; index < lobes; index++) {
    const angle = index * step;
    const end = angle + step;

    path.bezierCurveTo(
      Math.cos(angle + step * 0.25) * 34,
      Math.sin(angle + step * 0.25) * 34,
      Math.cos(angle + step * 0.75) * 10,
      Math.sin(angle + step * 0.75) * 10,
      Math.cos(end) * 20,
      Math.sin(end) * 20,
    );
  }

  path.closePath();
};

const paintDrawing = (
  graphics: Graphics,
  index: number,
  complexity: number,
  phase: number,
  options: GraphicsLabOptions,
  variant: string,
): void => {
  graphics.clear();
  graphics.lineWidth = 0;
  graphics.fillColor = palette[index % palette.length]!;
  graphics.lineColor = ink;
  const radius = 18 + Math.sin(phase + index * 0.7) * 3;

  if (options.kind === 'curves' || variant === 'Curves' || variant === 'Contours') {
    graphics.fillColor = Color.transparentBlack;
    graphics.lineWidth = variant === 'Thin' ? 0.7 : variant === 'Heavy' ? 4 : 1.8;
    graphics.lineColor = palette[index % palette.length]!;

    for (let line = 0; line < complexity; line++) {
      const offset = (line - (complexity - 1) / 2) * 5;

      if (index % 3 === 0) {
        graphics.drawArc(0, 0, Math.max(4, radius + offset), -Math.PI * 0.8, Math.PI * 0.85);
      } else {
        const path = new GraphicsPath().moveTo(-24, offset);

        if (index % 3 === 1) {
          path.bezierCurveTo(-12, -32 + offset, 12, 32 + offset, 24, offset);
        } else {
          path.quadraticCurveTo(0, -30 + offset, 24, offset).quadraticCurveTo(0, 28 + offset, -24, offset);
        }

        graphics.drawShape(path);
      }
    }

    return;
  }

  const shape = options.kind === 'zoom' ? index % 4 : variant === 'Fills' ? index % 3 : index % 6;

  if (shape === 0) {
    graphics.drawCircle(0, 0, radius);
  }

  if (shape === 1) {
    graphics.drawEllipse(0, 0, radius * 1.3, radius * 0.7);
  }

  if (shape === 2) {
    graphics.drawRoundedRectangle(-24, -16, 48, 32, 4 + complexity * 1.3);
  }

  if (shape === 3) {
    graphics.drawStar(0, 0, complexity + 3, 25, 12);
  }

  if (shape === 4) {
    const path = new GraphicsPath().moveTo(-24, 16).bezierCurveTo(-28, -24, 28, -24, 24, 16).quadraticCurveTo(0, 4, -24, 16).closePath();
    graphics.drawShape(path);
  }

  if (shape === 5) {
    graphics.drawPolygon([-23, 18, -8, -23, 25, 10, 5, 23]);
  }

  // Fine geometry remains visible beside the large filled silhouettes.
  graphics.fillColor = Color.transparentBlack;
  graphics.lineColor = paper;
  graphics.lineWidth = 0.8;

  for (let line = 0; line < complexity - 1; line++) {
    const y = (line - (complexity - 2) / 2) * 3.2;
    graphics.drawLine(-12, y - 2, 12, y + 2);
  }

  if (variant === 'Rings') {
    graphics.lineColor = ink;
    graphics.lineWidth = 1;
    graphics.drawCircle(0, 0, 28);
  }

  if (options.kind === 'antialiasing') {
    // A polygon triangle has geometric edge coverage only: it makes native MSAA
    // observable even when automatic analytic fills already smooth a circle.
    graphics.fillColor = ink;
    graphics.lineWidth = 0;
    graphics.drawPolygon([-26, 29, 27, 21, 22, 30]);
  }
};

/**
 * Deliberately opt into the mutable-array compatibility path. This is a
 * diagnostic with a cost, not a way to count automatic renderer geometry.
 */
const exposeLegacyArrays = (graphics: Graphics): number => {
  let total = 0;

  for (const child of graphics.children) {
    if (child instanceof Mesh) {
      total +=
        child.vertices.byteLength + (child.indices?.byteLength ?? 0) + (child.uvs?.byteLength ?? 0) + (child.colors?.byteLength ?? 0);
    }
  }

  return total;
};

/** Launch one application, replacing it only after the previous instance is destroyed. */
export const startGraphicsLab = async (options: GraphicsLabOptions): Promise<void> => {
  const supportsCacheComparison = options.kind === 'static' || options.kind === 'dynamic' || options.kind === 'quality';
  const settings = {
    backend: 'Auto' as 'Auto' | 'WebGL2' | 'WebGPU',
    technique: 'Automatic' as (typeof techniques)[number],
    zoom: options.zoom ?? 1,
    count: options.count,
    complexity: options.complexity,
    motion: options.motion,
    experiment: options.experiments[0]!,
  };
  const backendChoice = choice('Backend', ['Auto', 'WebGL2', 'WebGPU']);
  const techniqueChoice = choice('Path', supportsCacheComparison ? techniques : techniques.slice(0, 2));
  const experimentChoice = choice(options.experimentLabel, options.experiments);
  const makeControls = () => ({
    zoom: slider('Zoom', {
      min: 0.25,
      max: options.maxZoom ?? 4,
      step: 0.05,
      value: settings.zoom,
      format: value => `${value.toFixed(2)}×`,
    }),
    count: slider('Drawings', {
      min: 1,
      max: options.maxCount,
      step: 1,
      value: settings.count,
      format: value => String(Math.round(value)),
    }),
    complexity: slider('Complexity', { min: 1, max: 8, step: 1, value: settings.complexity, format: value => String(Math.round(value)) }),
    motion: toggle('Motion', settings.motion),
  });
  let application: Application | null = null;
  let restarting = false;
  let restartPending = false;
  let failurePanel: HTMLElement | null = null;

  class GraphicsLabScene extends Scene {
    private readonly frame = this.track(new Graphics());
    private readonly clipped = this.track(new Container());
    private readonly content = new Container();
    private readonly clipBounds = this.track(new Rectangle());
    private readonly heading = this.track(new Text(options.title, { fillColor: ink, fontWeight: '600', fontFamily: 'system-ui' }));
    private readonly caption = this.track(new Text(options.description, { fillColor: muted, fontFamily: 'system-ui' }));
    private readonly metrics = this.track(new Text('Measuring rendered frames…', { fillColor: ink, fontFamily: 'system-ui' }));
    private readonly paneLabels = [
      this.track(new Text('', { fillColor: ink, fontFamily: 'system-ui' })),
      this.track(new Text('', { fillColor: ink, fontFamily: 'system-ui' })),
    ];
    private readonly targets = [
      this.track(new RenderTexture(1, 1, { format: TextureFormat.Rgba8Srgb })),
      this.track(new RenderTexture(1, 1, { format: TextureFormat.Rgba8Srgb })),
    ];
    private readonly previews = this.targets.map(target => this.track(new Sprite(target)));
    private readonly sharedPath = new GraphicsPath();
    private drawings: Graphics[] = [];
    private panel!: ReturnType<typeof demoPanel<ReturnType<typeof makeControls>>>;
    private dirty = true;
    private elapsed = 0;
    private metricElapsed = 0;
    private cpuTotal = 0;
    private cpuFrames = 0;
    private lastBuildMs = 0;
    private exposedBytes = 0;
    private area = { x: 0, y: 0, width: 1, height: 1, scale: 1 };
    private layoutKey = '';
    private paired = options.kind === 'antialiasing';
    private offscreen = this.paired || options.kind === 'zoom';
    private rightSamples = 1;

    override init(): void {
      this.clipped.addChild(this.content);
      this.clipped.clip = true;
      this.clipped.clipShape = this.clipBounds;
      this.panel = demoPanel({
        scene: this,
        layout: 'bar',
        hint: options.hint,
        controls: makeControls(),
        actions: {
          Backend: () => {
            settings.backend = backendChoice.options[(backendChoice.options.indexOf(settings.backend) + 1) % backendChoice.options.length]!;
            requestRestart();
          },
          Path: () => {
            settings.technique =
              techniqueChoice.options[(techniqueChoice.options.indexOf(settings.technique) + 1) % techniqueChoice.options.length]!;
            this.dirty = true;
            this.refreshActionLabels();
          },
          Experiment: () => {
            settings.experiment =
              experimentChoice.options[(experimentChoice.options.indexOf(settings.experiment) + 1) % experimentChoice.options.length]!;
            this.dirty = true;
            this.refreshActionLabels();
          },
        },
        onChange: (key, _value, values) => {
          Object.assign(settings, values);

          if (key === 'count') {
            this.dirty = true;
          }

          if (key === 'complexity') {
            // Borrowers see the same source revision without re-adding shapes.
            if (options.kind === 'reuse' && settings.experiment === 'Shared source' && !this.dirty) {
              const start = performance.now();
              writeRosette(this.sharedPath, values.complexity);
              this.lastBuildMs = performance.now() - start;
            } else {
              this.dirty = true;
            }
          }

          this.layoutKey = '';
        },
      });
      this.refreshActionLabels();
      this.app.backend.setGpuTimingEnabled(true);
      this.systems.add({ postFrame: (delta: Seconds) => this.measure(delta) });
    }

    private refreshActionLabels(): void {
      this.panel.actions.Backend!.label = `Backend: ${settings.backend}`;
      this.panel.actions.Path!.label = `Path: ${settings.technique}`;
      this.panel.actions.Experiment!.label = `${options.experimentLabel}: ${settings.experiment}`;
      // Refit action widths after their native Button labels change.
      this.panel.set('motion', settings.motion);
    }

    private build(): void {
      const start = performance.now();
      this.content.cacheAsTexture = false;

      for (const drawing of this.drawings) {
        drawing.destroy();
      }

      this.drawings = [];
      this.exposedBytes = 0;
      writeRosette(this.sharedPath, this.panel.values.complexity);

      for (let index = 0; index < this.panel.values.count; index++) {
        const drawing = new Graphics();

        if (options.kind === 'reuse') {
          if (settings.experiment === 'Shared source') {
            drawing.addShape(this.sharedPath, { fill: palette[index % palette.length]! });
          } else {
            drawing.fillColor = palette[index % palette.length]!;
            drawing.drawShape(this.sharedPath);
          }
        } else {
          paintDrawing(drawing, index, this.panel.values.complexity, this.elapsed, options, settings.experiment);
        }

        if (settings.technique === 'Legacy arrays') {
          this.exposedBytes += exposeLegacyArrays(drawing);
        }

        this.content.addChild(drawing);
        this.drawings.push(drawing);
      }

      this.content.cacheAsTexture = settings.technique === 'Texture cache';
      this.lastBuildMs = performance.now() - start;
      this.dirty = false;
      this.layoutKey = '';
    }

    override update(delta: Seconds): void {
      const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
      const k = viewport.scale;
      const headingHeight = viewport.compact ? 24 : 34;
      const headerHeight = viewport.compact ? 38 : 104;
      const area = {
        x: 16 * k,
        y: headerHeight * k,
        width: Math.max(1, (viewport.width - 32) * k),
        height: Math.max(24, viewport.contentHeight - headerHeight - 10) * k,
        scale: k,
      };
      this.area = area;

      if (this.panel.values.motion) {
        this.elapsed += delta;
      }

      if (this.dirty) {
        this.build();
      }

      if (options.kind === 'dynamic' && this.panel.values.motion && settings.experiment === 'Rebuild drawing') {
        const start = performance.now();
        this.exposedBytes = 0;
        this.drawings.forEach((drawing, index) => {
          paintDrawing(drawing, index, this.panel.values.complexity, this.elapsed * 2, options, settings.experiment);

          if (settings.technique === 'Legacy arrays') {
            this.exposedBytes += exposeLegacyArrays(drawing);
          }
        });
        this.lastBuildMs = performance.now() - start;
      }

      const paneWidth = this.paired ? (area.width - 12 * k) / 2 : area.width;
      const paneHeight = area.height - (this.offscreen ? 24 * k : 0);
      const columns = gridColumns(this.drawings.length, paneWidth, Math.max(1, paneHeight));
      const rows = Math.ceil(this.drawings.length / columns);
      const cellWidth = paneWidth / columns;
      const cellHeight = Math.max(1, paneHeight) / rows;
      const scale = (Math.min(cellWidth, cellHeight) / 62) * this.panel.values.zoom;
      const key = `${area.width}/${area.height}/${k}/${this.panel.values.zoom}/${settings.experiment}`;

      if (key !== this.layoutKey) {
        this.layoutKey = key;
        this.caption.visible = this.metrics.visible = !viewport.compact;
        this.heading.setPosition(16 * k, 10 * k);
        this.heading.style.fontSize = (viewport.compact ? 20 : 26) * k;
        this.caption.setPosition(16 * k, (10 + headingHeight) * k);
        this.caption.style.fontSize = 13 * k;
        this.caption.layout = { maxWidth: area.width, maxHeight: 18 * k, overflow: 'ellipsis' };
        this.metrics.setPosition(16 * k, (31 + headingHeight) * k);
        this.metrics.style.fontSize = 12 * k;
        this.metrics.layout = { maxWidth: area.width, maxHeight: 36 * k, overflow: 'ellipsis' };
        this.frame.clear();
        this.frame.fillColor = paper;
        this.frame.drawRectangle(area.x, area.y, area.width, area.height);
        // Rectangle clips use world coordinates; the content container is offset below the header.
        this.clipBounds.set(area.x, area.y, area.width, area.height);
        this.clipped.setPosition(this.offscreen ? 0 : area.x, this.offscreen ? 0 : area.y);
        this.content.setPosition(this.offscreen ? 0 : area.width / 2, this.offscreen ? 0 : area.height / 2);
        this.configureTargets(paneWidth, Math.max(1, paneHeight));
      }

      this.drawings.forEach((drawing, index) => {
        const x = ((index % columns) + 0.5) * cellWidth - paneWidth / 2;
        const y = (Math.floor(index / columns) + 0.5) * cellHeight - paneHeight / 2;
        const drift = this.panel.values.motion ? Math.sin(this.elapsed * 0.7 + index * 0.4) * Math.min(cellWidth, cellHeight) * 0.06 : 0;
        drawing.setPosition(x * this.panel.values.zoom + drift, y * this.panel.values.zoom).setScale(scale);
        drawing.rotation = this.panel.values.motion ? Math.sin(this.elapsed * 0.5 + index) * 0.12 : 0;
      });
    }

    private configureTargets(width: number, height: number): void {
      if (!this.offscreen) {
        return;
      }

      const { x, y, scale: k } = this.area;
      const displayDensity = this.app.backend.rootResolution;
      const requestedDensity = settings.experiment;
      const density =
        options.kind === 'zoom' && requestedDensity !== 'Match display' ? Number.parseInt(requestedDensity, 10) / k : displayDensity;
      const supported = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba8Srgb).sampleCounts;
      this.rightSamples = settings.experiment === '1x' || !supported.includes(4) ? 1 : 4;

      for (let index = 0; index < (this.paired ? 2 : 1); index++) {
        const target = this.targets[index]!;
        target.setSize(Math.max(1, Math.round(width * density)), Math.max(1, Math.round(height * density)));
        target.view.resize(width, height).setCenter(0, 0);
        target.sampleCount = index === 1 ? this.rightSamples : 1;
        const preview = this.previews[index]!;
        preview.resetTextureFrame();
        preview.width = width;
        preview.height = height;
        preview.setPosition(x + index * (width + 12 * k), y + 24 * k);
        this.paneLabels[index]!.setPosition(x + 8 * k + index * (width + 12 * k), y + 4 * k);
        this.paneLabels[index]!.style.fontSize = 12 * k;
        this.paneLabels[index]!.text = this.paired
          ? index === 0
            ? '1x · same geometry'
            : `${this.rightSamples}x · ${supported.includes(4) ? 'native samples' : '4x unavailable'}`
          : `${(density * k).toFixed(2)} target pixels / CSS px · ${target.width} × ${target.height} target`;
      }
    }

    private measure(delta: Seconds): void {
      const stats = this.app.backend.stats;
      this.metricElapsed += delta;
      this.cpuTotal += stats.frameTimeMs;
      this.cpuFrames++;

      if (this.metricElapsed < 0.35) {
        return;
      }

      const cpu = this.cpuTotal / this.cpuFrames;
      const gpu = stats.gpuFrameTimeMs === null ? 'unavailable' : `${stats.gpuFrameTimeMs.toFixed(2)} ms`;
      this.metrics.text = `CPU frame ${cpu.toFixed(2)} ms avg · GPU ${gpu}\nDraws ${stats.drawCalls} · Native upload ${bytes(stats.bufferUploadBytes + stats.textureUploadBytes)} · Est. GPU memory ${bytes(stats.gpuMemoryBytes)}`;
      const method =
        settings.technique === 'Legacy arrays'
          ? `Legacy array access: observable fallback; ${bytes(this.exposedBytes)} exposed, inspection included in build cost.`
          : settings.technique === 'Texture cache'
            ? `cacheAsTexture: ${this.panel.values.motion ? 'motion invalidates and rebakes' : 'stable drawings reuse their raster cache'}.`
            : 'Automatic: public Mesh arrays remain untouched.';
      this.panel.status(
        `${this.app.backend.backendType === 'webgpu' ? 'Partial upload metrics. ' : ''}${method}\nLast example edit ${this.lastBuildMs.toFixed(2)} ms · ${this.app.backend.backendType} · display DPR ${this.app.pixelRatio.toFixed(2)}`,
      );
      this.cpuTotal = 0;
      this.cpuFrames = 0;
      this.metricElapsed = 0;
    }

    override draw(context: RenderingContext): void {
      // These labs lay out in screen coordinates, including when a responsive
      // canvas opens more vertical world around the default camera center.
      const screen = { view: context.screenView };
      context.render(this.frame, screen);

      if (this.offscreen) {
        for (let index = 0; index < (this.paired ? 2 : 1); index++) {
          const target = this.targets[index]!;
          context.renderTo(this.content, { target, clear: paper });
          context.backend.resolveRenderTarget(target);
          context.render(this.previews[index]!, screen);
          context.render(this.paneLabels[index]!, screen);
        }
      } else {
        context.render(this.clipped, screen);
      }

      context.render(this.heading, screen);
      context.render(this.caption, screen);
      context.render(this.metrics, screen);
    }

    override destroy(): void {
      this.app.backend.setGpuTimingEnabled(false);
      this.panel?.dispose();
      this.clipped.destroy();
      super.destroy();
    }
  }

  const showFailure = (error: unknown): void => {
    failurePanel?.remove();
    const panel = document.createElement('section');
    panel.setAttribute('role', 'alert');
    Object.assign(panel.style, {
      position: 'fixed',
      inset: '0',
      padding: '24px',
      background: '#eff2eb',
      color: '#1f3930',
      font: '16px system-ui, sans-serif',
      overflow: 'auto',
    });
    const heading = document.createElement('h2');
    const activeBackend = application?.backend.backendType;
    const backendName =
      settings.backend === 'Auto' && activeBackend ? (activeBackend === 'webgpu' ? 'WebGPU' : 'WebGL2') : settings.backend;
    heading.textContent = `${backendName} rendering is unavailable`;
    const detail = document.createElement('p');
    detail.textContent = error instanceof Error ? error.message : String(error);
    const recovery = document.createElement('p');
    recovery.textContent = 'Your lab settings are preserved. Choose a backend to reopen the same lab.';
    panel.append(heading, detail, recovery);

    for (const backend of ['Auto', 'WebGL2', 'WebGPU'] as const) {
      const button = document.createElement('button');
      button.textContent = `Open with ${backend}`;
      Object.assign(button.style, { padding: '12px 16px', margin: '0 12px 12px 0', font: 'inherit', cursor: 'pointer' });
      button.addEventListener('click', () => {
        settings.backend = backend;
        requestRestart();
      });
      panel.append(button);
    }

    document.body.append(panel);
    failurePanel = panel;
  };

  const launch = async (): Promise<void> => {
    const previous = application;
    application = null;

    if (previous !== null) {
      previous.stop();
      await previous.destroy();
    }

    failurePanel?.remove();
    failurePanel = null;
    const type = settings.backend === 'WebGL2' ? 'webgl2' : settings.backend === 'WebGPU' ? 'webgpu' : 'auto';

    try {
      const app = new Application({
        scenes: { GraphicsLabScene },
        backend: { type },
        canvas: { width: 1280, height: 800, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
        clearColor: ground,
      });
      application = app;
      app.onBackendLost.add(() => {
        if (application === app) {
          showFailure(new Error('The renderer device or context was lost. Choose another backend below, or retry after it recovers.'));
        }
      });
      app.onBackendRestored.add(() => {
        if (application === app) {
          failurePanel?.remove();
          failurePanel = null;
        }
      });
      await startExample(app, () => app.start(GraphicsLabScene));
    } catch (error) {
      showFailure(error);
    }
  };

  const requestRestart = (): void => {
    restartPending = true;

    if (restarting) {
      return;
    }

    restarting = true;
    // Let the native control's current input dispatch finish before teardown.
    queueMicrotask(() => {
      void (async () => {
        try {
          while (restartPending) {
            restartPending = false;
            await launch();
          }
        } catch (error) {
          showFailure(error);
        } finally {
          restarting = false;
        }
      })();
    });
  };

  await launch();
};
