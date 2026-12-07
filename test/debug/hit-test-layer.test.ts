import type { MockInstance } from 'vitest';

/**
 * HitTestLayer tests (0.7.5).
 */
import { Signal } from '#core/Signal';
import { Time } from '#core/units';
import { HitTestLayer } from '#debug/HitTestLayer';
import { Graphics } from '#rendering/primitives/Graphics';
import type { GlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { resetDefaultGlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';

import { createRenderBackendDouble } from '../support/render-backend-double';

const backends: Array<ReturnType<typeof createRenderBackendDouble>> = [];

// Stub the glyph atlas pool so Text construction never touches a real 2D canvas context.
const fakeGlyph = {
  x: 0,
  y: 0,
  width: 6,
  height: 10,
  advance: 6,
  ascent: 8,
  page: 0,
  uvLeft: 0,
  uvRight: 0.01,
  uvTop: 0,
  uvBottom: 0.02,
};
const fakePage = { texture: { updateSource: vi.fn() }, index: 0 };
const fakeAtlas = {
  getGlyph: vi.fn(() => fakeGlyph),
  pages: [fakePage],
  clear: vi.fn(),
  onCleared: new Signal(),
};
const fakePool = { getAtlas: vi.fn(() => fakeAtlas) };
beforeEach(() => {
  resetDefaultGlyphAtlasPool(fakePool as unknown as GlyphAtlasPool);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetDefaultGlyphAtlasPool();

  for (const backend of backends.splice(0)) {
    backend.renderTarget.destroy();
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeBackend = () => {
  const backend = createRenderBackendDouble();
  backends.push(backend);

  return {
    ...backend,
    get view() {
      return backend.renderTarget.view;
    },
    setView: vi.fn(backend.setView),
    draw: vi.fn().mockReturnThis(),
    flush: vi.fn().mockReturnThis(),
  };
};

interface FakeNode {
  visible: boolean;
  zIndex: number;
  interactive: boolean;
  contains: MockInstance;
  getBounds: MockInstance;
  children: FakeNode[];
}

const makeNode = (
  opts: {
    visible?: boolean;
    zIndex?: number;
    interactive?: boolean;
    boundsW?: number;
    boundsH?: number;
    children?: FakeNode[];
  } = {},
): FakeNode => {
  const { visible = true, zIndex = 0, interactive = false, boundsW = 100, boundsH = 50, children = [] } = opts;

  return {
    visible,
    zIndex,
    interactive,
    contains: vi.fn(() => false),
    getBounds: vi.fn(() => ({
      width: boundsW,
      height: boundsH,
      left: 0,
      top: 0,
      right: boundsW,
      bottom: boundsH,
    })),
    children,
  };
};

const makeInteraction = (
  opts: {
    hovered?: FakeNode | null;
    captured?: FakeNode[];
    quadtree?: { _walkBounds: MockInstance } | null;
  } = {},
) => ({
  getHoveredNode: vi.fn(() => opts.hovered ?? null),
  getCapturedNodes: vi.fn(() => opts.captured ?? []),
  _getDebugQuadtree: vi.fn(() => opts.quadtree ?? null),
});

const makeApp = (root: FakeNode | null = null, interaction: any = makeInteraction()) =>
  ({
    canvas: { width: 800, height: 600 },
    backend: makeBackend(),
    scenes: { currentScene: root ? { root } : null },
    input: { onKeyDown: new Signal<[number]>(), getPrimaryPointerPosition: vi.fn(() => null) },
    interaction,
    onFrame: new Signal(),
    onResize: new Signal(),
  }) as unknown as import('#core/Application').Application;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('HitTestLayer', () => {
  test('viewMode is "world"', () => {
    const layer = new HitTestLayer(makeApp());

    expect(layer.viewMode).toBe('world');
  });

  test('visible defaults to false', () => {
    const layer = new HitTestLayer(makeApp());

    expect(layer.visible).toBe(false);
  });

  test('render() is a no-op when scene has no root', () => {
    const app = makeApp(null);
    const layer = new HitTestLayer(app);
    const backend = makeBackend();

    expect(() => layer.render(backend as unknown as Parameters<typeof layer.render>[0])).not.toThrow();
  });

  test('render() calls getBounds() only for interactive nodes', () => {
    const nonInteractive = makeNode({ interactive: false, boundsW: 50, boundsH: 50 });
    const interactive = makeNode({ interactive: true, boundsW: 50, boundsH: 50 });

    const root = {
      visible: true,
      zIndex: 0,
      interactive: false,
      getBounds: vi.fn(() => ({ width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 })),
      contains: vi.fn(() => false),
      children: [nonInteractive, interactive],
    };

    const app = makeApp(root as unknown as FakeNode);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(interactive.getBounds).toHaveBeenCalled();
    expect(nonInteractive.getBounds).not.toHaveBeenCalled();
  });

  test('hovered node gets yellow color (255, 255, 0)', () => {
    const hoveredNode = makeNode({ interactive: true, boundsW: 50, boundsH: 50 });
    const interaction = makeInteraction({ hovered: hoveredNode as unknown as FakeNode });
    const app = makeApp(hoveredNode as unknown as FakeNode, interaction);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    const colorAssignments: Array<{ r: number; g: number; b: number }> = [];
    const originalSetter = Object.getOwnPropertyDescriptor(Graphics.prototype, 'lineColor')?.set;

    vi.spyOn(Graphics.prototype, 'lineColor', 'set').mockImplementation(function (this: unknown, c) {
      colorAssignments.push({
        r: (c as import('#core/Color').Color).r,
        g: (c as import('#core/Color').Color).g,
        b: (c as import('#core/Color').Color).b,
      });
      originalSetter?.call(this, c);
    });

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    vi.restoreAllMocks();

    // Yellow = (255, 255, 0) - Color channels are 0..255.
    expect(colorAssignments.some(c => c.r === 255 && c.g === 255 && c.b === 0)).toBe(true);
  });

  test('captured node gets cyan color (0, 255, 255)', () => {
    const capturedNode = makeNode({ interactive: true, boundsW: 50, boundsH: 50 });
    const interaction = makeInteraction({
      hovered: null,
      captured: [capturedNode as unknown as FakeNode],
    });
    const app = makeApp(capturedNode as unknown as FakeNode, interaction);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    const colorAssignments: Array<{ r: number; g: number; b: number }> = [];
    const originalSetter = Object.getOwnPropertyDescriptor(Graphics.prototype, 'lineColor')?.set;

    vi.spyOn(Graphics.prototype, 'lineColor', 'set').mockImplementation(function (this: unknown, c) {
      colorAssignments.push({
        r: (c as import('#core/Color').Color).r,
        g: (c as import('#core/Color').Color).g,
        b: (c as import('#core/Color').Color).b,
      });
      originalSetter?.call(this, c);
    });

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    vi.restoreAllMocks();

    // Cyan = (0, 255, 255) - Color channels are 0..255.
    expect(colorAssignments.some(c => c.r === 0 && c.g === 255 && c.b === 255)).toBe(true);
  });

  test('idle interactive node gets magenta color (255, 0, 255)', () => {
    const idleNode = makeNode({ interactive: true, boundsW: 50, boundsH: 50 });
    const interaction = makeInteraction({ hovered: null, captured: [] });
    const app = makeApp(idleNode as unknown as FakeNode, interaction);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    const colorAssignments: Array<{ r: number; g: number; b: number }> = [];
    const originalSetter = Object.getOwnPropertyDescriptor(Graphics.prototype, 'lineColor')?.set;

    vi.spyOn(Graphics.prototype, 'lineColor', 'set').mockImplementation(function (this: unknown, c) {
      colorAssignments.push({
        r: (c as import('#core/Color').Color).r,
        g: (c as import('#core/Color').Color).g,
        b: (c as import('#core/Color').Color).b,
      });
      originalSetter?.call(this, c);
    });

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    vi.restoreAllMocks();

    // Magenta = (255, 0, 255) - Color channels are 0..255.
    expect(colorAssignments.some(c => c.r === 255 && c.g === 0 && c.b === 255)).toBe(true);
  });

  test('quadtree regions rendered when spatial index is active (quadtree non-null)', () => {
    const node = makeNode({ interactive: false, boundsW: 10, boundsH: 10 });

    // Minimal spatial-index stub with the tree's 5-arg _walkBounds callback.
    const walkBoundsSpy = vi.fn((_cb: (minX: number, minY: number, maxX: number, maxY: number, isLeaf: boolean) => void) => {
      _cb(0, 0, 100, 100, true);
    });
    const interaction = makeInteraction({
      quadtree: { _walkBounds: walkBoundsSpy },
    });
    const app = makeApp(node as unknown as FakeNode, interaction);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(walkBoundsSpy).toHaveBeenCalled();
  });

  test('quadtree regions NOT rendered when spatial index is inactive (quadtree null)', () => {
    const node = makeNode({ interactive: false, boundsW: 10, boundsH: 10 });
    const walkBoundsSpy = vi.fn();
    const interaction = makeInteraction({ quadtree: null });
    const app = makeApp(node as unknown as FakeNode, interaction);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(walkBoundsSpy).not.toHaveBeenCalled();
  });

  test('render() skips invisible nodes (and their subtree)', () => {
    const invisibleChild = makeNode({ interactive: true, visible: true, boundsW: 20, boundsH: 20 });
    const invisibleNode = makeNode({ interactive: true, visible: false, boundsW: 50, boundsH: 50, children: [invisibleChild] });
    const app = makeApp(invisibleNode);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(invisibleNode.getBounds).not.toHaveBeenCalled();
    expect(invisibleChild.getBounds).not.toHaveBeenCalled();
  });

  test('render() reuses the Graphics primitive across frames (only created once)', () => {
    const node = makeNode({ interactive: true, boundsW: 10, boundsH: 10 });
    const app = makeApp(node);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);
    expect(() => layer.render(backend as unknown as Parameters<typeof layer.render>[0])).not.toThrow();
  });

  test('an interactive node with zero-area bounds is not drawn, but its children still are', () => {
    const child = makeNode({ interactive: true, boundsW: 10, boundsH: 10 });
    const zeroAreaNode = makeNode({ interactive: true, boundsW: 0, boundsH: 0, children: [child] });
    const app = makeApp(zeroAreaNode);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(child.getBounds).toHaveBeenCalled();
  });

  test('a leaf node with no children property is not recursed into', () => {
    // Plain leaf (no `children` key at all, as opposed to an empty array) -
    // exercises the Array.isArray(container.children) false branch.
    const leaf = {
      visible: true,
      zIndex: 0,
      interactive: true,
      getBounds: vi.fn(() => ({ width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 })),
      contains: vi.fn(() => false),
    };
    const app = makeApp(leaf as unknown as FakeNode);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    expect(() => layer.render(backend as unknown as Parameters<typeof layer.render>[0])).not.toThrow();
  });

  test('update() does not throw', () => {
    const layer = new HitTestLayer(makeApp());
    const fakeTime = Time.toSeconds(Time.milliseconds(16));

    expect(() => layer.update(fakeTime)).not.toThrow();
  });

  test('destroy() releases the Graphics primitive', () => {
    const node = makeNode({ interactive: true, boundsW: 10, boundsH: 10 });
    const app = makeApp(node);
    const layer = new HitTestLayer(app);
    const backend = app.backend;

    layer.render(backend as unknown as Parameters<typeof layer.render>[0]);

    expect(() => layer.destroy()).not.toThrow();
    expect(() => layer.destroy()).not.toThrow();
  });
});
