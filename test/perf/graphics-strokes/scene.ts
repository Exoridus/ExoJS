import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { LinearGradient } from '#rendering/gradient/LinearGradient';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

interface CaptureOptions {
  scenario: 'styles' | 'dashes' | 'widths' | 'contours' | 'opacity' | 'grid';
  zoom: number;
  frame: number;
  density: number;
  samples: number;
  policy?: 'local' | 'screen' | 'minimum';
}

const width = 768;
const height = 432;
const kind = new URLSearchParams(location.search).get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const canvas = document.createElement('canvas');
const display = document.createElement('canvas');
display.id = 'graphics-strokes';
display.style.width = `${width}px`;
display.style.height = `${height}px`;
document.body.append(display);
const application = {
  canvas,
  options: {
    canvas: { element: canvas, width, height, pixelRatio: 1 },
    clearColor: Color.black,
    rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true }, releaseContext: true },
  },
} as unknown as Application;
const backend = kind === 'webgpu' ? new WebGpuBackend(application) : new WebGl2Backend(application);
const scene = new Container();
scene.preserveDrawOrder = true;
const target = new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb });
const colors = [new Color(43, 120, 94), new Color(215, 120, 58), new Color(80, 113, 143)];
const contourGradient = new LinearGradient([
  { offset: 0, color: colors[0]! },
  { offset: 0.5, color: colors[1]! },
  { offset: 1, color: colors[2]! },
]);
const drawings = Array.from({ length: 12 }, () => new Graphics());
const clips = Array.from({ length: 9 }, () => new Rectangle());
const strokeOptionsSupported = 'strokeOptions' in drawings[0]!;

for (const drawing of drawings) {
  scene.addChild(drawing);
}

const reset = (): void => {
  for (let index = 0; index < drawings.length; index++) {
    const drawing = drawings[index]!;
    drawing.clear();
    drawing.mask = null;
    drawing.setPosition(0, 0).setScale(1).setRotation(0).setShear(0, 0);
    drawing.lineColor = colors[index % colors.length]!;
    drawing.lineWidth = 12;
    drawing.strokeOptions = {
      widthSpace: 'local',
      minScreenWidth: 0,
      cap: 'butt',
      join: 'miter',
      miterLimit: 4,
      dash: [],
      dashOffset: 0,
      alignment: 'center',
    };
  }
};

const build = (options: CaptureOptions): string[] => {
  reset();
  const phase = (options.frame / 360) * Math.PI * 2;

  if (options.scenario === 'opacity') {
    const policy = options.policy ?? 'screen';
    const transparent = new Color(43, 120, 94, 0.45);

    for (let index = 0; index < 6; index++) {
      const drawing = drawings[index]!;
      drawing
        .setPosition(128 + (index % 3) * 256, index < 3 ? 108 : 324)
        .setScale(options.zoom)
        .setRotation(Math.sin(phase) * 18);
      drawing.lineColor = transparent;
      drawing.lineWidth = index === 5 ? 7 : 8;
      drawing.strokeOptions = {
        widthSpace: policy === 'screen' ? 'screen' : 'local',
        minScreenWidth: policy === 'minimum' ? 3 : 0,
        miterLimit: 4,
      };
    }

    drawings[0]!.drawShape(new GraphicsPath().moveTo(-68, 34).lineTo(0, -34).lineTo(68, 34));
    const bevel = drawings[1]!;
    bevel.strokeOptions = { ...bevel.strokeOptions, join: 'bevel' };
    bevel.setScale(options.zoom, options.zoom * 0.65);
    bevel.drawShape(new GraphicsPath().moveTo(-68, 34).lineTo(0, -34).lineTo(68, 34));
    drawings[2]!.setScale(-options.zoom, options.zoom).drawRectangle(-62, -40, 124, 80);
    drawings[3]!.drawLine(-68, -42, 68, 42).drawLine(-68, 42, 68, -42);
    drawings[4]!.drawShape(new GraphicsPath().moveTo(-68, -42).lineTo(68, 42).lineTo(-68, 42).lineTo(68, -42));
    const short = drawings[5]!;
    short.strokeOptions = { ...short.strokeOptions, cap: 'round' };
    short.drawLine(-54, 0, -54, 0).drawLine(-8, 0, -7.8, 0).drawLine(36, 0, 51, 0);

    return [
      'Alpha 0.45 throughout. Top: one miter path; one bevel path with nonuniform scale; reflected closed rectangle',
      'Simple-path interiors should retain uniform opacity through joins and the closed seam',
      'Bottom: two independently authored crossing lines; one self-crossing path; coincident, subpixel and short round segments',
      'Independent crossings intentionally darken. The self-crossing path retains the existing fallback compositing semantics.',
      `${policy} width policy; minimum policy uses 3 target texels; geometry zoom ${options.zoom}`,
    ];
  }

  if (options.scenario === 'contours') {
    const policy = options.policy ?? 'local';

    const outline = (index: number, x: number, y: number): Graphics => {
      const drawing = drawings[index]!;
      drawing.setPosition(x, y).setScale(options.zoom);
      drawing.lineWidth = 2;
      drawing.strokeStyle = contourGradient;
      drawing.strokeOptions = {
        widthSpace: policy === 'screen' ? 'screen' : 'local',
        minScreenWidth: policy === 'minimum' ? 3 : 0,
        join: 'round',
      };

      return drawing;
    };

    outline(0, 128, 108).drawCircle(0, 0, 62);
    outline(1, 384, 108).drawEllipse(0, 0, 90, 48);
    outline(2, 640, 108).drawRoundedRectangle(-88, -52, 176, 104, 20);
    outline(3, 220, 324).drawShape(
      new GraphicsPath().moveTo(-78, -55).lineTo(78, -55).lineTo(78, -5).lineTo(5, -5).lineTo(5, 55).lineTo(-78, 55).closePath(),
    );
    const selected = outline(4, 570, 324);
    selected.fillColor = new Color(43, 120, 94, 0.06);
    selected.drawRoundedRectangle(-76, -42, 152, 84, 16);
    const selection = drawings[5]!;
    selection.setPosition(570, 324).setScale(options.zoom);
    selection.lineColor = colors[2]!;
    selection.lineWidth = 1.5;
    selection.strokeOptions = { widthSpace: 'screen', dash: [7, 4], cap: 'butt' };
    selection.drawRectangle(-98, -64, 196, 128);
    const handles = drawings[6]!;
    handles.setPosition(570, 324).setScale(options.zoom);
    handles.lineWidth = 0;
    handles.fillColor = colors[2]!;
    const handle = 7 / (options.zoom * options.density);

    for (const x of [-98, 98]) {
      for (const y of [-64, 64]) {
        handles.drawRectangle(x - handle / 2, y - handle / 2, handle, handle);
      }
    }

    return [
      'Top: gradient-painted circle, ellipse and rounded rectangle outlines',
      'Bottom: simple closed concave outline; selected rounded rectangle with screen-space dashes and handles',
      `Authored outline width 2; ${policy} policy; minimum policy uses 3 target texels; geometry zoom ${options.zoom}`,
    ];
  }

  if (options.scenario === 'styles') {
    for (let index = 0; index < 3; index++) {
      const x = 128 + index * 256;
      const cap = (['butt', 'round', 'square'] as const)[index]!;
      const join = (['miter', 'round', 'bevel'] as const)[index]!;
      const alignment = (['inside', 'center', 'outside'] as const)[index]!;
      const line = drawings[index]!;
      line.setPosition(x, 68).setRotation(Math.sin(phase) * 20);
      line.lineWidth = 28;
      line.strokeOptions = { cap };
      line.drawLine(-64, 0, 64, 0);
      const corner = drawings[index + 3]!;
      corner.setPosition(x, 212);
      corner.lineWidth = 20;
      corner.strokeOptions = { join, miterLimit: 4 };
      corner.drawShape(new GraphicsPath().moveTo(-68, 34).lineTo(0, -42).lineTo(68, 34));
      const outline = drawings[index + 6]!;
      outline.setPosition(x, 356);
      outline.lineWidth = 18;
      outline.strokeOptions = { alignment, join: 'miter' };
      outline.drawRectangle(-62, -33, 124, 66);
      const guide = drawings[index + 9]!;
      guide.lineColor = new Color(31, 57, 48, 0.6);
      guide.lineWidth = 1;
      guide.strokeOptions = { widthSpace: 'screen', dash: [4, 4] };
      guide.drawRectangle(x - 62, 323, 124, 66);
    }

    return [
      'Top row: butt, round, square caps',
      'Middle row: miter, round, bevel joins',
      'Bottom row: inside, center, outside alignment; dark dashes mark the contour',
    ];
  }

  if (options.scenario === 'dashes') {
    const paths = [
      new GraphicsPath().moveTo(-75, 58).lineTo(-75, -58).lineTo(75, -58).lineTo(75, 58),
      new GraphicsPath().moveTo(-90, 28).bezierCurveTo(-52, -110, 52, 110, 90, -28),
      new GraphicsPath().moveTo(-76, -58).lineTo(76, -58).lineTo(76, 58).lineTo(-76, 58).closePath(),
    ];

    for (let row = 0; row < 2; row++) {
      for (let column = 0; column < 3; column++) {
        const drawing = drawings[row * 3 + column]!;
        drawing.setPosition(128 + column * 256, 108 + row * 216);
        drawing.lineWidth = row === 0 ? 8 : 1;
        drawing.strokeOptions = {
          cap: column === 1 ? 'round' : 'butt',
          join: 'round',
          dash: column === 1 ? [22, 10, 4] : [22, 12],
          dashOffset: options.frame / 6,
          minScreenWidth: row === 1 ? 3 : 0,
        };
        drawing.drawShape(paths[column]!);
      }
    }

    return [
      'Columns: joined open contour, cubic with odd dash array, closed rectangle',
      'Top: local width 8; bottom: local width 1 with minimum 3 target texels',
      'Dash phase is frame / 6 in authored local units',
    ];
  }

  if (options.scenario === 'widths') {
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        const index = row * 3 + column;
        const drawing = drawings[index]!;
        const x = 128 + column * 256;
        const y = 72 + row * 144;
        const scaleX = options.zoom * (column === 2 ? -2 : 1);
        const scaleY = options.zoom * (column === 1 ? 0.25 : 1);
        clips[index]!.set(column * 256 + 12, row * 144 + 12, 232, 120);
        drawing.mask = clips[index]!;
        drawing
          .setPosition(x, y)
          .setScale(scaleX, scaleY)
          .setRotation(Math.sin(phase) * 22);
        drawing.lineWidth = 1.25;
        drawing.strokeOptions = { widthSpace: row === 1 ? 'screen' : 'local', minScreenWidth: row === 2 ? 3 : 0 };
        drawing.drawLine(-96 / Math.abs(scaleX), 0, 96 / Math.abs(scaleX), 0);
      }
    }

    return [
      'Rows: local width 1.25; screen width 1.25; local width 1.25 with minimum 3',
      'Columns: uniform; Y scale x 0.25; reflected X scale x 2',
      'Each cell clips independently. Authoring length changes inversely with zoom to keep projected endpoints visible.',
    ];
  }

  const ideal = 80 / options.zoom;
  const decade = 10 ** Math.floor(Math.log10(ideal));
  const major = [1, 2, 5, 10].find(value => value * decade >= ideal)! * decade;
  const minor = major / 5;
  const offsetX = Math.sin(phase) * 30;
  const offsetY = Math.cos(phase) * 20;
  const left = (-width / 2 + offsetX) / options.zoom;
  const right = (width / 2 + offsetX) / options.zoom;
  const top = (-height / 2 + offsetY) / options.zoom;
  const bottom = (height / 2 + offsetY) / options.zoom;

  for (let index = 0; index < 3; index++) {
    const drawing = drawings[index]!;
    drawing.setPosition(width / 2 - offsetX, height / 2 - offsetY).setScale(options.zoom);
    drawing.lineWidth = index === 0 ? 0.6 : index === 1 ? 1.2 : 2;
    drawing.lineColor = index === 2 ? colors[1]! : new Color(43, 120, 94, index === 0 ? 0.2 : 0.6);
    drawing.strokeOptions = { widthSpace: 'screen' };
  }

  for (let index = Math.floor(left / minor); index <= Math.ceil(right / minor); index++) {
    drawings[index % 5 === 0 ? 1 : 0]!.drawLine(index * minor, top, index * minor, bottom);
  }

  for (let index = Math.floor(top / minor); index <= Math.ceil(bottom / minor); index++) {
    drawings[index % 5 === 0 ? 1 : 0]!.drawLine(left, index * minor, right, index * minor);
  }

  drawings[2]!.drawLine(left, 0, right, 0).drawLine(0, top, 0, bottom);

  return [
    `Screen-width grid; major spacing ${major} world units and ${major * options.zoom} display units`,
    'Minor grid divides each major interval into five; orange marks world axes',
  ];
};

const ready = (async () => {
  if (backend instanceof WebGpuBackend) {
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
    await backend.initialize();
  } else {
    await backend.initialize();
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
  }
})();

const render = async (options: CaptureOptions) => {
  await ready;
  const labels = build(options);
  target.setSize(width * options.density, height * options.density);
  target.view.resize(width, height).setCenter(width / 2, height / 2);
  target.sampleCount = options.samples;
  const device = backend instanceof WebGpuBackend ? backend.device : null;
  device?.pushErrorScope('validation');
  backend.resetStats();
  backend.setRenderTarget(target);
  backend.clear(new Color(250, 251, 247));
  scene.render(backend);
  backend.flush();
  const pixels = await backend.readPixels(target, 0, 0, target.width, target.height);
  display.width = target.width;
  display.height = target.height;
  display.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), target.width, target.height), 0, 0);
  const error = await device?.popErrorScope();

  if (error !== null && error !== undefined) {
    throw new Error(error.message);
  }

  if (backend instanceof WebGl2Backend && backend.context.getError() !== backend.context.NO_ERROR) {
    throw new Error('WebGL reported an error after native stroke readback.');
  }

  const sampleCounts = backend.getColorFormatCapabilities(TextureFormat.Rgba8Srgb).sampleCounts;
  const sampleAwareBackend = backend as { getRenderTargetSampleCount?: (target: RenderTexture) => number };
  const effectiveSampleCount = sampleAwareBackend.getRenderTargetSampleCount?.(target) ?? target.sampleCount;
  const extension = backend instanceof WebGl2Backend ? backend.context.getExtension('WEBGL_debug_renderer_info') : null;
  // Null distinguishes a baseline without this private strategy from a
  // candidate whose prepared scene selected only fallback representations.
  let selectedGpuStrokeCount: number | null = null;

  for (const drawing of drawings) {
    for (const child of drawing.children) {
      if ('_gpuStrokeActive' in child) {
        selectedGpuStrokeCount ??= 0;
        selectedGpuStrokeCount += Number(child._gpuStrokeActive === true);
      }
    }
  }

  return {
    backend: kind,
    options,
    labels,
    strokeOptionsSupported,
    width: target.width,
    height: target.height,
    effectiveSampleCount,
    sampleCounts,
    selectedGpuStrokeCount,
    drawCalls: backend.stats.drawCalls,
    bufferUploadBytes: backend.stats.bufferUploadBytes,
    renderer:
      backend instanceof WebGl2Backend && extension !== null
        ? String(backend.context.getParameter(extension.UNMASKED_RENDERER_WEBGL))
        : backend instanceof WebGpuBackend
          ? {
              vendor: backend.device.adapterInfo.vendor,
              architecture: backend.device.adapterInfo.architecture,
              device: backend.device.adapterInfo.device,
              description: backend.device.adapterInfo.description,
              isFallbackAdapter: backend.device.adapterInfo.isFallbackAdapter,
            }
          : 'WebGL2 renderer information unavailable',
    png: display.toDataURL('image/png').split(',')[1]!,
  };
};

declare global {
  interface Window {
    graphicsStrokes: { render: typeof render };
  }
}

window.graphicsStrokes = { render };
