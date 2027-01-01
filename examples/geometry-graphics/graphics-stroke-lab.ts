import { Application, Color, ResponsiveCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import {
  Container,
  Graphics,
  GraphicsPath,
  LinearGradient,
  type RenderingContext,
  RenderTexture,
  Sprite,
  Text,
  TextureFormat,
} from '@codexo/exojs/rendering';
import { choice, demoPanel, slider, startExample } from '@examples/runtime';

const width = 1080;
const height = 540;
const paper = new Color(250, 251, 247);
const ground = new Color(239, 242, 235);
const ink = new Color(31, 57, 48);
const muted = new Color(92, 111, 101);
const palette = [new Color(43, 120, 94), new Color(215, 120, 58), new Color(80, 113, 143)];
const experiments = ['Styles', 'Dash continuity', 'Width & zoom', 'Contours', 'Transparency', 'Adaptive grid'] as const;
const policies = ['Local', 'Screen', 'Local + minimum'] as const;
const backends = ['Auto', 'WebGL2', 'WebGPU'] as const;
const targets = [
  { density: 1, samples: 1 },
  { density: 2, samples: 1 },
  { density: 1, samples: 4 },
  { density: 2, samples: 4 },
] as const;
const settings = { experiment: experiments[0], policy: policies[0], zoom: 0, frame: 0 } as {
  experiment: (typeof experiments)[number];
  policy: (typeof policies)[number];
  zoom: number;
  frame: number;
};
let backendIndex = 0;
let targetIndex = 0;
let playing = false;
let application: Application | null = null;
let restarting = false;
let failurePanel: HTMLElement | null = null;

const controls = () => ({
  experiment: choice('Experiment', experiments, settings.experiment),
  policy: choice('Width policy', policies, settings.policy),
  zoom: slider('World zoom', { min: -4, max: 4, step: 0.05, value: settings.zoom, format: value => `${(10 ** value).toPrecision(3)}x` }),
  frame: slider('Frame / 360', { min: 0, max: 360, step: 1, value: settings.frame, format: value => String(Math.round(value)) }),
});

class StrokeLab extends Scene {
  private readonly content = this.track(new Container());
  private readonly drawings = Array.from({ length: 12 }, () => new Graphics());
  private readonly widthClips = Array.from({ length: 9 }, () => this.track(new Rectangle()));
  private readonly contourGradient = this.track(
    new LinearGradient([
      { offset: 0, color: palette[0]! },
      { offset: 0.5, color: palette[1]! },
      { offset: 1, color: palette[2]! },
    ]),
  );
  private readonly labels = Array.from({ length: 12 }, () => new Text('', { fillColor: ink, fontFamily: 'system-ui', fontSize: 17 }));
  private readonly target = this.track(new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb }));
  private readonly preview = this.track(new Sprite(this.target));
  private readonly heading = this.track(new Text('Graphics Stroke Lab', { fillColor: ink, fontFamily: 'system-ui', fontWeight: '600' }));
  private readonly caption = this.track(new Text('', { fillColor: muted, fontFamily: 'system-ui' }));
  private panel!: ReturnType<typeof demoPanel<ReturnType<typeof controls>>>;
  private dirty = true;
  private elapsedFrames = 0;
  private advancing = false;
  private targetKey = '';
  private actionKey = '';
  private effectiveSamples = 1;
  private compact = false;
  private boardHeight = height;
  private detail = '';
  private readonly gridMinorColor = new Color(43, 120, 94);
  private gridWindow: { key: string; left: number; right: number; top: number; bottom: number } | null = null;

  override init(): void {
    this.content.preserveDrawOrder = true;

    for (const drawing of this.drawings) {
      this.content.addChild(drawing);
    }

    for (const label of this.labels) {
      this.content.addChild(label);
    }

    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      hint: 'Seek a frame to pause. Straight lines use analytic coverage; general contours use adaptive geometry and native MSAA.',
      controls: controls(),
      actions: {
        Run: () => {
          playing = !playing;
          this.refreshActions();
        },
        Backend: () => {
          backendIndex = (backendIndex + 1) % backends.length;
          void restart();
        },
        Target: () => {
          targetIndex = (targetIndex + 1) % targets.length;
          this.dirty = true;
          this.refreshActions();
        },
      },
      onChange: (key, _value, values) => {
        Object.assign(settings, values);

        if (key === 'frame' && !this.advancing) {
          playing = false;
          this.elapsedFrames = 0;
        }

        this.dirty = true;
      },
    });
    this.refreshActions();
  }

  private refreshActions(): void {
    const key = `${playing}/${backendIndex}/${targetIndex}`;

    if (this.actionKey === key) {
      return;
    }

    this.actionKey = key;
    this.panel.actions.Run!.label = playing ? 'Pause' : 'Play';
    this.panel.actions.Backend!.label = `Backend: ${backends[backendIndex]}`;
    const target = targets[targetIndex]!;
    this.panel.actions.Target!.label = `Target: ${target.density}x pixels / ${target.samples}x MSAA`;
    this.panel.set('policy', settings.policy);
  }

  private stroke(index: number, x: number, y: number, lineWidth: number, policy = settings.policy): Graphics {
    const drawing = this.drawings[index]!;
    drawing.lineColor = palette[index % palette.length]!;
    drawing.lineWidth = lineWidth;
    drawing.strokeOptions = {
      widthSpace: policy === 'Screen' ? 'screen' : 'local',
      minScreenWidth: policy === 'Local + minimum' ? 2 : 0,
      cap: 'butt',
      join: 'miter',
    };
    drawing.setPosition(x, y);

    return drawing;
  }

  private label(index: number, text: string, x: number, y: number): void {
    const label = this.labels[index]!;
    label.text = text;
    label.setPosition(x, y);
    label.visible = true;
  }

  private resetDrawings(): void {
    for (const drawing of this.drawings) {
      drawing.clear();
      drawing.mask = null;
      drawing.setPosition(0, 0).setScale(1).setRotation(0).setShear(0, 0);
    }

    for (const label of this.labels) {
      label.visible = false;
    }
  }

  private build(): void {
    const zoom = 10 ** settings.zoom;
    const phase = (settings.frame / 360) * Math.PI * 2;

    if (settings.experiment === 'Adaptive grid') {
      this.grid(zoom, phase);
      this.dirty = false;

      return;
    }

    this.gridWindow = null;
    this.resetDrawings();

    if (settings.experiment === 'Styles') {
      // The reference board stays legible; the width experiment below exposes the full zoom range.
      const scale = Math.max(0.5, Math.min(1.6, zoom));

      for (let index = 0; index < 3; index++) {
        const x = 180 + index * 360;
        const cap = (['butt', 'round', 'square'] as const)[index]!;
        const join = (['miter', 'round', 'bevel'] as const)[index]!;
        const alignment = (['inside', 'center', 'outside'] as const)[index]!;
        const line = this.stroke(index, x, 94, 20);
        line.strokeOptions = { ...line.strokeOptions, cap };
        line.setScale(scale).setRotation(Math.sin(phase) * 12);
        line.drawLine(-68, 0, 68, 0);
        this.label(index, `${cap} cap`, x - 65, 143);
        const corner = this.stroke(index + 3, x, 255, 18);
        corner.strokeOptions = { ...corner.strokeOptions, join, miterLimit: 4 };
        corner.setScale(scale);
        corner.drawShape(new GraphicsPath().moveTo(-64, 30).lineTo(0, -30).lineTo(64, 30));
        this.label(index + 3, `${join} join`, x - 65, 316);
        const outline = this.stroke(index + 6, x, 432, 12);
        outline.strokeOptions = { ...outline.strokeOptions, alignment, join: 'miter' };
        outline.setScale(scale);
        outline.drawRectangle(-70, -34, 140, 68);
        const guide = this.drawings[index + 9]!;
        guide.lineColor = new Color(92, 111, 101, 0.45);
        guide.lineWidth = 1;
        guide.strokeOptions = { widthSpace: 'screen', dash: [4, 4] };
        guide.setPosition(x, 432);
        guide.drawRectangle(-70 * scale, -34 * scale, 140 * scale, 68 * scale);
        this.label(index + 6, this.compact ? alignment : `${alignment} alignment`, x - 85, 493);
      }

      this.detail = `Reference board zoom ${scale.toFixed(2)}x (limited to 0.5-1.6x). Gray dashes mark the closed contour; alignment needs a simple contour with room for its offset.`;
    } else if (settings.experiment === 'Dash continuity') {
      const scale = Math.max(0.5, Math.min(2, zoom));
      const offset = settings.frame / 6;
      const paths = [
        new GraphicsPath().moveTo(-115, 55).lineTo(-115, -55).lineTo(115, -55).lineTo(115, 55),
        new GraphicsPath().moveTo(-115, 30).bezierCurveTo(-75, -105, 75, 105, 115, -30),
        new GraphicsPath().moveTo(-100, -55).lineTo(100, -55).lineTo(100, 55).lineTo(-100, 55).closePath(),
      ];

      for (let index = 0; index < 3; index++) {
        const x = 180 + index * 360;
        const drawing = this.stroke(index, x, 270, 7);
        drawing.strokeOptions = {
          ...drawing.strokeOptions,
          cap: index === 1 ? 'round' : 'butt',
          join: 'round',
          dash: index === 1 ? [22, 10, 4] : [22, 12],
          dashOffset: offset,
        };
        drawing.setScale(scale);
        drawing.drawShape(paths[index]!);
        this.label(index, ['One joined open path', 'Odd pattern: 22, 10, 4', 'Closed seam'][index]!, x - 130, 414);
      }

      this.label(3, `Dash offset ${offset.toFixed(2)} / native contour length`, 32, 35);
      this.detail = `Phase carries through every segment and the closed seam. Minimum width keeps local dash lengths. Reference zoom ${scale.toFixed(2)}x (limited to 0.5-2x).`;
    } else if (settings.experiment === 'Width & zoom') {
      const rowPolicies = ['Local', 'Screen', 'Local + minimum'] as const;
      const turn = Math.sin(phase) * 22;

      for (let row = 0; row < rowPolicies.length; row++) {
        const y = 110 + row * 150;
        this.label(row, `${rowPolicies[row]} / authored width 1.25`, 32, y - 54);

        for (let column = 0; column < 3; column++) {
          const index = row * 3 + column;
          const x = 250 + column * 300;
          const drawing = this.stroke(index, x, y, 1.25, rowPolicies[row]!);
          this.widthClips[index]!.set(x - 125, y - 45, 250, 90);
          drawing.mask = this.widthClips[index]!;
          const scaleX = column === 2 ? -zoom * 2 : zoom;
          const scaleY = column === 1 ? zoom * 0.25 : zoom;
          drawing.setScale(scaleX, scaleY).setRotation(turn);
          drawing.drawLine(-100 / Math.abs(scaleX), 0, 100 / Math.abs(scaleX), 0);
        }
      }

      this.label(9, this.compact ? 'Uniform' : 'Uniform scale', 185, 506);
      this.label(10, this.compact ? 'Y x 0.25' : 'Y scale x 0.25', 480, 506);
      this.label(11, this.compact ? 'X x -2' : 'Reflected X scale x 2', 760, 506);
      this.detail = `Full zoom ${zoom.toPrecision(4)}x; authored length changes to keep endpoints visible. Rows compare all three policies in independent clipped cells. Minimum = 2 target texels.`;
    } else if (settings.experiment === 'Contours') {
      this.contours(zoom);
    } else if (settings.experiment === 'Transparency') {
      this.transparency(zoom, phase);
    }

    if (this.compact) {
      const verticalSpacing = this.boardHeight / height;

      for (const drawing of this.drawings) {
        drawing.position.y *= verticalSpacing;
      }

      for (const label of this.labels) {
        label.position.y *= verticalSpacing;
      }

      if (settings.experiment === 'Width & zoom') {
        for (const clip of this.widthClips) {
          clip.y = (clip.y + 45) * verticalSpacing - 45;
        }
      }
    }

    this.dirty = false;
  }

  private contours(zoom: number): void {
    const scale = Math.max(0.35, Math.min(1.7, zoom));

    for (let index = 0; index < 3; index++) {
      const x = 180 + index * 360;
      const drawing = this.stroke(index, x, 145, 7);
      drawing.strokeStyle = this.contourGradient;
      drawing.setScale(scale);

      if (index === 0) {
        drawing.drawCircle(0, 0, 62);
      } else if (index === 1) {
        drawing.drawEllipse(0, 0, 94, 49);
      } else {
        drawing.drawRoundedRectangle(-94, -53, 188, 106, 20);
      }

      this.label(index, ['Circle', 'Ellipse', 'Rounded outline'][index]!, x - 100, 250);
    }

    const concave = this.stroke(3, 280, 400, 8);
    concave.strokeStyle = this.contourGradient;
    concave.strokeOptions = { ...concave.strokeOptions, join: 'round' };
    concave.setScale(scale);
    concave.drawShape(
      new GraphicsPath().moveTo(-78, -55).lineTo(78, -55).lineTo(78, -5).lineTo(5, -5).lineTo(5, 55).lineTo(-78, 55).closePath(),
    );
    this.label(3, this.compact ? 'Concave contour' : 'Simple concave / center alignment', 155, 504);

    const selected = this.stroke(4, 800, 400, 5);
    selected.strokeStyle = this.contourGradient;
    selected.fillColor = new Color(43, 120, 94, 0.06);
    selected.setScale(scale);
    selected.drawRoundedRectangle(-85, -45, 170, 90, 16);
    const selection = this.stroke(5, 800, 400, 1.5, 'Screen');
    selection.lineColor = palette[2]!;
    selection.strokeOptions = { widthSpace: 'screen', dash: [7, 4], cap: 'butt' };
    selection.setScale(scale);
    selection.drawRectangle(-110, -70, 220, 140);
    const handles = this.drawings[6]!;
    handles.fillColor = palette[2]!;
    handles.setPosition(800, 400).setScale(scale);
    const handle = 7 / (scale * targets[targetIndex]!.density);

    for (const x of [-110, 110]) {
      for (const y of [-70, 70]) {
        handles.drawRectangle(x - handle / 2, y - handle / 2, handle, handle);
      }
    }

    this.label(4, this.compact ? 'Selection overlay' : 'Native selection overlay', 680, 504);
    this.detail = `Gradient outlines retain their authored color mapping. Closed curves and a simple concave contour use native adaptive geometry; blue dashes and handles are a screen-space selection overlay. Reference zoom ${scale.toFixed(2)}x (0.35-1.7x).`;
  }

  private transparency(zoom: number, phase: number): void {
    const scale = Math.max(0.5, Math.min(1.5, zoom));
    const transparent = new Color(43, 120, 94, 0.45);
    const turn = Math.sin(phase) * 18;

    for (let index = 0; index < 6; index++) {
      const drawing = this.stroke(index, 180 + (index % 3) * 360, index < 3 ? 140 : 385, index === 5 ? 7 : 8);
      drawing.lineColor = transparent;
      drawing.setScale(scale).setRotation(turn);
    }

    const miter = this.drawings[0]!;
    miter.strokeOptions = { ...miter.strokeOptions, miterLimit: 4 };
    miter.drawShape(new GraphicsPath().moveTo(-85, 40).lineTo(0, -40).lineTo(85, 40));
    this.label(0, 'One path / miter joins', 55, 245);

    const bevel = this.drawings[1]!;
    bevel.strokeOptions = { ...bevel.strokeOptions, join: 'bevel' };
    bevel.setScale(scale, scale * 0.65);
    bevel.drawShape(new GraphicsPath().moveTo(-85, 40).lineTo(0, -40).lineTo(85, 40));
    this.label(1, 'One path / bevel + scale', 405, 245);

    const closed = this.drawings[2]!;
    closed.setScale(-scale, scale);
    closed.drawRectangle(-70, -45, 140, 90);
    this.label(2, 'Closed path / reflection', 770, 245);

    this.drawings[3]!.drawLine(-75, -45, 75, 45).drawLine(-75, 45, 75, -45);
    this.label(3, 'Two lines / overlap darkens', 40, 505);

    this.drawings[4]!.drawShape(new GraphicsPath().moveTo(-75, -45).lineTo(75, 45).lineTo(-75, 45).lineTo(75, -45));
    this.label(4, 'Self-crossing path', 455, 505);

    const short = this.drawings[5]!;
    short.strokeOptions = { ...short.strokeOptions, cap: 'round' };
    short.drawLine(-65, 0, -65, 0).drawLine(-10, 0, -9.8, 0).drawLine(45, 0, 60, 0);
    this.label(5, 'Dot / short round caps', 780, 505);
    this.detail = `Alpha 0.45. Top-row simple paths should have uniform interiors through their joins. Independent crossings darken; the self-crossing contour retains its existing compositing. Reference zoom ${scale.toFixed(2)}x (0.5-1.5x).`;
  }

  private grid(zoom: number, phase: number): void {
    // Choose a 1/2/5 world step near 80 displayed units, then fade the minor level.
    // This bounded recipe belongs to the example; Graphics remains a drawing API.
    const ideal = 80 / zoom;
    const decade = 10 ** Math.floor(Math.log10(ideal));
    const major = [1, 2, 5, 10].find(value => value * decade >= ideal)! * decade;
    const minor = major / 5;
    const centerX = (Math.sin(phase) * 30) / zoom;
    const centerY = (Math.cos(phase) * 20) / zoom;
    const left = centerX - width / (2 * zoom);
    const right = centerX + width / (2 * zoom);
    const top = centerY - this.boardHeight / (2 * zoom);
    const bottom = centerY + this.boardHeight / (2 * zoom);
    const firstX = Math.floor(left / minor);
    const lastX = Math.ceil(right / minor);
    const firstY = Math.floor(top / minor);
    const lastY = Math.ceil(bottom / minor);
    const key = `${major}/${settings.policy}/${this.boardHeight}`;
    const previous = this.gridWindow;
    const minorLines = this.drawings[0]!;
    const majorLines = this.drawings[1]!;
    const axes = this.drawings[2]!;
    const opacity = Math.min(0.24, Math.max(0, (minor * zoom - 8) / 80));

    if (
      previous === null ||
      previous.key !== key ||
      firstX < previous.left ||
      lastX > previous.right ||
      firstY < previous.top ||
      lastY > previous.bottom
    ) {
      this.resetDrawings();
      this.stroke(0, 0, 0, 0.5);
      this.stroke(1, 0, 0, 1);
      this.stroke(2, 0, 0, 2);
      this.gridMinorColor.a = opacity;
      minorLines.lineColor = this.gridMinorColor;
      majorLines.lineColor = new Color(43, 120, 94, 0.5);
      axes.lineColor = palette[1]!;
      // Retain a padded integer window, so ordinary pan changes only transforms.
      const window = { key, left: firstX - 4, right: lastX + 4, top: firstY - 4, bottom: lastY + 4 };
      this.gridWindow = window;

      for (let index = window.left; index <= window.right; index++) {
        const x = index * minor;
        (index % 5 === 0 ? majorLines : minorLines).drawLine(x, window.top * minor, x, window.bottom * minor);
      }

      for (let index = window.top; index <= window.bottom; index++) {
        const y = index * minor;
        (index % 5 === 0 ? majorLines : minorLines).drawLine(window.left * minor, y, window.right * minor, y);
      }

      axes.drawLine(window.left * minor, 0, window.right * minor, 0).drawLine(0, window.top * minor, 0, window.bottom * minor);
    } else if (this.gridMinorColor.a !== opacity) {
      this.gridMinorColor.a = opacity;

      for (let index = 0; index < minorLines.children.length; index++) {
        minorLines.getChildAt(index).setTint(this.gridMinorColor);
      }
    }

    for (const drawing of [minorLines, majorLines, axes]) {
      drawing.setPosition(width / 2 - centerX * zoom, this.boardHeight / 2 - centerY * zoom).setScale(zoom);
    }

    this.label(0, `Major step ${major.toPrecision(3)} world units / ${(major * zoom).toFixed(1)} displayed units`, 28, 24);
    this.label(1, `Minor step ${minor.toPrecision(3)} / ${settings.policy} width`, 28, 54);
    this.detail =
      'Adaptive 1/2/5 spacing bounds the visible line count through extreme zoom. Compare screen widths with local widths and a 2-texel minimum; orange lines are the world axes.';
  }

  override update(delta: Seconds): void {
    if (playing) {
      this.elapsedFrames += delta * 60;
      const steps = Math.floor(this.elapsedFrames);

      if (steps > 0) {
        this.elapsedFrames -= steps;
        this.advancing = true;
        this.panel.set('frame', (settings.frame + steps) % 361);
        this.advancing = false;
      }
    }

    this.refreshActions();
    const viewport = this.panel.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const k = viewport.scale;
    const availableWidth = Math.max(1, (viewport.width - 32) * k);
    const short = viewport.height < 330;
    const inset = short ? (document.body.hasAttribute('data-guide') ? 48 : 6) : 96;
    this.caption.visible = !short;
    this.heading.visible = !short;
    const availableHeight = Math.max(1, (viewport.contentHeight - inset - 6) * k);

    const stacked = viewport.compact && viewport.height > viewport.width;

    if (this.compact !== stacked) {
      this.compact = stacked;
      this.boardHeight = this.compact ? height * 2 : height;
      this.dirty = true;
    }

    const previewScale = Math.min(availableWidth / width, availableHeight / this.boardHeight);
    this.preview.setPosition((viewport.width * k - width * previewScale) / 2, inset * k);
    this.preview.width = width * previewScale;
    this.preview.height = this.boardHeight * previewScale;
    this.heading.setPosition(16 * k, 10 * k);
    this.heading.style.fontSize = (viewport.compact ? 21 : 27) * k;
    this.caption.setPosition(16 * k, 46 * k);
    this.caption.style.fontSize = 12 * k;
    this.caption.layout = { maxWidth: availableWidth, maxHeight: 40 * k, overflow: 'ellipsis' };
    const selected = targets[targetIndex]!;
    const key = `${selected.density}/${selected.samples}/${this.boardHeight}`;

    if (key !== this.targetKey) {
      this.targetKey = key;
      this.target.setSize(width * selected.density, this.boardHeight * selected.density);
      this.target.view.resize(width, this.boardHeight).setCenter(width / 2, this.boardHeight / 2);
      const supported = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba8Srgb).sampleCounts;
      this.effectiveSamples = supported.includes(selected.samples) ? selected.samples : 1;
      this.target.sampleCount = this.effectiveSamples;
      this.preview.resetTextureFrame();
      this.dirty = true;
    }

    if (this.dirty) {
      this.build();
    }

    for (let index = 0; index < this.labels.length; index++) {
      const label = this.labels[index]!;
      label.style.fontSize = Math.max(17, ((this.compact ? 11 : 13) * k) / previewScale);
      const shortLabel =
        settings.experiment === 'Styles' ||
        settings.experiment === 'Contours' ||
        settings.experiment === 'Transparency' ||
        (settings.experiment === 'Dash continuity' && index < 3) ||
        index > 8;
      label.layout = { maxWidth: shortLabel ? 320 : 1000, maxHeight: 55, overflow: 'ellipsis' };
    }

    this.caption.text = this.detail;
    this.panel.status(
      `Frame ${settings.frame} / 360 at authored 60 fps | ${this.app.backend.backendType} | root DPR ${this.app.pixelRatio.toFixed(2)}\nTarget ${this.target.width} x ${this.target.height}, requested ${selected.samples}x / selected supported ${this.effectiveSamples}x samples. Screen units here are target texels: 2x target density halves their displayed width.`,
    );
  }

  override draw(context: RenderingContext): void {
    context.renderTo(this.content, { target: this.target, clear: paper });
    context.backend.resolveRenderTarget(this.target);
    const screen = { view: context.screenView };
    context.render(this.preview, screen);
    context.render(this.heading, screen);
    context.render(this.caption, screen);
  }

  override destroy(): void {
    this.panel?.dispose();
    super.destroy();
  }
}

const launch = async (): Promise<void> => {
  const previous = application;
  application = null;

  if (previous !== null) {
    previous.stop();
    await previous.destroy();
  }

  failurePanel?.remove();
  failurePanel = null;
  const selected = backends[backendIndex];
  const app = new Application({
    scenes: { StrokeLab },
    backend: { type: selected === 'WebGL2' ? 'webgl2' : selected === 'WebGPU' ? 'webgpu' : 'auto' },
    canvas: { width: 1280, height: 800, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
    clearColor: ground,
  });
  application = app;
  app.onBackendLost.add(() => {
    if (application === app) {
      showFailure(new Error('The renderer device or context was lost. Lab settings are preserved; choose a backend to reopen it.'));
    }
  });
  app.onBackendRestored.add(() => {
    if (application === app) {
      failurePanel?.remove();
      failurePanel = null;
    }
  });
  await startExample(app, () => app.start(StrokeLab));
};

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
    font: '16px system-ui',
  });
  const heading = document.createElement('h2');
  heading.textContent = `${backends[backendIndex]} rendering is unavailable`;
  const detail = document.createElement('p');
  detail.textContent = error instanceof Error ? error.message : String(error);
  panel.append(heading, detail);

  for (let index = 0; index < backends.length; index++) {
    const button = document.createElement('button');
    button.textContent = `Open with ${backends[index]}`;
    Object.assign(button.style, { padding: '12px 16px', margin: '0 12px 12px 0', font: 'inherit' });
    button.addEventListener('click', () => {
      backendIndex = index;
      void restart();
    });
    panel.append(button);
  }

  document.body.append(panel);
  failurePanel = panel;
};

const restart = async (): Promise<void> => {
  if (restarting) {
    return;
  }

  restarting = true;
  // Finish the native Button input dispatch before disposing its scene.
  await Promise.resolve();

  try {
    await launch();
  } catch (error) {
    showFailure(error);
  } finally {
    restarting = false;
  }
};

await launch().catch(showFailure);
