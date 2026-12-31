import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import { View } from '#rendering/View';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

const width = 768;
const height = 432;
const params = new URLSearchParams(location.search);
const kind = params.get('backend') === 'webgpu' ? 'webgpu' : 'webgl2';
const canvas = document.createElement('canvas');
const display = document.createElement('canvas');
display.id = 'graphics-evidence';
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
target.setView(new View(width / 2, height / 2, width, height));
const drawingColor = new Color(46, 113, 97);
const strokeColor = new Color(186, 78, 42);
const moving: Array<{ graphics: Graphics; scale: number; x: number; y: number }> = [];

const shape = (x: number, y: number, scale: number, draw: (graphics: Graphics) => void): void => {
  const graphics = new Graphics();
  graphics.fillColor = drawingColor;
  graphics.lineColor = strokeColor;
  draw(graphics);
  graphics.setPosition(x, y);
  graphics.scale.set(scale, scale);
  scene.addChild(graphics);
  moving.push({ graphics, scale, x, y });
};

shape(96, 100, 8, graphics => graphics.drawCircle(0, 0, 6));
shape(288, 100, 8, graphics => graphics.drawEllipse(0, 0, 8, 3.5));
shape(480, 100, 8, graphics => graphics.drawRoundedRectangle(-7, -4.5, 14, 9, 1.2));
shape(672, 100, 10_000, graphics => graphics.drawCircle(0, 0, 0.005));
shape(96, 305, 8, graphics => {
  graphics.fillColor = Color.transparent;
  graphics.lineWidth = 0.4;
  graphics.drawArc(0, 0, 6, -Math.PI * 0.9, Math.PI * 0.75);
});
shape(288, 305, 10, graphics => {
  graphics.fillColor = Color.transparent;
  graphics.lineWidth = 0.25;
  graphics.moveTo(-7, 0).bezierCurveTo(-3, -9, 3, 9, 7, 0);
});
shape(480, 305, 10, graphics => {
  graphics.fillColor = Color.transparent;
  graphics.lineWidth = 0.25;
  const path = new GraphicsPath().moveTo(-7, 3).quadraticCurveTo(0, -10, 7, 3);
  graphics.drawShape(path);
});
shape(672, 305, 1, graphics => {
  graphics.fillColor = Color.transparent;
  graphics.lineWidth = 1.25;

  for (let i = 0; i < 5; i++) {
    graphics.drawLine(-55, -34 + i * 14, 55, -21 + i * 14);
  }
});

const ready = (async () => {
  if (backend instanceof WebGpuBackend) {
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
    await backend.initialize();
  } else {
    await backend.initialize();
    materializeRendererBindings(backend, buildCoreRendererBindings({}));
  }
})();

const render = async (options: { zoom: number; dpr: number; samples: number; offset: number }) => {
  await ready;
  const device = backend instanceof WebGpuBackend ? backend.device : null;
  device?.pushErrorScope('validation');
  target.setSize(width * options.dpr, height * options.dpr);
  target.view.resize(width, height).setCenter(width / 2, height / 2);
  target.sampleCount = options.samples;

  for (const entry of moving) {
    entry.graphics.scale.set(entry.scale * options.zoom, entry.scale * options.zoom);
    entry.graphics.setPosition(entry.x + options.offset, entry.y + options.offset * 0.5);
  }

  backend.resetStats();
  backend.setRenderTarget(target);
  backend.clear(new Color(245, 246, 239));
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

  if (backend instanceof WebGl2Backend) {
    const glError = backend.context.getError();

    if (glError !== backend.context.NO_ERROR) {
      throw new Error(`WebGL error after native offscreen capture: ${glError}.`);
    }
  }

  const extension = backend instanceof WebGl2Backend ? backend.context.getExtension('WEBGL_debug_renderer_info') : null;
  const sampleCounts = backend.getColorFormatCapabilities(TextureFormat.Rgba8Srgb).sampleCounts;
  // The baseline predates the effective-count accessor and can leave an
  // unsupported WebGPU request on the public target while rendering at 1x.
  const sampleAwareBackend = backend as { getRenderTargetSampleCount?: (target: RenderTexture) => number };
  const effectiveSampleCount =
    sampleAwareBackend.getRenderTargetSampleCount?.(target) ??
    (backend instanceof WebGpuBackend && !sampleCounts.includes(options.samples) ? 1 : target.sampleCount);

  return {
    backend: kind,
    width: target.width,
    height: target.height,
    options,
    effectiveSampleCount,
    drawCalls: backend.stats.drawCalls,
    bufferUploadBytes: backend.stats.bufferUploadBytes,
    sampleCounts,
    renderer:
      backend instanceof WebGl2Backend && extension !== null
        ? String(backend.context.getParameter(extension.UNMASKED_RENDERER_WEBGL))
        : 'WebGPU adapter, see benchmark provenance',
    png: display.toDataURL('image/png').split(',')[1]!,
  };
};

declare global {
  interface Window {
    graphicsVisual: { render: typeof render };
  }
}
window.graphicsVisual = { render };
