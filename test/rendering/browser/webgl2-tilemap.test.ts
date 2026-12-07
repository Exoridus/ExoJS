/**
 * WebGL2 tilemap chunk renderer browser tests.
 *
 * Exercises the @codexo/exojs-tilemap renderer end-to-end on a real WebGL2
 * backend: single/multi-tileset rendering, all 8 tile orientations, chunk
 * boundaries, chunk-level culling, layer opacity, and the one-extension Tiled
 * wiring (`extensions: [tiledExtension]` pulls in the renderer transitively).
 *
 * The renderer uses inline GLSL, so no shader-file mocks are required, and the
 * scene only emits TileChunkNode drawables, so no core renderers are wired.
 *
 * Run via:  pnpm test:browser:webgl2
 */

import { TILE_TRANSFORM_IDENTITY, TileLayer, TileLayerNode, TileMap, TileMapNode, TileSet } from '@codexo/exojs/tilemap';
import { page, server } from 'vitest/browser';

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import type { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { readWebGl2Pixel } from './_backendSetup';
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

const canvasSize = 64;

const createBackend = async (
  wire: (backend: WebGl2Backend) => void = wireTilemapRenderers,
  alphaMode: 'opaque' | 'premultiplied' = 'opaque',
): Promise<WebGl2Backend> => {
  const canvas = document.createElement('canvas');

  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const app: Application = {
    canvas,
    options: {
      clearColor: Color.black,
      canvas: { width: canvasSize, height: canvasSize },
      rendering: {
        debug: false,
        alphaMode,
        webglAttributes: {
          antialias: false,
          preserveDrawingBuffer: true,
          stencil: false,
          depth: false,
        },
      },
    },
  } as unknown as Application;

  const backend = new WebGl2Backend(app);

  await backend.initialize();
  wire(backend);

  return backend;
};

const render = (backend: WebGl2Backend, node: RenderNode): void => {
  backend.resetStats();
  backend.clear(Color.black);
  node.render(backend);
  backend.flush();
};

// ── basic rendering ─────────────────────────────────────────────────────

describe('WebGL2 tilemap — single tile', () => {
  test('renders one tile at the node position', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('#ff0000');
    const node = new TileMapNode(singleTileMap(texture));

    try {
      node.setPosition(16, 16); // tile spans screen (16,16)..(32,32)
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 24, 24), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 4, 4), [0, 0, 0, 255]);
      expect(backend.stats.drawCalls).toBeGreaterThan(0);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

describe('WebGL2 tilemap — multiple tilesets', () => {
  test('renders adjacent tiles from two different tileset textures', async () => {
    const backend = await createBackend();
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
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 8, 8), [255, 0, 0, 255]); // first cell red
      expectPixelNear(readWebGl2Pixel(backend, 24, 8), [0, 0, 255, 255]); // second cell blue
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
describe('WebGL2 tilemap — multi-texture batching', () => {
  test('batches alternating atlas runs without changing their painter order', async () => {
    const backend = await createBackend();
    const textures = ['#ff0000', '#0000ff'].map(color => createSolidRectTexture(color, 12, 20));
    const map = orderedTextureRunMap(textures, [0, 1, 0, 1]);
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 12);
      render(backend, node);
      expect(backend.stats.drawCalls).toBe(1);
      expectPixelNear(readWebGl2Pixel(backend, 6, 18), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 18, 18), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 30, 18), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 42, 18), [0, 0, 255, 255]);
    } finally {
      node.destroy();

      for (const texture of textures) {
        texture.destroy();
      }

      backend.destroy();
    }
  });

  test('matches a single-atlas RGBA oracle for actually overlapping translucent A-B-A-B tiles', async () => {
    // The default opaque canvas clamps framebuffer alpha to 255, hiding the overlap contract.
    const backend = await createBackend(wireTilemapRenderers, 'premultiplied');
    const pair = overlappingTextureRunPair(['rgba(255, 0, 0, 0.5)', 'rgba(0, 0, 255, 0.5)'], [0, 1, 0, 1]);
    const optimized = new TileMapNode(pair.optimized);
    const reference = new TileMapNode(pair.reference);
    const sampleY = [8, 20, 32, 44, 56];
    const visualCanvas = backend.context.canvas as HTMLCanvasElement;

    visualCanvas.style.width = '64px';
    visualCanvas.style.height = '64px';
    document.body.appendChild(visualCanvas);

    try {
      optimized.setPosition(24, 12);
      reference.setPosition(24, 12);

      backend.resetStats();
      backend.clear(Color.transparentBlack);
      optimized.render(backend);
      backend.flush();

      const actual = sampleY.map(y => readWebGl2Pixel(backend, 30, y));

      expect(backend.stats.drawCalls).toBe(1);

      backend.resetStats();
      backend.clear(Color.transparentBlack);
      reference.render(backend);
      backend.flush();

      const expected = sampleY.map(y => readWebGl2Pixel(backend, 30, y));

      for (let index = 0; index < sampleY.length; index++) {
        expectPixelNear(actual[index]!, expected[index]!);
      }

      // The later blue tile must be visibly in front at the first overlap.
      // Unlike the original opaque adjacent-row test, alpha is not always 255.
      expect(actual[1]![2]).toBeGreaterThan(actual[1]![0]);
      expect(actual[1]![3]).toBeGreaterThan(actual[0]![3]);
      expect(actual[1]![3]).toBeLessThan(255);

      // CI retains both exact-head canvases as reviewable visual evidence.
      await page.screenshot({
        element: backend.context.canvas as HTMLCanvasElement,
        path: `../../../.workspace/visual-review/current/tile-alpha-reference-webgl2-${server.browser}.png`,
      });
      backend.clear(Color.transparentBlack);
      optimized.render(backend);
      backend.flush();
      await page.screenshot({
        element: backend.context.canvas as HTMLCanvasElement,
        path: `../../../.workspace/visual-review/current/tile-alpha-multitexture-webgl2-${server.browser}.png`,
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

  test('flushes safely on the fifth distinct atlas', async () => {
    const backend = await createBackend();
    const textures = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff'].map(color => createSolidRectTexture(color, 12, 20));
    const map = orderedTextureRunMap(textures, [0, 1, 2, 3, 4]);
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 12);
      render(backend, node);
      expect(backend.stats.drawCalls).toBe(2);
      expectPixelNear(readWebGl2Pixel(backend, 6, 18), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 18, 18), [0, 255, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 30, 18), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 42, 18), [255, 255, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 54, 18), [0, 255, 255, 255]);
    } finally {
      node.destroy();

      for (const texture of textures) {
        texture.destroy();
      }

      backend.destroy();
    }
  });
});

// ── orientation (G-FLIP) ─────────────────────────────────────────────────

describe('WebGL2 tilemap — tile orientation', () => {
  // Quadrant centres on screen for a tile placed at (16,16): corner (cx,cy)
  // maps to screen (cx ? 28 : 20, cy ? 28 : 20).
  const readQuadrants = (backend: WebGl2Backend, texture: Texture, transform = TILE_TRANSFORM_IDENTITY): RgbaTuple[][] => {
    const node = new TileMapNode(singleTileMap(texture, transform));
    node.setPosition(16, 16);
    render(backend, node);
    const read = (cx: number, cy: number): RgbaTuple => readWebGl2Pixel(backend, cx ? 28 : 20, cy ? 28 : 20);
    const result = [
      [read(0, 0), read(0, 1)],
      [read(1, 0), read(1, 1)],
    ];
    node.destroy();

    return result;
  };

  test('all 8 flip/diagonal orientations permute the source quadrants correctly (G-FLIP)', async () => {
    const backend = await createBackend();
    const texture = createQuadrantTexture();

    try {
      // Identity establishes the on-screen source-corner → colour mapping
      // (absorbing any texture flipY), so the assertions stay flipY-agnostic.
      const identity = readQuadrants(backend, texture);

      for (const flipX of [false, true]) {
        for (const flipY of [false, true]) {
          for (const diagonal of [false, true]) {
            const measured = readQuadrants(backend, texture, { flipX, flipY, diagonal });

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

// ── chunk boundary ───────────────────────────────────────────────────────

describe('WebGL2 tilemap — chunk boundary', () => {
  test('renders tiles spanning two chunks with no gap at the seam', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('#ff0000');
    const tileset = makeTileset(texture);
    // chunkWidth 2 → cells (0,1) and (2,3) live in different chunks.
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      width: 4,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      chunkWidth: 2,
      chunkHeight: 2,
      tilesets: [tileset],
    });

    for (let tx = 0; tx < 4; tx++) {
      layer.setTileAt(tx, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    }

    const map = new TileMap({ name: 'm', width: 4, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tileset], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 0);
      render(backend, node);

      // Chunk boundary is at tile x=2 → screen x=32. No seam: both sides red.
      expectPixelNear(readWebGl2Pixel(backend, 24, 8), [255, 0, 0, 255]); // chunk 0
      expectPixelNear(readWebGl2Pixel(backend, 32, 8), [255, 0, 0, 255]); // seam
      expectPixelNear(readWebGl2Pixel(backend, 40, 8), [255, 0, 0, 255]); // chunk 1
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── culling ──────────────────────────────────────────────────────────────

describe('WebGL2 tilemap — chunk culling', () => {
  test('culls off-screen chunks and draws on-screen ones', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('#ff0000');
    const tileset = makeTileset(texture);
    // 8 tiles wide, chunkWidth 2 → 4 chunks at screen x 0,32,64,96.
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
      // Fully off-screen → all 4 chunks culled, nothing drawn.
      node.setPosition(1000, 1000);
      render(backend, node);
      expect(backend.stats.culledNodes).toBeGreaterThan(0);
      expect(backend.stats.drawCalls).toBe(0);
      expectPixelNear(readWebGl2Pixel(backend, 8, 8), [0, 0, 0, 255]);

      // On-screen → chunks at x≥64 are off the 64px canvas and culled, but the
      // visible chunks render.
      node.setPosition(0, 0);
      render(backend, node);
      expect(backend.stats.drawCalls).toBeGreaterThan(0);
      expect(backend.stats.culledNodes).toBeGreaterThan(0); // chunks 2 & 3 off-screen
      expectPixelNear(readWebGl2Pixel(backend, 8, 8), [255, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── layer opacity ────────────────────────────────────────────────────────

describe('WebGL2 tilemap — layer opacity', () => {
  test('applies layer opacity to the rendered tile', async () => {
    const backend = await createBackend();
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
      render(backend, node);

      // White tile at opacity 0.5 over black ≈ mid grey.
      const pixel = readWebGl2Pixel(backend, 24, 24);
      expect(pixel[0]).toBeGreaterThan(96);
      expect(pixel[0]).toBeLessThan(160);
      expect(pixel[1]).toBeGreaterThan(96);
      expect(pixel[2]).toBeGreaterThan(96);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('an invisible layer renders nothing', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('#ff0000');
    const tileset = makeTileset(texture);
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      width: 1,
      height: 1,
      tileWidth: 16,
      tileHeight: 16,
      tilesets: [tileset],
      visible: false,
    });
    layer.setTileAt(0, 0, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    const map = new TileMap({ name: 'm', width: 1, height: 1, tileWidth: 16, tileHeight: 16, tilesets: [tileset], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(16, 16);
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 24, 24), [0, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── capacity overflow ────────────────────────────────────────────────────

describe('WebGL2 tilemap — batch capacity overflow', () => {
  test('renders a single chunk whose tile count exceeds the batch buffer', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('#ff0000', 1);
    const tileset = new TileSet({
      name: 'big',
      texture: new TextureRegion(texture, { x: 0, y: 0, width: 1, height: 1 }),
      tileWidth: 1,
      tileHeight: 1,
      tileCount: 1,
    });
    // One 128×128 chunk → 16384 tiles in a single page, far beyond the 4096
    // instance batch → the renderer must flush in runs without overflowing.
    const layer = new TileLayer({
      id: 1,
      name: 'l',
      width: 128,
      height: 128,
      tileWidth: 1,
      tileHeight: 1,
      chunkWidth: 128,
      chunkHeight: 128,
      tilesets: [tileset],
    });
    layer.fillRect(0, 0, 128, 128, { tileset, localTileId: 0, transform: TILE_TRANSFORM_IDENTITY });
    const map = new TileMap({ name: 'm', width: 128, height: 128, tileWidth: 1, tileHeight: 1, tilesets: [tileset], layers: [layer] });
    const node = new TileMapNode(map);

    try {
      node.setPosition(0, 0);

      expect(() => render(backend, node)).not.toThrow();
      // The visible portion is fully covered - no gaps from the run boundaries.
      expectPixelNear(readWebGl2Pixel(backend, 16, 16), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 48, 48), [255, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

// ── one-extension Tiled wiring (G-TILED-ONE-EXTENSION) ────────────────────

describe('WebGL2 tilemap — one-extension Tiled wiring', () => {
  test('renders with nothing wired: the chunk renderer is created on first draw and survives a context restore', async () => {
    const backend = await createBackend(() => {});
    const texture = createSolidTexture('#ff0000');
    const node = new TileMapNode(singleTileMap(texture));

    try {
      node.setPosition(16, 16);
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 24, 24), [255, 0, 0, 255]);

      const created = [...backend.rendererRegistry.renderers()];

      expect(created).toHaveLength(1);

      // Context events are only delivered reliably to an attached canvas.
      document.body.appendChild(backend.context.canvas as HTMLCanvasElement);

      const lose = backend.context.getExtension('WEBGL_lose_context')!;
      const restored = new Promise<void>(resolve => {
        backend.onContextRestored.once(() => resolve());
      });

      lose.loseContext();
      await restored;
      render(backend, node);

      expect([...backend.rendererRegistry.renderers()]).toEqual(created);
      expectPixelNear(readWebGl2Pixel(backend, 24, 24), [255, 0, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('extensions: [tiledExtension] makes TileMapNode render via the tilemap dependency', async () => {
    const backend = await createBackend(wireViaTiledExtension);
    const texture = createSolidTexture('#00ff00');
    const node = new TileMapNode(singleTileMap(texture));

    try {
      node.setPosition(16, 16);
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 24, 24), [0, 255, 0, 255]);
    } finally {
      node.destroy();
      texture.destroy();
      backend.destroy();
    }
  });
});

describe('webgl2 isometric tilemap', () => {
  test('premultiplies translucent tile artwork across repeated frames', async () => {
    const backend = await createBackend();
    const texture = createSolidTexture('rgba(255, 0, 0, 0.5)');
    const map = isometricOverlapMap(texture, texture);
    const node = new TileMapNode(map);

    try {
      node.y = 16;

      for (let frame = 0; frame < 3; frame++) {
        render(backend, node);
        expectPixelNear(readWebGl2Pixel(backend, 30, 33), [239, 0, 0, 255]);
        expectPixelNear(readWebGl2Pixel(backend, 30, 45), [128, 0, 0, 255]);
      }
    } finally {
      node.destroy();
      map.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('preserves painter order across chunks, edits, and overhang culling', async () => {
    const backend = await createBackend();
    const red = createSolidTexture('#ff0000');
    const blue = createSolidTexture('#0000ff');
    const map = isometricOverlapMap(red, blue);
    const node = new TileMapNode(map);

    try {
      node.y = 16;
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 30, 33), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 22, 29), [0, 0, 255, 255]);
      map.layers[0]!.clearTileAt(3, 3);
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 30, 33), [0, 0, 255, 255]);
      node.y = 68;
      render(backend, node);

      expectPixelNear(readWebGl2Pixel(backend, 32, 62), [255, 0, 0, 255]);
      node.y = 1000;
      render(backend, node);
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

describe('webgl2 orthogonal tilemap', () => {
  test('draws overhanging artwork over neighbouring chunks like Tiled, whatever the load order, and keeps it when its cells are culled', async () => {
    const backend = await createBackend();
    const blue = createSolidTexture('#0000ff');
    const red = createSolidRectTexture('#ff0000', 16, 48);
    const green = createSolidRectTexture('#00ff00', 32, 32);
    const { layer, streamIn } = orthogonalOverhangLayer(blue, red, green);
    const node = new TileLayerNode(layer);
    const root = new Container();

    root.addChild(node);

    try {
      streamIn();
      render(backend, root);

      expectPixelNear(readWebGl2Pixel(backend, 8, 8), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 8, 24), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 24, 8), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 56, 8), [0, 255, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 40, 40), [0, 0, 0, 255]);

      // The tree's cell is now below the canvas; only its overhang is in view.
      root.y = 32;
      render(backend, root);

      expectPixelNear(readWebGl2Pixel(backend, 8, 40), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(backend, 8, 56), [255, 0, 0, 255]);
    } finally {
      root.destroy();
      blue.destroy();
      red.destroy();
      green.destroy();
      backend.destroy();
    }
  });
});
