/**
 * WebGPU single-submit browser tests.
 *
 * Guards the pass-lifecycle contract behind the "submit the frame once instead
 * of once per batch flush" performance fix. The WebGPU backend
 * used to open a fresh command encoder + render pass and call
 * `device.queue.submit()` on EVERY batch flush - i.e. once per draw call. In the
 * `batch-breaking` archetype (many interleaved textures overflowing the
 * batcher's texture slots) that is one GPU submit per batch, and Dawn/D3D12's
 * per-submit cost degrades super-linearly, so the frame time explodes.
 *
 * These tests spy on `device.queue.submit` for a single rendered frame:
 *   1. A single-target sprite scene that forces MANY batch flushes must still
 *      submit the frame exactly ONCE.
 *   2. A render-target switch and a stencil clip must STILL end the pass where
 *      they must - merging those away would silently corrupt rendering - so
 *      those scenes submit more than once AND keep correct pixels.
 *
 * Run via:  pnpm test:browser:webgpu
 */

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { RenderingContext } from '#rendering/RenderingContext';
import type { RenderNode } from '#rendering/RenderNode';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { drawWebGpuEncoded, readWebGpuPixels } from './_backendSetup';
import { wireCoreRenderers } from './_coreRenderers';
import { expectPixelNear, type RgbaTuple } from './_pixels';
import { getBackendDevice } from './webgpu-test-helpers';

const canvasSize = 64;

const makeApp = (canvas: HTMLCanvasElement): Application =>
  ({
    canvas,
    options: {
      canvas: { width: canvasSize, height: canvasSize },
      clearColor: Color.black,
    },
  }) as unknown as Application;

const setupBackend = async (): Promise<WebGpuBackend> => {
  const canvas = document.createElement('canvas');

  canvas.width = canvasSize;
  canvas.height = canvasSize;

  const backend = new WebGpuBackend(makeApp(canvas));

  wireCoreRenderers(backend);
  await backend.initialize();

  return backend;
};

const createSolidTexture = (color: string, size = 8): Texture => {
  const source = document.createElement('canvas');

  source.width = size;
  source.height = size;

  const ctx = source.getContext('2d')!;

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);

  return new Texture(source);
};

// A canvas-backed texture whose pixels can be repainted mid-test. `repaint`
// redraws the source and calls `updateSource()`, which bumps the texture version
// so the backend re-uploads it (via copyExternalImageToTexture) on next sync.
interface MutableTexture {
  readonly texture: Texture;
  repaint(color: string): void;
}

const createMutableTexture = (color: string, size = 8): MutableTexture => {
  const source = document.createElement('canvas');

  source.width = size;
  source.height = size;

  const ctx = source.getContext('2d')!;

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, size, size);

  const texture = new Texture(source);

  return {
    texture,
    repaint: (next: string): void => {
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = next;
      ctx.fillRect(0, 0, size, size);
      texture.updateSource();
    },
  };
};

const isDeviceLoss = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'OperationError' || error.name === 'AbortError');

/** Render `body` inside a validation error scope; returns false on a device-loss skip. */
const renderGuarded = async (ctx: { skip: (reason: string) => void }, backend: WebGpuBackend, body: () => void): Promise<boolean> => {
  const device = getBackendDevice(backend);

  device.pushErrorScope('validation');

  let validationError: GPUError | null;

  try {
    body();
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

/**
 * Count `device.queue.submit` calls for exactly one invocation of `body`.
 * Restores the real method afterwards.
 */
const countSubmits = (backend: WebGpuBackend, body: () => void): number => {
  const queue = getBackendDevice(backend).queue;
  const real = queue.submit.bind(queue);
  let count = 0;

  queue.submit = ((buffers: Iterable<GPUCommandBuffer>): undefined => {
    count++;

    return real(buffers);
  }) as GPUQueue['submit'];

  try {
    body();
  } finally {
    queue.submit = real;
  }

  return count;
};

// Distinct colours built from four channel levels (black skipped), so any two
// distinct palette entries differ by at least 0x55 in some channel - far above
// the probe tolerance. The palette is sized to exceed the sprite batcher's
// MAXIMUM texture-slot tier (32, see resolveSpriteBatchTextureSlots), so a
// scene using the full palette always breaks into >= 2 draw calls regardless
// of the slot count the device was granted (16 base / 32 ceiling).
const channelLevels = ['00', '55', 'aa', 'ff'] as const;

const paletteColor = (index: number): string => {
  // +1 skips black (the clear colour).
  const combo = index + 1;

  return `#${channelLevels[combo % 4]!}${channelLevels[Math.floor(combo / 4) % 4]!}${channelLevels[Math.floor(combo / 16) % 4]!}`;
};

const palette36 = Array.from({ length: 36 }, (_, i) => paletteColor(i));

// `Mesh.colors` takes one packed-RGBA8 u32 per vertex. Building it through a
// byte view keeps the channel order explicit rather than relying on a hand-rolled
// shift expression matching the platform's endianness.
const packRgbaPerVertex = (rgba: RgbaTuple, vertexCount: number): Uint32Array => {
  const bytes = new Uint8Array(vertexCount * 4);

  for (let i = 0; i < vertexCount; i++) {
    bytes.set(rgba, i * 4);
  }

  return new Uint32Array(bytes.buffer);
};

// Parse a `#rrggbb` string to an opaque RGBA tuple (canvas alphaMode 'opaque').
const hexToRgba = (hex: string): RgbaTuple => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
  255,
];

// A non-overlapping grid of solid sprites, one distinct texture each, so a probe
// at a cell centre validates that a given batch drew its OWN instance bytes (a
// broken arena that aliases batches would paint a cell with another batch's data).
const buildGridScene = (textures: readonly Texture[], columns: number, cell: number): Container => {
  const root = new Container();

  for (let i = 0; i < textures.length; i++) {
    const sprite = new Sprite(textures[i]!);

    sprite.setPosition((i % columns) * cell, Math.floor(i / columns) * cell);
    sprite.width = cell;
    sprite.height = cell;
    root.addChild(sprite);
  }

  return root;
};

// A scene that forces a batch break: `corner` at the top-left (0,0) and the
// rest laid out on an in-canvas grid from y=16 down (off-screen sprites would
// be culled and never claim a texture slot). With more distinct textures than
// the batcher's maximum slot tier (32), the batcher flushes a first batch -
// including the corner sprite - into an open pass, which is exactly the
// "earlier draws recorded into a still-open pass" precondition the deferral
// defects hinge on. The (0,0) sprite centre (4,4) is the probe point.
const buildBreakScene = (textures: readonly Texture[], corner: Texture): Container => {
  const root = new Container();
  const cornerSprite = new Sprite(corner);

  cornerSprite.setPosition(0, 0);
  cornerSprite.width = 8;
  cornerSprite.height = 8;
  root.addChild(cornerSprite);

  for (let i = 0; i < textures.length; i++) {
    const sprite = new Sprite(textures[i]!);

    sprite.setPosition((i % 8) * 7, 16 + Math.floor(i / 8) * 7);
    sprite.width = 6;
    sprite.height = 6;
    root.addChild(sprite);
  }

  return root;
};

const renderRoot = (backend: WebGpuBackend, root: RenderNode): void => {
  backend.resetStats();
  backend.clear(Color.black);
  root.render(backend);
  backend.flush();
};

describe('WebGPU single-submit frame', () => {
  test('a multi-batch single-target sprite scene submits the frame exactly once, with correct per-batch pixels', async ctx => {
    const backend = await setupBackend();
    // 36 distinct textures over a 6x6 grid of 10px cells: more unique textures
    // than the batcher's maximum slot tier (32), so the scene splits into at
    // least two batches whatever slot count the device was granted.
    const textures = palette36.map(color => createSolidTexture(color, 16));
    const root = buildGridScene(textures, 6, 10);

    try {
      // Warm up: compile pipelines, upload textures, and let the instance arena
      // grow to hold the whole frame so steady state is reached.
      for (let frame = 0; frame < 3; frame++) {
        if (!(await renderGuarded(ctx, backend, () => renderRoot(backend, root)))) {
          return;
        }
      }

      backend.resetStats();
      backend.clear(Color.black);
      root.render(backend);
      backend.flush();
      const drawCalls = backend.stats.drawCalls;

      // The grid breaks into more than one batch (draw call).
      expect(drawCalls).toBeGreaterThan(1);

      // The measured frame: exactly one GPU submit regardless of draw-call count.
      const submits = countSubmits(backend, () => renderRoot(backend, root));

      expect(submits).toBe(1);

      // Pixel probes at cell centres across the batches. A broken arena where
      // every batch reads the last batch's bytes would still submit once, but
      // these cells would paint the wrong colour/position - so the probes are
      // what actually guard the merge. Cell i centre = (col*10+5, row*10+5).
      // The probes read an encoded copy of the frame: the measured frame above
      // drew into the raw canvas, which holds linear light.
      if (!(await drawWebGpuEncoded(ctx, backend, () => root.render(backend)))) {
        return;
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      const probeCell = (index: number): void => {
        expectPixelNear(readPixel((index % 6) * 10 + 5, Math.floor(index / 6) * 10 + 5), hexToRgba(palette36[index]!));
      };

      // First batch (early slots), a slot past the legacy 8-slot ceiling, one
      // deep into the granted tier, and the tail cells of the LAST batch:
      probeCell(0);
      probeCell(3);
      probeCell(10);
      probeCell(20);
      probeCell(33);
      probeCell(35);
    } finally {
      root.destroy();
      textures.forEach(texture => texture.destroy());
      backend.destroy();
    }
  });

  test('a sprite/mesh/sprite frame merges both renderers into ONE pass and ONE submit', async ctx => {
    const backend = await setupBackend();
    // Two sprites on the top row and one mesh on the bottom row, rendered
    // sprite -> mesh -> sprite so the backend switches renderers twice. A
    // renderer switch used to end (submit) the pass, and the mesh renderer
    // additionally ended its own at the tail of every flush - so this frame cost
    // a pass plus a submit per alternation, and the sprite flush after the mesh
    // had to open a fresh pass. Both renderers write into the SHARED transform
    // storage and share the texture cache, which is why merging them needs the
    // coordinator-side `passHasDraws` knowledge rather than each renderer's own
    // cursor.
    //
    const cell = 16;
    const columns = [0, 24, 48];
    const spriteColors = ['#ff0000', '#00ff00'];
    const meshColor: RgbaTuple = [255, 255, 0, 255];
    const spriteTextures = spriteColors.map(color => createSolidTexture(color, 8));
    const sprites = spriteTextures.map((texture, i) => {
      const sprite = new Sprite(texture);

      sprite.setPosition(columns[i]!, 0);
      sprite.width = cell;
      sprite.height = cell;

      return sprite;
    });
    // The mesh carries its colour in the vertex stream and samples the 1x1 white
    // texture, so no extra texture bindings are involved.
    const meshX = columns[2]!;
    const meshY = 24;
    const mesh = new Mesh({
      vertices: new Float32Array([
        meshX,
        meshY,
        meshX + cell,
        meshY,
        meshX + cell,
        meshY + cell,
        meshX,
        meshY,
        meshX + cell,
        meshY + cell,
        meshX,
        meshY + cell,
      ]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]),
      colors: packRgbaPerVertex(meshColor, 6),
    });

    const renderInterleaved = (): void => {
      backend.resetStats();
      backend.clear(Color.black);

      sprites[0]!.render(backend);
      mesh.render(backend);
      sprites[1]!.render(backend);

      backend.flush();
    };

    try {
      for (let frame = 0; frame < 3; frame++) {
        if (!(await renderGuarded(ctx, backend, renderInterleaved))) {
          return;
        }
      }

      const submits = countSubmits(backend, renderInterleaved);

      expect(backend.stats.drawCalls).toBe(3);
      expect(backend.stats.renderPasses).toBe(1);
      expect(submits).toBe(1);

      // Pixels are what actually guard the merge: a pass that keeps all three
      // draws but lets one renderer's buffer write land under the other's
      // recorded draws would still submit once, and paint the wrong cells.
      const readPixel = readWebGpuPixels(backend, canvasSize);

      expectPixelNear(readPixel(columns[0]! + 8, 8), hexToRgba(spriteColors[0]!));
      expectPixelNear(readPixel(columns[1]! + 8, 8), hexToRgba(spriteColors[1]!));
      expectPixelNear(readPixel(meshX + 8, meshY + 8), meshColor);
    } finally {
      mesh.destroy();
      sprites.forEach(sprite => sprite.destroy());
      spriteTextures.forEach(texture => texture.destroy());
      backend.destroy();
    }
  });

  test('a frame ending on a mesh costs no extra pass/submit consuming the following clear', async ctx => {
    const backend = await setupBackend();
    // Sprite first, mesh last, every frame: `_setActiveRenderer` flushes the
    // PREVIOUS frame's still-active renderer (the mesh, now holding zero draw
    // calls) the instant this frame's first sprite draw switches away from it.
    // That flush used to open an empty pass purely to consume the pending
    // clear and close it immediately, even though the sprite flush right
    // after would have consumed the SAME open pass - costing an extra pass
    // and submit on every frame that ends on a mesh. Measuring a *steady-state*
    // repetition of this exact frame (not just its first run) is what exposes
    // the defect: it only fires once the previous frame really did end on the
    // mesh renderer.
    const cell = 12;
    const spriteColor = '#ff0000';
    const meshColor: RgbaTuple = [255, 255, 0, 255];
    const spriteTexture = createSolidTexture(spriteColor, 8);
    const sprite = new Sprite(spriteTexture);

    sprite.setPosition(0, 0);
    sprite.width = cell;
    sprite.height = cell;

    const meshX = 24;
    const meshY = 24;
    const mesh = new Mesh({
      vertices: new Float32Array([
        meshX,
        meshY,
        meshX + cell,
        meshY,
        meshX + cell,
        meshY + cell,
        meshX,
        meshY,
        meshX + cell,
        meshY + cell,
        meshX,
        meshY + cell,
      ]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]),
      colors: packRgbaPerVertex(meshColor, 6),
    });

    const renderFrameEndingOnMesh = (): void => {
      backend.resetStats();
      backend.clear(Color.black);
      sprite.render(backend);
      mesh.render(backend);
      backend.flush();
    };

    try {
      // Warm up in the SAME shape as the measured frame so `_renderer` already
      // points at the mesh renderer (from the previous iteration's tail) by
      // the time the measured call's first sprite draw runs.
      for (let frame = 0; frame < 3; frame++) {
        if (!(await renderGuarded(ctx, backend, renderFrameEndingOnMesh))) {
          return;
        }
      }

      const submits = countSubmits(backend, renderFrameEndingOnMesh);

      expect(backend.stats.drawCalls).toBe(2);
      expect(backend.stats.renderPasses).toBe(1);
      expect(submits).toBe(1);

      const readPixel = readWebGpuPixels(backend, canvasSize);

      expectPixelNear(readPixel(4, 4), hexToRgba(spriteColor));
      expectPixelNear(readPixel(meshX + 4, meshY + 4), meshColor);
    } finally {
      mesh.destroy();
      sprite.destroy();
      spriteTexture.destroy();
      backend.destroy();
    }
  });

  test('automatic Graphics packs share a pass across sprite flushes and survive source clear', async ctx => {
    const backend = await setupBackend();
    const texture = createSolidTexture('#0000ff');
    const first = new Graphics();
    const second = new Graphics();

    first.fillColor = Color.red;
    first.drawCircle(8, 16, 6).drawCircle(24, 16, 6);
    second.fillColor = Color.green;
    second.drawCircle(40, 16, 6).drawCircle(56, 16, 6);
    const between = new Sprite(texture).setPosition(20, 12);
    const trailing = new Sprite(texture).setPosition(0, 0);

    const draw = (clearSource = false): void => {
      first.render(backend);
      between.render(backend);

      if (clearSource) {
        first.clear();
      }

      second.render(backend);
      trailing.render(backend);
    };

    try {
      // Initial buffer growth is a valid pass boundary.
      for (let frame = 0; frame < 3; frame++) {
        if (!(await drawWebGpuEncoded(ctx, backend, draw))) {
          return;
        }
      }

      if (!(await drawWebGpuEncoded(ctx, backend, () => draw(true)))) {
        return;
      }

      const pixel = readWebGpuPixels(backend, canvasSize);

      expectPixelNear(pixel(8, 16), [255, 0, 0, 255]);
      expectPixelNear(pixel(24, 16), [0, 0, 255, 255]);
      expectPixelNear(pixel(40, 16), [0, 255, 0, 255]);
      expectPixelNear(pixel(56, 16), [0, 255, 0, 255]);
      expect(backend.stats.drawCalls).toBe(4);
      expect(backend.stats.renderPasses).toBe(1);
    } finally {
      first.destroy();
      second.destroy();
      between.destroy();
      trailing.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('many sprite/mesh alternations still cost ONE pass and ONE submit, with per-flush mesh pixels correct', async ctx => {
    const backend = await setupBackend();
    // Each alternation switches the active renderer, so this frame contains N
    // separate mesh flushes. The mesh renderer used to rewrite its vertex /
    // index / uniform buffers from offset 0 on every flush, so flush k+1's
    // writes would land under the draws flush k had already recorded into the
    // open pass - which forced each flush to end (submit) that pass first. Cost
    // was one pass and one submit PER FLUSH, i.e. linear in the alternation
    // count. The flush path now appends at pass-scoped cursors instead, so the
    // whole frame collapses to one pass again.
    //
    // Distinct colours AND distinct positions per mesh are what makes an
    // aliasing regression visible: a flush whose bytes were overwritten by a
    // later one paints the later mesh's colour, at the later mesh's coordinates
    // - leaving its own cell at the black clear.
    const alternations = 6;
    const cell = 8;
    const spriteRow = 0;
    const meshRow = 32;
    const meshColors: RgbaTuple[] = Array.from({ length: alternations }, (_, i) => hexToRgba(paletteColor(i)));
    const texture = createSolidTexture('#ffffff', 8);
    const sprites: Sprite[] = [];
    const meshes: Mesh[] = [];

    for (let i = 0; i < alternations; i++) {
      const sprite = new Sprite(texture);
      const x = i * 10;

      sprite.setPosition(x, spriteRow);
      sprite.width = cell;
      sprite.height = cell;
      sprites.push(sprite);

      meshes.push(
        new Mesh({
          vertices: new Float32Array([
            x,
            meshRow,
            x + cell,
            meshRow,
            x + cell,
            meshRow + cell,
            x,
            meshRow,
            x + cell,
            meshRow + cell,
            x,
            meshRow + cell,
          ]),
          uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]),
          colors: packRgbaPerVertex(meshColors[i]!, 6),
        }),
      );
    }

    // Closing on a sprite keeps the frame boundary out of the measurement: with
    // a mesh last, the NEXT frame's pending clear is consumed by the mesh
    // renderer's empty-clear pass (it holds no draw calls at that point), which
    // adds a pass unrelated to what this test measures.
    const trailingSprite = new Sprite(texture);

    trailingSprite.setPosition(alternations * 10, spriteRow);
    trailingSprite.width = cell;
    trailingSprite.height = cell;

    const renderAlternatingBody = (): void => {
      for (let i = 0; i < alternations; i++) {
        sprites[i]!.render(backend);
        meshes[i]!.render(backend);
      }

      trailingSprite.render(backend);
    };

    const renderAlternating = (): void => {
      backend.resetStats();
      backend.clear(Color.black);
      renderAlternatingBody();
      backend.flush();
    };

    try {
      // Warm up so pipelines are compiled and the shared buffers have ratcheted
      // up to the frame's total: a capacity growth legitimately splits the pass,
      // and sizing to the post-split flush would peg them at one flush forever.
      for (let frame = 0; frame < 3; frame++) {
        if (!(await renderGuarded(ctx, backend, renderAlternating))) {
          return;
        }
      }

      const submits = countSubmits(backend, renderAlternating);

      // One draw call per sprite flush and per mesh flush, plus the trailing sprite.
      expect(backend.stats.drawCalls).toBe(alternations * 2 + 1);
      expect(backend.stats.renderPasses).toBe(1);
      expect(submits).toBe(1);

      if (!(await drawWebGpuEncoded(ctx, backend, renderAlternatingBody))) {
        return;
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      for (let i = 0; i < alternations; i++) {
        expectPixelNear(readPixel(i * 10 + 4, meshRow + 4), meshColors[i]!);
      }
    } finally {
      meshes.forEach(mesh => mesh.destroy());
      sprites.forEach(sprite => sprite.destroy());
      trailingSprite.destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  test('a render-target switch still ends the pass (more than one submit) and keeps pixels correct', async ctx => {
    const backend = await setupBackend();
    const context = new RenderingContext(backend);
    const offscreen = new RenderTexture(32, 32);
    const green = createSolidTexture('#00ff00', 8);
    const source = new Sprite(green);
    const rtRoot = new Container();
    const rtSprite = new Sprite(offscreen);

    source.setPosition(0, 0);
    source.width = 32;
    source.height = 32;
    rtSprite.setPosition(0, 0);
    rtSprite.width = 32;
    rtSprite.height = 32;
    rtRoot.addChild(rtSprite);

    const renderCrossTarget = (): void => {
      backend.resetStats();
      backend.clear(Color.black);
      context.renderTo(source, { target: offscreen, view: offscreen.view, clear: Color.transparentBlack });
      rtRoot.render(backend);
      backend.flush();
    };

    try {
      for (let frame = 0; frame < 2; frame++) {
        if (!(await renderGuarded(ctx, backend, renderCrossTarget))) {
          return;
        }
      }

      const submits = countSubmits(backend, renderCrossTarget);

      // The offscreen target and the root target are distinct color
      // attachments: the pass MUST end at the target switch, so a merged frame
      // that collapsed this to one submit would be a correctness bug.
      expect(submits).toBeGreaterThan(1);

      const readPixel = readWebGpuPixels(backend, canvasSize);

      expectPixelNear(readPixel(16, 16), [0, 255, 0, 255]);
    } finally {
      rtRoot.destroy();
      green.destroy();
      offscreen.destroy();
      backend.destroy();
    }
  });

  test.for(['Texture', 'RenderTexture'] as const)('destroying a sampled %s drains pending draws before releasing it', async (kind, ctx) => {
    const backend = await setupBackend();
    const device = getBackendDevice(backend);
    const context = new RenderingContext(backend);
    const sourceTexture = createSolidTexture('#ff0000');
    const source = new Sprite(sourceTexture);
    const sampled = kind === 'Texture' ? sourceTexture : new RenderTexture(8, 8);
    const breakTextures = palette36.map(color => createSolidTexture(color));
    const root = buildGridScene(breakTextures, 8, 6);
    const first = new Sprite(sampled).setPosition(0, 52);
    const last = new Sprite(sampled).setPosition(16, 52);

    root.addChildAt(first, 0);
    root.addChild(last);

    try {
      if (sampled instanceof RenderTexture) {
        if (
          !(await renderGuarded(ctx, backend, () => {
            context.renderTo(source, { target: sampled, view: sampled.view, clear: Color.transparentBlack });
            backend.flush();
          }))
        ) {
          return;
        }
      }

      // Warm both GPU residency and batch capacity before testing disposal.
      for (let frame = 0; frame < 2; frame++) {
        if (!(await drawWebGpuEncoded(ctx, backend, () => root.render(backend)))) {
          return;
        }
      }

      if (
        !(await drawWebGpuEncoded(ctx, backend, () => {
          root.render(backend);
          expect(backend.passCoordinator.hasActivePass).toBe(true);
          const recordedDraws = backend.stats.drawCalls;

          expect(recordedDraws).toBeGreaterThan(0);
          // The first sprite is recorded; the last still waits in the batch.
          sampled.destroy();
          expect(backend.stats.drawCalls).toBeGreaterThan(recordedDraws);
        }))
      ) {
        return;
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      expectPixelNear(readPixel(4, 56), [255, 0, 0, 255]);
      expectPixelNear(readPixel(20, 56), [255, 0, 0, 255]);
      expect(sampled.destroyed).toBe(true);
      expect(() => backend.getTextureBinding(sampled)).toThrow(/destroyed texture/i);
    } finally {
      root.destroy();
      source.destroy();
      context.destroy();

      try {
        backend.destroy();
      } finally {
        // A failing disposal can also make backend teardown throw while flushing.
        device.destroy();
      }

      sampled.destroy();
      sourceTexture.destroy();
      breakTextures.forEach(texture => texture.destroy());
    }
  });

  test('a stencil clip still ends the pass (more than one submit) and clips pixels correctly', async ctx => {
    const backend = await setupBackend();
    const texture = createSolidTexture('#ff0000', 8);
    const root = new Container();
    const clipped = new Container();
    const sprite = new Sprite(texture);

    sprite.setPosition(0, 0);
    sprite.width = 48;
    sprite.height = 48;
    // Right triangle covering the lower-left half: (0,0)->(48,0)->(0,48).
    clipped.clip = true;
    clipped.clipShape = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 48, 0, 0, 48]),
      stride: 8,
    });
    clipped.addChild(sprite);
    root.addChild(clipped);

    try {
      for (let frame = 0; frame < 2; frame++) {
        if (!(await renderGuarded(ctx, backend, () => renderRoot(backend, root)))) {
          return;
        }
      }

      const submits = countSubmits(backend, () => renderRoot(backend, root));

      // A geometric stencil clip is a real pass barrier (stencil-write passes +
      // the clipped content pass): it cannot collapse into a single submit.
      expect(submits).toBeGreaterThan(1);

      const readPixel = readWebGpuPixels(backend, canvasSize);

      // Inside the triangle (x + y << 48): red survives.
      expectPixelNear(readPixel(6, 6), [255, 0, 0, 255]);
      // Outside the triangle (x + y >> 48): clipped to the black clear.
      expectPixelNear(readPixel(44, 44), [0, 0, 0, 255]);
    } finally {
      root.destroy();
      (clipped.clipShape as Geometry).destroy();
      texture.destroy();
      backend.destroy();
    }
  });

  // Defect 1 - `reserve()` in the second render's `_beginDrawPlan` grows (frees)
  // the shared transform-storage buffer while the FIRST render's pass is still
  // open and bound to it. Pre-fix the freed buffer invalidated the whole merged
  // command buffer at submit, silently dropping every batch since the last
  // boundary. The fix ends the open pass before the growth.
  test('two render() calls in one frame — first batch-breaks, second grows transform storage — keep both plans, no validation error', async ctx => {
    const backend = await setupBackend();
    const breakTextures = palette36.slice(1).map(color => createSolidTexture(color, 8));
    const cornerTexture = createSolidTexture(palette36[0]!, 8);
    const fillTexture = createSolidTexture('#00ff80', 16);
    const planOne = buildBreakScene(breakTextures, cornerTexture);

    // The second plan is many same-texture sprites stacked at one spot: it adds a
    // lot of transform-storage rows (forcing growth) without a batch break.
    const buildPlanTwo = (count: number): Container => {
      const root = new Container();

      for (let i = 0; i < count; i++) {
        const sprite = new Sprite(fillTexture);

        sprite.setPosition(32, 32);
        sprite.width = 16;
        sprite.height = 16;
        root.addChild(sprite);
      }

      return root;
    };

    const renderFrameBody = (planTwo: Container): void => {
      planOne.render(backend); // 36 distinct textures (> max slot tier) → batch break → pass open
      planTwo.render(backend); // reserve() grows the storage while that pass is open
    };

    const renderFrame = (planTwoCount: number): void => {
      const planTwo = buildPlanTwo(planTwoCount);

      backend.resetStats();
      backend.clear(Color.black);
      renderFrameBody(planTwo);
      backend.flush();
      planTwo.destroy();
    };

    try {
      // Warm up with a SMALL second plan so pipelines/textures are ready but the
      // storage capacity stays small; the measured frame's large plan then forces
      // the growth-while-a-pass-is-open path.
      for (let frame = 0; frame < 2; frame++) {
        if (!(await renderGuarded(ctx, backend, () => renderFrame(6)))) {
          return;
        }
      }

      // renderGuarded asserts no validation error was raised - pre-fix the freed
      // storage buffer trips exactly that.
      if (!(await renderGuarded(ctx, backend, () => renderFrame(200)))) {
        return;
      }

      const encodedPlanTwo = buildPlanTwo(200);

      try {
        if (!(await drawWebGpuEncoded(ctx, backend, () => renderFrameBody(encodedPlanTwo)))) {
          return;
        }
      } finally {
        encodedPlanTwo.destroy();
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      // First plan's corner sprite survived (its batch was not dropped):
      expectPixelNear(readPixel(4, 4), hexToRgba(palette36[0]!));
      // Second plan's fill is present:
      expectPixelNear(readPixel(40, 40), hexToRgba('#00ff80'));
    } finally {
      planOne.destroy();
      breakTextures.forEach(texture => texture.destroy());
      cornerTexture.destroy();
      fillTexture.destroy();
      backend.destroy();
    }
  });

  // Defect 2 - a mid-frame `clear()` while a pass is open only set a pending flag
  // that the next `acquirePass` never consumed, so the clear silently deferred
  // (surviving this frame, detonating at the next pass open). The fix ends the
  // open pass so the clear applies at the point it was requested.
  test('a mid-frame clear() applies where requested: it wipes prior content and keeps later content', async ctx => {
    const backend = await setupBackend();
    const breakTextures = palette36.slice(1).map(color => createSolidTexture(color, 8));
    const cornerTexture = createSolidTexture(palette36[0]!, 8);
    const greenTexture = createSolidTexture('#00ff00', 16);
    const planOne = buildBreakScene(breakTextures, cornerTexture);
    const laterRoot = new Container();
    const laterSprite = new Sprite(greenTexture);

    laterSprite.setPosition(32, 32);
    laterSprite.width = 16;
    laterSprite.height = 16;
    laterRoot.addChild(laterSprite);

    const renderFrame = (): void => {
      backend.resetStats();
      backend.clear(Color.black); // frame-initial clear (no pass open yet)
      planOne.render(backend); // batch break → batch recorded in an open pass
      backend.clear(Color.black); // MID-FRAME clear — must wipe planOne's content
      laterRoot.render(backend); // drawn AFTER the clear — must survive
      backend.flush();
    };

    try {
      for (let frame = 0; frame < 2; frame++) {
        if (!(await renderGuarded(ctx, backend, renderFrame))) {
          return;
        }
      }

      if (!(await renderGuarded(ctx, backend, renderFrame))) {
        return;
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      // planOne's corner sprite was wiped by the mid-frame clear → black.
      expectPixelNear(readPixel(4, 4), [0, 0, 0, 255]);
      // Content drawn after the clear survives.
      expectPixelNear(readPixel(40, 40), hexToRgba('#00ff00'));
    } finally {
      planOne.destroy();
      laterRoot.destroy();
      breakTextures.forEach(texture => texture.destroy());
      cornerTexture.destroy();
      greenTexture.destroy();
      backend.destroy();
    }
  });

  // Defect 3 - a texture re-uploaded between two same-frame render() calls lands
  // on the queue timeline before the deferred submit, so the earlier render's
  // draws (recorded into the still-open pass) would sample the NEW content. The
  // fix ends the pass before the re-upload, so the earlier draw keeps the OLD
  // content and only the later draw sees the new content.
  test('a texture updated between two same-frame renders: the earlier draw keeps the OLD content', async ctx => {
    const backend = await setupBackend();
    const breakTextures = palette36.slice(1).map(color => createSolidTexture(color, 8));
    const mutable = createMutableTexture('#ff0000', 8);
    const planOne = buildBreakScene(breakTextures, mutable.texture);
    const laterRoot = new Container();
    const laterSprite = new Sprite(mutable.texture);

    laterSprite.setPosition(32, 32);
    laterSprite.width = 8;
    laterSprite.height = 8;
    laterRoot.addChild(laterSprite);

    const renderFrame = (secondColor: string): void => {
      backend.resetStats();
      backend.clear(Color.black);
      planOne.render(backend); // corner sprite (the mutable texture) → recorded in an open pass
      mutable.repaint(secondColor); // bump the texture version BETWEEN the two renders
      laterRoot.render(backend); // references the mutable texture → triggers its re-upload
      backend.flush();
    };

    try {
      // Warm up with a stable colour (still red after repaint) so pipelines and
      // textures are ready and the storage capacity is large enough that the
      // Defect-1 growth guard does NOT fire on the measured frame - isolating the
      // texture-mutation split.
      for (let frame = 0; frame < 2; frame++) {
        if (!(await renderGuarded(ctx, backend, () => renderFrame('#ff0000')))) {
          return;
        }
      }

      // Measured frame: the corner is drawn while the texture is red, then the
      // texture is repainted green before the second render.
      if (!(await renderGuarded(ctx, backend, () => renderFrame('#00ff00')))) {
        return;
      }

      const readPixel = readWebGpuPixels(backend, canvasSize);

      // Earlier draw (first render, open pass) keeps the OLD (red) content.
      expectPixelNear(readPixel(4, 4), [255, 0, 0, 255]);
      // Later draw (second render) shows the NEW (green) content.
      expectPixelNear(readPixel(36, 36), [0, 255, 0, 255]);
    } finally {
      planOne.destroy();
      laterRoot.destroy();
      breakTextures.forEach(texture => texture.destroy());
      mutable.texture.destroy();
      backend.destroy();
    }
  });
});
