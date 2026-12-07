/**
 * WebGPU tilemap chunk renderer browser tests - opt-in, capability-aware.
 *
 * The parity counterpart of `webgl2-tilemap.test.ts`: single/multi-tileset
 * rendering, all 8 tile orientations, culling, layer opacity, and one-extension
 * Tiled wiring on a real WebGPU backend. All WebGPU renderers use inline WGSL -
 * no shader mocks. CI guarantees a real WebGPU adapter (the required
 * Chromium-WebGPU lane runs against SwiftShader); `renderScene` only skips
 * when the software adapter drops the device mid-test.
 *
 * Run via:  pnpm test:browser:webgpu
 */

import { TILE_TRANSFORM_IDENTITY, TileLayer, TileLayerNode, TileMap, TileMapNode } from '@codexo/exojs/tilemap';
import { page, server } from 'vitest/browser';

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { readWebGpuFrame, readWebGpuPixels } from './_backendSetup';
import { expectPixelNear, type RgbaTuple } from './_pixels';
import {
  createQuadrantTexture,
  createSolidRectTexture,
  createSolidTexture,
  isometricOverlapMap,
  makeTileset,
  orderedTextureRunMap,
  orthogonalOverhangLayer,
  overlappingTextureRunPair,
  singleTileMap,
  wireTilemapRenderers,
  wireViaTiledExtension,
} from './_tilemapScene';
import { getBackendDevice } from './webgpu-test-helpers';

const canvasSize = 64;

const makeApp = (canvas: HTMLCanvasElement, alphaMode: 'opaque' | 'premultiplied' = 'opaque'): Application =>
  ({
    canvas,
    options: { canvas: { width: canvasSize, height: canvasSize }, clearColor: Color.black, rendering: { alphaMode } },
  }) as unknown as Application;

const setupBackend = async (
  wire: (backend: WebGpuBackend) => void = wireTilemapRenderers,
  alphaMode: 'opaque' | 'premultiplied' = 'opaque',
): Promise<WebGpuBackend> => {
  const canvas = document.createElement('canvas');

  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const backend = new WebGpuBackend(makeApp(canvas, alphaMode));

  wire(backend);
  await backend.initialize();

  return backend;
};

const isDeviceLoss = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError');

const renderScene = async (
  ctx: { skip: (reason: string) => void },
  backend: WebGpuBackend,
  root: RenderNode,
  clear: Color = Color.black,
): Promise<boolean> => {
  const device = getBackendDevice(backend);

  device.pushErrorScope('validation');

  let validationError: GPUError | null;

  try {
    backend.resetStats();
    backend.clear(clear);
    root.render(backend);
    backend.flush();
    validationError = await device.popErrorScope();
  } catch (error) {
    if (isDeviceLoss(error)) {
      ctx.skip('WebGPU device lost mid-test — unstable software adapter');

      return false;
    }

    throw error;
  }

  expect(validationError).toBeNull();

  return true;
};

// ── basic rendering ─────────────────────────────────────────────────────

describe('WebGPU tilemap — default renderer', () => {
  test('renders with nothing wired, creating one chunk renderer per backend on first draw', async ctx => {
    const first = await setupBackend(() => {});
    const second = await setupBackend(() => {});
    const texture = createSolidTexture('#ff0000');
    const a = new TileMapNode(singleTileMap(texture));
    const b = new TileMapNode(singleTileMap(texture));

    try {
      a.setPosition(16, 16);
      b.setPosition(16, 16);

      if (!(await renderScene(ctx, first, a)) || !(await renderScene(ctx, second, b))) {
        return;
      }

      expectPixelNear(readWebGpuPixels(first, canvasSize)(24, 24), [255, 0, 0, 255]);
      expectPixelNear(readWebGpuPixels(second, canvasSize)(24, 24), [255, 0, 0, 255]);

      const [firstRenderer] = [...first.rendererRegistry.renderers()];
      const [secondRenderer] = [...second.rendererRegistry.renderers()];

      expect(firstRenderer).toBeDefined();
      expect(firstRenderer).not.toBe(secondRenderer);
    } finally {
      a.destroy();
      b.destroy();
      texture.destroy();
      first.destroy();
      second.destroy();
    }
  });
});

describe('WebGPU tilemap — single tile', () => {
  test('renders one tile at the node position', async ctx => {
    const backend = await setupBackend();

    const texture = createSolidTexture('#ff0000');
    const node = new TileMapNode(singleTileMap(texture));

    try {
      node.setPosition(16, 16);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read(24, 24), [255, 0, 0, 255]);
      expectPixelNear(read(4, 4), [0, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

describe('WebGPU tilemap — multiple tilesets', () => {
  test('renders adjacent tiles from two different tileset textures', async ctx => {
    const backend = await setupBackend();

    const red = createSolidTexture('#ff0000');
    const blue = createSolidTexture('#0000ff');
    const tsRed = makeTileset(red, 'red');
    const tsBlue = makeTileset(blue, 'blue');
    const layer = new TileLayer({ id: 1, name: 'l', width: 2, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tsRed, tsBlue] });
    layer.setTileAt(0, 0, { tileset: tsRed, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    layer.setTileAt(1, 0, { tileset: tsBlue, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    const map = new TileMap({ name: 'm', width: 2, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tsRed, tsBlue], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 0);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read(8, 8), [255, 0, 0, 255]);
      expectPixelNear(read(24, 8), [0, 0, 255, 255]);
    } finally {
      node.destroy();
      red.destroy();
      blue.destroy();
      backend.destroy();
    }
  });
});

// Multi-texture batching must reduce draw calls without defeating the ordered
// overhang pages on either GPU backend.
describe('WebGPU tilemap — multi-texture batching', () => {
  test('batches alternating atlas runs without changing their painter order', async ctx => {
    const backend = await setupBackend();
    const textures = ['#ff0000', '#0000ff'].map(color => createSolidRectTexture(color, 12, 20));
    const map = orderedTextureRunMap(textures, [0, 1, 0, 1]);
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 12);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expect(backend.stats.drawCalls).toBe(1);
      expectPixelNear(read(6, 18), [255, 0, 0, 255]);
      expectPixelNear(read(18, 18), [0, 0, 255, 255]);
      expectPixelNear(read(30, 18), [255, 0, 0, 255]);
      expectPixelNear(read(42, 18), [0, 0, 255, 255]);
    } finally {
      node.destroy();

      for (const texture of textures) {
        texture.destroy();
      }

      backend.destroy();
    }
  });

  test('matches a single-atlas RGBA oracle for actually overlapping translucent A-B-A-B tiles', async ctx => {
    // Preserve framebuffer alpha here; opaque presentation forces every readback alpha to 255.
    const backend = await setupBackend(wireTilemapRenderers, 'premultiplied');
    const pair = overlappingTextureRunPair(['rgba(255, 0, 0, 0.5)', 'rgba(0, 0, 255, 0.5)'], [0, 1, 0, 1]);
    const optimized = new TileMapNode(pair.optimized);
    const reference = new TileMapNode(pair.reference);
    const sampleY = [8, 20, 32, 44, 56];
    const visualCanvas = document.createElement('canvas');

    visualCanvas.width = canvasSize;
    visualCanvas.height = canvasSize;
    document.body.appendChild(visualCanvas);

    const captureContext = visualCanvas.getContext('2d')!;

    try {
      optimized.setPosition(24, 12);
      reference.setPosition(24, 12);

      if (!(await renderScene(ctx, backend, optimized, Color.transparentBlack))) {
        return;
      }

      const actualPixels = readWebGpuPixels(backend, canvasSize);
      const actual = sampleY.map(y => actualPixels(30, y));

      expect(backend.stats.drawCalls).toBe(1);

      if (!(await renderScene(ctx, backend, reference, Color.transparentBlack))) {
        return;
      }

      const expectedPixels = readWebGpuPixels(backend, canvasSize);
      const expected = sampleY.map(y => expectedPixels(30, y));

      for (let index = 0; index < sampleY.length; index++) {
        expectPixelNear(actual[index]!, expected[index]!);
      }

      expect(actual[1]![2]).toBeGreaterThan(actual[1]![0]);
      expect(actual[1]![3]).toBeGreaterThan(actual[0]![3]);
      expect(actual[1]![3]).toBeLessThan(255);

      // Read the actual GPU framebuffer into a separate 2D canvas; attaching the
      // native WebGPU surface to the document can change its readback lifecycle.
      captureContext.putImageData(new ImageData(new Uint8ClampedArray(readWebGpuFrame(backend, canvasSize)), canvasSize), 0, 0);
      await page.screenshot({
        element: visualCanvas,
        path: `../../../.workspace/visual-review/current/tile-alpha-reference-webgpu-${server.browser}.png`,
      });

      if (!(await renderScene(ctx, backend, optimized, Color.transparentBlack))) {
        return;
      }

      captureContext.putImageData(new ImageData(new Uint8ClampedArray(readWebGpuFrame(backend, canvasSize)), canvasSize), 0, 0);
      await page.screenshot({
        element: visualCanvas,
        path: `../../../.workspace/visual-review/current/tile-alpha-multitexture-webgpu-${server.browser}.png`,
      });
    } finally {
      visualCanvas.remove();
      optimized.destroy();
      reference.destroy();

      for (const texture of pair.textures) {
        texture.destroy();
      }

      backend.destroy();
    }
  });

  test('flushes safely on the fifth distinct atlas', async ctx => {
    const backend = await setupBackend();
    const textures = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff'].map(color => createSolidRectTexture(color, 12, 20));
    const map = orderedTextureRunMap(textures, [0, 1, 2, 3, 4]);
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 12);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expect(backend.stats.drawCalls).toBe(2);
      expectPixelNear(read(6, 18), [255, 0, 0, 255]);
      expectPixelNear(read(18, 18), [0, 255, 0, 255]);
      expectPixelNear(read(30, 18), [0, 0, 255, 255]);
      expectPixelNear(read(42, 18), [255, 255, 0, 255]);
      expectPixelNear(read(54, 18), [0, 255, 255, 255]);
    } finally {
      node.destroy();

      for (const texture of textures) {
        texture.destroy();
      }

      backend.destroy();
    }
  });
});

// ── orientation (G-FLIP / G-PARITY) ──────────────────────────────────────

describe('WebGPU tilemap — tile orientation', () => {
  test('all 8 flip/diagonal orientations permute the source quadrants correctly', async ctx => {
    const backend = await setupBackend();

    const texture = createQuadrantTexture();

    const readQuadrants = async (transform = TILE_TRANSFORM_IDENTITY): Promise<RgbaTuple[][] | null> => {
      const node = new TileMapNode(singleTileMap(texture, transform));
      node.setPosition(16, 16);

      if (!(await renderScene(ctx, backend, node))) {
        node.destroy();

        return null;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      const at = (cx: number, cy: number): RgbaTuple => read(cx ? 28 : 20, cy ? 28 : 20);
      const result = [
        [at(0, 0), at(0, 1)],
        [at(1, 0), at(1, 1)],
      ];
      node.destroy();

      return result;
    };

    try {
      const identity = await readQuadrants();

      if (!identity) {
        return;
      }

      for (const flipX of [false, true]) {
        for (const flipY of [false, true]) {
          for (const diagonal of [false, true]) {
            const measured = await readQuadrants({ flipX, flipY, diagonal });

            if (!measured) {
              return;
            }

            for (const cx of [0, 1]) {
              for (const cy of [0, 1]) {
                // Tiled order: the diagonal transpose comes first and the flips then
                // mirror the destination axes, so a screen corner is traced back by
                // undoing the flips before the transpose.
                let su = flipX ? 1 - cx : cx;
                let sv = flipY ? 1 - cy : cy;

                if (diagonal) {
                  const t = su;
                  su = sv;
                  sv = t;
                }

                expectPixelNear(measured[cx][cy], identity[su][sv]);
              }
            }
          }
        }
      }
    } finally {
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── culling ──────────────────────────────────────────────────────────────

describe('WebGPU tilemap — chunk culling', () => {
  test('culls off-screen chunks and draws on-screen ones', async ctx => {
    const backend = await setupBackend();

    const texture = createSolidTexture('#ff0000');
    const tileset = makeTileset(texture);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      width: 8,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      chunkWidth: 2,
      chunkHeight: 2,
      tilesets: [tileset],
    });

    for (let tx = 0; tx < 8; tx++) {
      layer.setTileAt(tx, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    }

    const map = new TileMap({ name: 'm', width: 8, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tileset], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(1000, 1000);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      expect(backend.stats.culledNodes).toBeGreaterThan(0);
      expect(backend.stats.drawCalls).toBe(0);

      node.setPosition(0, 0);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      expect(backend.stats.drawCalls).toBeGreaterThan(0);
      expectPixelNear(readWebGpuPixels(backend, canvasSize)(8, 8), [255, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── layer opacity ────────────────────────────────────────────────────────

describe('WebGPU tilemap — layer opacity', () => {
  test('applies layer opacity to the rendered tile', async ctx => {
    const backend = await setupBackend();

    const texture = createSolidTexture('#ffffff');
    const tileset = makeTileset(texture);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      width: 1,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      opacity: 0.5,
    });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    const map = new TileMap({ name: 'm', width: 1, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tileset], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(16, 16);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const pixel = readWebGpuPixels(backend, canvasSize)(24, 24);
      expect(pixel[0]).toBeGreaterThan(80);
      expect(pixel[0]).toBeLessThan(176);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── one-extension Tiled wiring (G-TILED-ONE-EXTENSION) ────────────────────

describe('WebGPU tilemap — one-extension Tiled wiring', () => {
  test('extensions: [tiledExtension] makes TileMapNode render via the tilemap dependency', async ctx => {
    const backend = await setupBackend(wireViaTiledExtension);

    const texture = createSolidTexture('#00ff00');
    const node = new TileMapNode(singleTileMap(texture));

    try {
      node.setPosition(16, 16);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      expectPixelNear(readWebGpuPixels(backend, canvasSize)(24, 24), [0, 255, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

describe('webgpu isometric tilemap', () => {
  test('premultiplies translucent tile artwork across repeated frames', async ctx => {
    const backend = await setupBackend();
    const texture = createSolidTexture('rgba(255, 0, 0, 0.5)');
    const map = isometricOverlapMap(texture, texture);
    const node = new TileMapNode(map);

    try {
      node.y = 16;

      for (let frame = 0; frame < 3; frame++) {
        if (!(await renderScene(ctx, backend, node))) {
          return;
        }

        expectPixelNear(readWebGpuPixels(backend, canvasSize)(30, 33), [239, 0, 0, 255]);
        expectPixelNear(readWebGpuPixels(backend, canvasSize)(30, 45), [128, 0, 0, 255]);
      }
    } finally {
      node.destroy();
      map.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('preserves painter order across chunks, edits, and overhang culling', async ctx => {
    const backend = await setupBackend();
    const red = createSolidTexture('#ff0000');
    const blue = createSolidTexture('#0000ff');
    const map = isometricOverlapMap(red, blue);
    const node = new TileMapNode(map);

    try {
      node.y = 16;

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read(30, 33), [255, 0, 0, 255]);
      expectPixelNear(read(22, 29), [0, 0, 255, 255]);
      map.layers[0]!.clearTileAt(3, 3);

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read2 = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read2(30, 33), [0, 0, 255, 255]);
      node.y = 68;

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      const read3 = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read3(32, 62), [255, 0, 0, 255]);
      node.y = 1000;

      if (!(await renderScene(ctx, backend, node))) {
        return;
      }

      expect(backend.stats.drawCalls).toBe(0);
    } finally {
      node.destroy();
      map.destroy();
      red.destroy();
      blue.destroy();
      backend.destroy();
    }
  });
});

describe('webgpu orthogonal tilemap', () => {
  test('draws overhanging artwork over neighbouring chunks like Tiled, whatever the load order, and keeps it when its cells are culled', async ctx => {
    const backend = await setupBackend();
    const blue = createSolidTexture('#0000ff');
    const red = createSolidRectTexture('#ff0000', 16, 48);
    const green = createSolidRectTexture('#00ff00', 32, 32);
    const { layer, streamIn } = orthogonalOverhangLayer(blue, red, green);
    const node = new TileLayerNode(layer);
    const root = new Container();

    root.addChild(node);

    try {
      streamIn();

      if (!(await renderScene(ctx, backend, root))) {
        return;
      }

      const read = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(read(8, 8), [255, 0, 0, 255]);
      expectPixelNear(read(8, 24), [255, 0, 0, 255]);
      expectPixelNear(read(24, 8), [0, 0, 255, 255]);
      expectPixelNear(read(56, 8), [0, 255, 0, 255]);
      expectPixelNear(read(40, 40), [0, 0, 0, 255]);

      // The tree's cell is now below the canvas; only its overhang is in view.
      root.y = 32;

      if (!(await renderScene(ctx, backend, root))) {
        return;
      }

      const culled = readWebGpuPixels(backend, canvasSize);
      expectPixelNear(culled(8, 40), [255, 0, 0, 255]);
      expectPixelNear(culled(8, 56), [255, 0, 0, 255]);
    } finally {
      root.destroy();
      blue.destroy();
      red.destroy();
      green.destroy();
      backend.destroy();
    }
  });
});
