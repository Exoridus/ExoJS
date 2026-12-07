/**
 * A label whose text changes in the same frame in which another widget's text
 * first becomes visible must rasterize exactly as a label that showed that
 * text from the start: glyph rasterization, atlas packing and the shared
 * Canvas 2D text state must not leak between text styles within one frame.
 *
 * Runs in the `browser-webgpu` Chromium, which exposes WebGPU and WebGL2.
 */

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { resetDefaultGlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { Button } from '#ui/Button';
import { Label } from '#ui/Label';
import { Stack } from '#ui/Stack';

import { wireCoreRenderers } from './_coreRenderers';
import { getBackendDevice } from './webgpu-test-helpers';

const width = 320;
const height = 160;

const makeApp = (): Application =>
  ({
    canvas: Object.assign(document.createElement('canvas'), { width, height }),
    options: {
      canvas: { width, height },
      clearColor: Color.black,
      rendering: {
        debug: false,
        webglAttributes: { antialias: false, preserveDrawingBuffer: true, stencil: false, depth: false },
        spriteRendererBatchSize: 1024,
        particleRendererBatchSize: 1024,
      },
    },
  }) as unknown as Application;

interface Scene {
  readonly root: Container;
  readonly label: Label;
  readonly reset: Button;
}

const buildScene = (labelText: string, resetVisible: boolean): Scene => {
  const root = new Container();
  const layout = new Stack({ spacing: 16 });
  const count = new Label('Count: 0', { fontSize: 40, fontWeight: '700' });
  const label = new Label(labelText, { fontSize: 18 });
  const row = new Stack({ direction: 'row', spacing: 8 });
  const reset = new Button({ label: 'Reset', width: 112, height: 44, fontSize: 16 });

  reset.visible = resetVisible;
  row.addItem(new Button({ label: '-1', width: 112, height: 44, fontSize: 16 }));
  row.addItem(reset);
  layout.addItem(count);
  layout.addItem(label);
  layout.addItem(row);
  layout.setPosition(8, 8);
  root.addChild(layout);

  return { root, label, reset };
};

type Backend = WebGl2Backend | WebGpuBackend;

const render = async (backend: Backend, root: Container): Promise<void> => {
  backend.clear(Color.black);
  root.render(backend);
  backend.flush();

  if (backend instanceof WebGpuBackend) {
    await getBackendDevice(backend).queue.onSubmittedWorkDone();
  }
};

const read = (backend: Backend): Uint8ClampedArray => {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d')!;

  ctx.drawImage(backend instanceof WebGpuBackend ? (backend.context.canvas as HTMLCanvasElement) : backend.context.canvas, 0, 0);

  return ctx.getImageData(0, 0, width, height).data;
};

const setup = async (kind: 'webgl2' | 'webgpu'): Promise<Backend> => {
  const app = makeApp();

  if (kind === 'webgl2') {
    const backend = new WebGl2Backend(app);

    await backend.initialize();
    wireCoreRenderers(backend, app.options.rendering);

    return backend;
  }

  const backend = new WebGpuBackend(app);

  wireCoreRenderers(backend);
  await backend.initialize();

  return backend;
};

/** The label's pixel rectangle in the frame. */
const labelRegion = (frame: Uint8ClampedArray, label: Label): number[] => {
  const bounds = label.getBounds();
  const x0 = Math.floor(bounds.left) - 2;
  const y0 = Math.floor(bounds.top) - 2;
  const x1 = Math.ceil(bounds.right) + 2;
  const y1 = Math.ceil(bounds.bottom) + 2;
  const out: number[] = [];

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;

      out.push(frame[i]!, frame[i + 1]!, frame[i + 2]!);
    }
  }

  return out;
};

describe.each(['webgl2', 'webgpu'] as const)('Label text changed while a Button appears (%s)', kind => {
  beforeEach(() => resetDefaultGlyphAtlasPool());
  afterEach(() => resetDefaultGlyphAtlasPool());

  test('renders the same pixels as a label that showed the text from the start', async () => {
    const changedBackend = await setup(kind);
    const changed = buildScene('even', false);

    await render(changedBackend, changed.root);
    changed.label.text = 'odd';
    changed.reset.visible = true;
    await render(changedBackend, changed.root);

    const changedPixels = labelRegion(read(changedBackend), changed.label);

    resetDefaultGlyphAtlasPool();

    const referenceBackend = await setup(kind);
    const reference = buildScene('odd', true);

    await render(referenceBackend, reference.root);

    const referencePixels = labelRegion(read(referenceBackend), reference.label);

    const box = (label: Label): number[] => {
      const { left, top, width: w, height: h } = label.getBounds();

      return [left, top, w, h];
    };

    expect(box(changed.label)).toEqual(box(reference.label));
    expect(changedPixels.some(value => value > 128)).toBe(true);
    expect(changedPixels).toEqual(referencePixels);
  });
});
