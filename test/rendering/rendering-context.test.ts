import { Color } from '#core/Color';
import { DemandPhase, queueNodeDemand } from '#core/nodeDemand';
import { Signal } from '#core/Signal';
import { Time } from '#core/units';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';
import { Camera2D } from '#rendering/Camera2D';
import { Container } from '#rendering/Container';
import type { Drawable } from '#rendering/Drawable';
import { Geometry } from '#rendering/geometry/Geometry';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBatch } from '#rendering/RenderBatch';
import { RenderingContext } from '#rendering/RenderingContext';
import { createRenderStats, resetRenderStats } from '#rendering/RenderStats';
import { RenderTarget } from '#rendering/RenderTarget';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { View } from '#rendering/View';

import { createRenderBackendDouble } from '../support/render-backend-double';

const createTexture = (width = 16, height = 16): Texture => {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  return new Texture(canvas);
};

const createMockBackend = () => {
  const root = new RenderTarget(320, 200, true);
  let currentTarget: RenderTarget = root;
  const stats = createRenderStats();
  const drawEvents: Drawable[] = [];
  const clearCalls: Color[] = [];
  let flushCallCount = 0;

  const clear = vi.fn(function (this: RenderBackend, color?: Color) {
    if (color) {
      clearCalls.push(color);
    }

    return this;
  });

  const draw = vi.fn(function (this: RenderBackend, drawable: Drawable) {
    drawEvents.push(drawable);

    return this;
  });

  const instancedDraws: Array<{ mesh: Mesh; transforms: readonly Matrix[]; tints: readonly Color[]; count: number }> = [];
  const drawInstanced = vi.fn(function (
    this: RenderBackend,
    mesh: Mesh,
    transforms: readonly Matrix[],
    tints: readonly Color[],
    count: number,
  ) {
    instancedDraws.push({ mesh, transforms, tints, count });

    return this;
  });

  const setRenderTargetSpy = vi.fn(function (this: RenderBackend, target: RenderTarget | null) {
    currentTarget = target ?? root;

    return this;
  });

  const setViewSpy = vi.fn(function (this: RenderBackend, view: View | null) {
    currentTarget.setView(view);

    return this;
  });

  const backend: RenderBackend = {
    ...createRenderBackendDouble({ renderTarget: root, stats }),
    stats,
    get renderTarget() {
      return currentTarget;
    },
    get view() {
      return this.renderTarget.view;
    },
    async initialize() {
      return this;
    },
    clear,
    resize(width: number, height: number) {
      root.resize(width, height);

      return this;
    },
    setView: setViewSpy,
    setRenderTarget: setRenderTargetSpy,
    pushScissorRect() {
      return this;
    },
    popScissorRect() {
      return this;
    },
    pushStencilClip() {
      return this;
    },
    popStencilClip() {
      return this;
    },
    composeWithAlphaMask() {
      return this;
    },
    acquireRenderTexture(width: number, height: number) {
      return new RenderTexture(width, height);
    },
    releaseRenderTexture() {
      return this;
    },
    draw,
    drawInstanced,
    resetStats() {
      resetRenderStats(stats);

      return this;
    },
    execute(pass) {
      pass.execute(this);

      return this;
    },
    flush() {
      flushCallCount++;

      return this;
    },
    destroy() {
      root.destroy();
    },
  };

  return {
    backend,
    root,
    draw,
    drawInstanced,
    instancedDraws,
    drawEvents,
    clear,
    clearCalls,
    setRenderTargetSpy,
    setViewSpy,
    getFlushCallCount: () => flushCallCount,
  };
};

describe('RenderingContext', () => {
  test('render delegates to playRenderTree and draws a single sprite', () => {
    const { backend, drawEvents, draw } = createMockBackend();
    const context = new RenderingContext(backend);
    const texture = createTexture();
    const sprite = new Sprite(texture);

    context.render(sprite);

    expect(draw).toHaveBeenCalled();
    expect(drawEvents).toHaveLength(1);
    expect(drawEvents[0]).toBe(sprite);
  });

  test('render draws container children', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const container = new Container();
    const red = new Sprite(createTexture());
    const green = new Sprite(createTexture());

    container.addChild(red, green);
    context.render(container);

    expect(drawEvents).toHaveLength(2);
    expect(drawEvents[0]).toBe(red);
    expect(drawEvents[1]).toBe(green);
  });

  test('resize keeps the camera zoom and maps the new design space', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const view = new View(500, 400, 320, 200).setZoom(2);

    context.view = view;
    context.resize(640, 400);

    expect(view.zoomLevel).toBe(2);
    expect(view.width).toBeCloseTo(320);
    expect(view.height).toBeCloseTo(200);
    expect(view.center.x).toBe(500);

    const corner = view.screenToWorld(0, 0);

    expect(corner.x).toBeCloseTo(340, 2);
    expect(corner.y).toBeCloseTo(300, 2);
  });

  test('stats exposes backend stats', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);

    expect(context.stats).toBe(backend.stats);
  });

  test('backend getter returns the injected backend', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);

    expect(context.backend).toBe(backend);
  });

  test('renderTo renders a single drawable into a RenderTexture', () => {
    const { backend, drawEvents, clear, clearCalls, root, setRenderTargetSpy, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const texture = createTexture();
    const sprite = new Sprite(texture);

    const result = context.capture(sprite, { width: 128, height: 128, clearColor: Color.transparentBlack });

    expect(result).toBeInstanceOf(RenderTexture);
    expect(result.width).toBe(128);
    expect(result.height).toBe(128);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clearCalls[0].equals(Color.transparentBlack)).toBe(true);
    expect(drawEvents).toHaveLength(1);
    expect(drawEvents[0]).toBe(sprite);

    const targetCalls = setRenderTargetSpy.mock.calls.map((c: unknown[]) => c[0]);

    expect(targetCalls[targetCalls.length - 1]).toBe(root);

    const viewCalls = setViewSpy.mock.calls.map((c: unknown[]) => c[0]);

    expect(viewCalls[viewCalls.length - 1]).toBe(root.view);

    result.destroy();
  });

  test('renderTo renders multiple children of a container', () => {
    const { backend, drawEvents, root } = createMockBackend();
    const context = new RenderingContext(backend);
    const container = new Container();
    const red = new Sprite(createTexture());
    const green = new Sprite(createTexture());

    container.addChild(red, green);

    const result = context.capture(container, { width: 128, height: 128 });

    expect(drawEvents).toHaveLength(2);
    expect(drawEvents[0]).toBe(red);
    expect(drawEvents[1]).toBe(green);
    expect(backend.renderTarget).toBe(root);
    expect(backend.view).toBe(root.view);

    result.destroy();
  });

  test('renderTo clears with default transparent black when no clearColor', () => {
    const { backend, clearCalls } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());

    const result = context.capture(sprite, { width: 64, height: 64 });

    expect(clearCalls).toHaveLength(0);

    result.destroy();
  });

  test('renderTo clears with custom clearColor', () => {
    const { backend, clearCalls } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());

    const result = context.capture(sprite, { width: 64, height: 64, clearColor: Color.red });

    expect(clearCalls).toHaveLength(1);
    expect(clearCalls[0].equals(Color.red)).toBe(true);

    result.destroy();
  });

  test.each(['draw', 'clear', 'coordinator'])('capture releases its unreturned texture after a %s failure', stage => {
    const { backend, draw, clear, setRenderTargetSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());
    const failure = new Error('capture failed');
    const previousTarget = backend.renderTarget;
    const previousView = backend.view;
    let allocated: RenderTarget | null = null;

    if (stage === 'coordinator') {
      Object.defineProperty(backend, 'passCoordinator', {
        value: {
          withChildPass(descriptor: { target: RenderTarget }): void {
            allocated = descriptor.target;

            throw failure;
          },
        },
      });
    } else if (stage === 'clear') {
      clear.mockImplementation(() => {
        throw failure;
      });
    } else {
      draw.mockImplementation(() => {
        throw failure;
      });
    }

    expect(() => context.capture(sprite, { width: 64, height: 64, clearColor: Color.black })).toThrow(failure);

    allocated ??= setRenderTargetSpy.mock.calls[0]![0]!;

    expect(allocated.destroyed).toBe(true);
    expect(backend.renderTarget).toBe(previousTarget);
    expect(backend.view).toBe(previousView);
    sprite.destroy();
  });

  test('renderTo restores previous render target on exception', () => {
    const { backend, root, draw } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());
    const previousTarget = backend.renderTarget;
    const previousView = backend.view;

    draw.mockImplementation(() => {
      throw new Error('forced render error');
    });

    expect(() => {
      context.capture(sprite, { width: 64, height: 64 });
    }).toThrow('forced render error');

    expect(backend.renderTarget).toBe(previousTarget);
    expect(backend.view).toBe(previousView);
  });

  test('renderTo does not mutate the RenderTexture dimensions', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());

    const result = context.capture(sprite, { width: 64, height: 64 });

    expect(result.width).toBe(64);
    expect(result.height).toBe(64);

    result.destroy();
  });

  test('renderTo restores state even when no drawables are rendered', () => {
    const { backend, root } = createMockBackend();
    const context = new RenderingContext(backend);
    const container = new Container();

    const result = context.capture(container, { width: 32, height: 32 });

    expect(backend.renderTarget).toBe(root);
    expect(backend.view).toBe(root.view);

    result.destroy();
  });

  test('render() calls backend.setView with the active camera', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const texture = createTexture();
    const sprite = new Sprite(texture);

    context.render(sprite);

    expect(setViewSpy).toHaveBeenCalledWith(context.view);
  });

  test('render() with custom view calls backend.setView with that view', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const texture = createTexture();
    const sprite = new Sprite(texture);
    const customView = new View(100, 100, 200, 200);

    context.render(sprite, { view: customView });

    expect(setViewSpy).toHaveBeenCalledWith(customView);
  });

  test('dual render with different viewports sets viewport correctly', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const texture = createTexture();
    const sprite = new Sprite(texture);

    const leftCam = View.from({
      center: { x: 400, y: 300 },
      size: { width: 800, height: 600 },
      viewport: new Rectangle(0, 0, 0.5, 1),
    });
    const rightCam = View.from({
      center: { x: 400, y: 300 },
      size: { width: 800, height: 600 },
      viewport: new Rectangle(0.5, 0, 0.5, 1),
    });

    context.render(sprite, { view: leftCam });
    context.render(sprite, { view: rightCam });

    expect(setViewSpy).toHaveBeenCalledTimes(2);
    expect(setViewSpy.mock.calls[0][0]).toBe(leftCam);
    expect(setViewSpy.mock.calls[1][0]).toBe(rightCam);
  });

  test('update advances tracked custom views; untrackView stops advancing them', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const pip = new View(0, 0, 100, 100);
    const tick = Time.toSeconds(Time.milliseconds(16));

    pip.follow({ x: 40, y: 0 }, { lerp: 1 });
    context.trackView(pip);
    context.preFrame(tick);
    expect(pip.center.x).toBe(40); // tracked → followed to its target

    context.untrackView(pip);
    pip.follow({ x: 80, y: 0 }, { lerp: 1 });
    context.preFrame(tick);
    expect(pip.center.x).toBe(40); // untracked → no longer advanced

    pip.destroy();
    context.destroy();
  });

  test('update auto-advances a view rendered last frame, then stops once it is no longer rendered', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const pip = new View(0, 0, 100, 100);
    const node = new Container();
    const tick = Time.toSeconds(Time.milliseconds(16));

    pip.follow({ x: 40, y: 0 }, { lerp: 1 });
    context.render(node, { view: pip }); // render-usage registers pip for the next update
    context.preFrame(tick); // advances views rendered since the last update → pip follows
    expect(pip.center.x).toBe(40);

    // Stop rendering pip: it is no longer auto-advanced.
    pip.follow({ x: 80, y: 0 }, { lerp: 1 });
    context.preFrame(tick);
    expect(pip.center.x).toBe(40);

    pip.destroy();
    node.destroy();
    context.destroy();
  });

  test('swapping the active view leaves the replaced view usable', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const first = new View(0, 0, 100, 100);
    const second = new View(0, 0, 100, 100);

    context.view = first;
    context.view = second;

    expect(first.destroyed).toBe(false);
    expect(context.view).toBe(second);

    // A silently destroyed view stops reacting to mutations: its center no
    // longer marks the transform stale, so the camera freezes without an error.
    const updateId = first.updateId;

    first.setCenter(25, 50);

    expect(first.updateId).toBeGreaterThan(updateId);
    expect(first.getBounds().left).toBe(-25);

    first.destroy();
    second.destroy();
    context.destroy();
  });

  test('swapping away and back to a fresh view keeps the active view live', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const node = new Container();
    const first = new View(0, 0, 100, 100);
    const second = new View(0, 0, 100, 100);
    const third = new View(10, 20, 100, 100);

    context.view = first;
    context.view = second;
    context.view = third;
    context.render(node);

    expect(third.destroyed).toBe(false);
    expect(setViewSpy).toHaveBeenLastCalledWith(third);
    expect(backend.view).toBe(third);

    first.destroy();
    second.destroy();
    third.destroy();
    node.destroy();
    context.destroy();
  });

  test('destroy releases the context-owned views but not a caller-assigned one', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const custom = new View(0, 0, 100, 100);
    const screenView = context.screenView;

    context.view = custom;
    context.destroy();

    expect(custom.destroyed).toBe(false);
    expect(screenView.destroyed).toBe(true);

    custom.destroy();
  });
});

// Standard interleaved mesh layout: position f32x2 @0, texcoord f32x2 @8,
// color u8x4 @16, stride 20 - three vertices (red, green, blue).
const createStandardGeometry = (): Geometry => {
  const stride = 20;
  const vertices = [
    { x: 0, y: 0, u: 0, v: 0, rgba: [255, 0, 0, 255] },
    { x: 10, y: 0, u: 1, v: 0, rgba: [0, 255, 0, 255] },
    { x: 5, y: 10, u: 0.5, v: 1, rgba: [0, 0, 255, 255] },
  ];
  const buffer = new ArrayBuffer(vertices.length * stride);
  const view = new DataView(buffer);

  vertices.forEach((vertex, index) => {
    const base = index * stride;
    view.setFloat32(base + 0, vertex.x, true);
    view.setFloat32(base + 4, vertex.y, true);
    view.setFloat32(base + 8, vertex.u, true);
    view.setFloat32(base + 12, vertex.v, true);
    view.setUint8(base + 16, vertex.rgba[0]);
    view.setUint8(base + 17, vertex.rgba[1]);
    view.setUint8(base + 18, vertex.rgba[2]);
    view.setUint8(base + 19, vertex.rgba[3]);
  });

  return new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    ],
    vertexData: buffer,
    stride,
  });
};

const minimalMeshMaterial = (): MeshMaterial =>
  new MeshMaterial({
    shader: new Shader({
      glsl: {
        vertex: '#version 300 es\nvoid main(){gl_Position=vec4(0.0);}',
        fragment: '#version 300 es\nprecision lowp float;out vec4 c;void main(){c=vec4(1.0);}',
      },
    }),
  });

describe('RenderingContext.drawGeometry', () => {
  test('submits a pooled mesh through the backend and flushes immediately', () => {
    const { backend, drawEvents, getFlushCallCount } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix());

    expect(drawEvents).toHaveLength(1);
    expect(drawEvents[0]).toBeInstanceOf(Mesh);
    expect(getFlushCallCount()).toBe(1);

    geometry.destroy();
  });

  test('uses the raw transform verbatim as the mesh world matrix', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const transform = new Matrix(2, 0, 10, 0, 3, 20);

    context.drawGeometry(geometry, transform);

    const world = drawEvents[0].getGlobalTransform();

    expect(world.a).toBe(2);
    expect(world.d).toBe(3);
    expect(world.x).toBe(10);
    expect(world.y).toBe(20);
    // No origin/position composition is applied - it is the matrix as given.
    expect(world.a).toBe(transform.a);
    expect(world.x).toBe(transform.x);

    geometry.destroy();
  });

  test('flattens the geometry onto the pooled mesh', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix());

    const mesh = drawEvents[0] as Mesh;

    expect(mesh.vertexCount).toBe(3);
    expect(Array.from(mesh.vertices)).toEqual([0, 0, 10, 0, 5, 10]);
    expect(mesh.uvs?.[4]).toBeCloseTo(0.5);
    // RGBA8 packed little-endian: R | G<<8 | B<<16 | A<<24.
    expect(mesh.colors?.[0]).toBe(0xff0000ff);
    expect(mesh.colors?.[2]).toBe(0xffff0000);

    geometry.destroy();
  });

  test('applies the tint and defaults to white', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix());
    expect(drawEvents[0].tint.equals(Color.white)).toBe(true);

    context.drawGeometry(geometry, new Matrix(), { tint: new Color(255, 0, 0) });
    expect(drawEvents[1].tint.equals(new Color(255, 0, 0))).toBe(true);

    geometry.destroy();
  });

  test('resets the tint to white when a later call omits it (pooled reuse)', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix(), { tint: new Color(0, 128, 255) });
    expect(drawEvents[0].tint.equals(new Color(0, 128, 255))).toBe(true);

    context.drawGeometry(geometry, new Matrix());
    expect(drawEvents[1].tint.equals(Color.white)).toBe(true);

    geometry.destroy();
  });

  test('reuses a single pooled mesh instance across calls', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix());
    context.drawGeometry(geometry, new Matrix());

    expect(drawEvents).toHaveLength(2);
    expect(drawEvents[0]).toBe(drawEvents[1]);

    geometry.destroy();
  });

  test('re-flattens only when the geometry identity or version changes', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();

    context.drawGeometry(geometry, new Matrix());
    const firstVertices = (drawEvents[0] as Mesh).vertices;

    // Same geometry, unchanged version → flattened arrays are reused as-is.
    context.drawGeometry(geometry, new Matrix(2, 0, 0, 0, 2, 0));
    expect((drawEvents[1] as Mesh).vertices).toBe(firstVertices);

    // Bumping the version forces a re-flatten into fresh arrays.
    geometry.invalidate();
    context.drawGeometry(geometry, new Matrix());
    expect((drawEvents[2] as Mesh).vertices).not.toBe(firstVertices);

    geometry.destroy();
  });

  test('draws after a render() in call order (immediate draws layer on top)', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());
    const geometry = createStandardGeometry();

    context.render(sprite);
    context.drawGeometry(geometry, new Matrix());

    expect(drawEvents).toHaveLength(2);
    expect(drawEvents[0]).toBe(sprite);
    expect(drawEvents[1]).toBeInstanceOf(Mesh);
    expect(drawEvents[1]).not.toBe(sprite);

    geometry.destroy();
  });

  test('defaults to the active camera and honors a custom view', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const customView = new View(100, 100, 200, 200);

    context.drawGeometry(geometry, new Matrix());
    expect(setViewSpy).toHaveBeenLastCalledWith(context.view);

    context.drawGeometry(geometry, new Matrix(), { view: customView });
    expect(setViewSpy).toHaveBeenLastCalledWith(customView);

    geometry.destroy();
  });

  test('attaches a mesh material to the pooled mesh', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const material = minimalMeshMaterial();

    context.drawGeometry(geometry, new Matrix(), { material });
    expect((drawEvents[0] as Mesh).material).toBe(material);

    // A later call without a material clears it through the pool.
    context.drawGeometry(geometry, new Matrix());
    expect((drawEvents[1] as Mesh).material).toBeNull();

    material.destroy();
    geometry.destroy();
  });

  test('rejects a material that does not target mesh', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const spriteMaterial = { target: 'sprite' } as unknown as MeshMaterial;

    expect(() => context.drawGeometry(geometry, new Matrix(), { material: spriteMaterial })).toThrow(/must target 'mesh'/);
    expect(drawEvents).toHaveLength(0);

    geometry.destroy();
  });
});

describe('RenderingContext.drawBatch', () => {
  test('submits a single instanced draw without flushing', () => {
    const { backend, drawInstanced, instancedDraws, getFlushCallCount } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const batch = new RenderBatch(geometry)
      .add(new Matrix())
      .add(new Matrix(1, 0, 5, 0, 1, 5))
      .add(new Matrix(1, 0, 9, 0, 1, 9));

    context.drawBatch(batch);

    expect(drawInstanced).toHaveBeenCalledTimes(1);
    expect(instancedDraws).toHaveLength(1);
    expect(instancedDraws[0].count).toBe(3);
    // `drawInstanced` records the draw rather than queueing it, so there is
    // nothing to drain. The flush this path used to issue only ended the GPU
    // pass, costing one `queue.submit` per batch.
    expect(getFlushCallCount()).toBe(0);

    batch.destroy();
    geometry.destroy();
  });

  test('passes the batch geometry source mesh and per-instance transforms/tints', () => {
    const { backend, instancedDraws } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const batch = new RenderBatch(geometry).add(new Matrix(2, 0, 10, 0, 3, 20), new Color(255, 0, 0)).add(new Matrix());

    context.drawBatch(batch);

    const submission = instancedDraws[0];

    expect((submission.mesh as Mesh).geometry).toBe(geometry);
    expect(submission.count).toBe(2);
    expect(submission.transforms[0].a).toBe(2);
    expect(submission.transforms[0].x).toBe(10);
    expect(submission.tints[0].equals(new Color(255, 0, 0))).toBe(true);

    batch.destroy();
    geometry.destroy();
  });

  test('is a no-op for an empty batch', () => {
    const { backend, drawInstanced, getFlushCallCount, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const batch = new RenderBatch(geometry);

    context.drawBatch(batch);

    expect(drawInstanced).not.toHaveBeenCalled();
    expect(getFlushCallCount()).toBe(0);
    expect(setViewSpy).not.toHaveBeenCalled();

    geometry.destroy();
  });

  test('defaults to the active camera and honors a custom view', () => {
    const { backend, setViewSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const batch = new RenderBatch(geometry).add(new Matrix());
    const customView = new View(100, 100, 200, 200);

    context.drawBatch(batch);
    expect(setViewSpy).toHaveBeenLastCalledWith(context.view);

    context.drawBatch(batch, { view: customView });
    expect(setViewSpy).toHaveBeenLastCalledWith(customView);

    batch.destroy();
    geometry.destroy();
  });

  test('forwards a batch carrying a custom material to the backend', () => {
    const { backend, drawInstanced, instancedDraws } = createMockBackend();
    const context = new RenderingContext(backend);
    const geometry = createStandardGeometry();
    const material = minimalMeshMaterial();
    const batch = new RenderBatch(geometry, material).add(new Matrix());

    context.drawBatch(batch);

    // drawBatch no longer gates custom materials: whether the material's shader
    // satisfies the instancing contract can only be decided from the linked
    // program, so that check belongs to the renderer, not to this seam.
    expect(drawInstanced).toHaveBeenCalledTimes(1);
    expect((instancedDraws[0].mesh as Mesh).material).toBe(material);

    batch.destroy();
    geometry.destroy();
  });

  test('draws after a render() in call order', () => {
    const { backend, draw, drawInstanced } = createMockBackend();
    const context = new RenderingContext(backend);
    const sprite = new Sprite(createTexture());
    const geometry = createStandardGeometry();
    const batch = new RenderBatch(geometry).add(new Matrix());

    context.render(sprite);
    context.drawBatch(batch);

    expect(draw).toHaveBeenCalled();
    expect(drawInstanced).toHaveBeenCalled();
    // The instanced batch is submitted after the retained render.
    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(drawInstanced.mock.invocationCallOrder[0]);

    batch.destroy();
    geometry.destroy();
  });
});

describe('_renderSurfaceInto', () => {
  test('redirects an arbitrary draw callback into the target and restores the previous target/view (legacy fallback branch — no passCoordinator on the stub)', () => {
    const { backend, drawEvents, setRenderTargetSpy, setViewSpy, root } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const sprite = new Sprite(createTexture());
    let sawTargetDuringDraw: RenderTarget | null = null;

    context._renderSurfaceInto(target, undefined, () => {
      sawTargetDuringDraw = backend.renderTarget;
      context.render(sprite);
    });

    expect(sawTargetDuringDraw).toBe(target);
    expect(drawEvents).toHaveLength(1);
    expect(drawEvents[0]).toBe(sprite);
    // Restored afterwards.
    expect(backend.renderTarget).toBe(root);
    expect(setRenderTargetSpy).toHaveBeenCalledWith(target);
    expect(setRenderTargetSpy).toHaveBeenLastCalledWith(root);
    expect(setViewSpy).toHaveBeenCalled();
  });

  test('clears the target when a clear color is supplied', () => {
    const { backend, clear, clearCalls } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);

    context._renderSurfaceInto(target, Color.red, () => {});

    expect(clear).toHaveBeenCalled();
    expect(clearCalls).toContainEqual(Color.red);
  });

  test('does not clear the target when no clear color is supplied (content preserved across calls)', () => {
    const { backend, clear } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);

    context._renderSurfaceInto(target, undefined, () => {});

    expect(clear).not.toHaveBeenCalled();
  });

  test('restores the previous target/view even when the draw callback throws', () => {
    const { backend, root } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(32, 32);

    expect(() =>
      context._renderSurfaceInto(target, undefined, () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');

    expect(backend.renderTarget).toBe(root);
  });

  test('renders multiple calls back into RenderingContext (not limited to a single RenderNode)', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(48, 48);
    const first = new Sprite(createTexture());
    const second = new Sprite(createTexture());

    context._renderSurfaceInto(target, undefined, () => {
      context.render(first);
      context.render(second);
    });

    expect(drawEvents).toEqual([first, second]);
  });
});

describe('RenderingContext presentations', () => {
  test('advances a shared camera only once across active, tracked and rendered views', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const camera = new Camera2D({ size: { width: 100, height: 100 } });
    const root = new Container();
    const views = Array.from({ length: 4 }, () => new View({ camera, root }));
    camera.follow({ x: 100, y: 80 }, { lerp: 0.5 });
    context.view = views[0]!;

    for (const view of views) {
      context.trackView(view);
      context.renderView(view);
    }

    expect(camera.center.x).toBe(0);
    context.preFrame(Time.seconds(0.016));
    expect(camera.center.x).toBe(50);
    expect(camera.center.y).toBe(40);
    context.preFrame(Time.seconds(0.016));
    expect(camera.center.x).toBe(75);
    views.forEach(view => view.destroy());
    camera.destroy();
    root.destroy();
    context.destroy();
  });

  test('on-demand offscreen rendering observes camera, root, target and explicit invalidation', () => {
    const { backend, drawEvents } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const root = new Container();
    root.addChild(new Sprite(createTexture()));
    const view = new View({ root, target, clear: Color.transparent, updateMode: 'on-demand' });
    expect(context.renderView(view)).toBe(true);
    const draws = drawEvents.length;
    expect(context.renderView(view)).toBe(false);
    expect(drawEvents.length).toBe(draws);
    view.center.x++;
    expect(context.renderView(view)).toBe(true);
    expect(context.renderView(view)).toBe(false);
    root.position.x++;
    expect(context.renderView(view)).toBe(true);
    expect(context.renderView(view)).toBe(false);
    target.resize(128, 64);
    expect(context.renderView(view)).toBe(true);
    view.requestRender();
    expect(context.renderView(view)).toBe(true);
    expect(context.renderView(view)).toBe(false);
    view.destroy();
    root.destroy();
    target.destroy();
    context.destroy();
  });

  test('reactive preparation runs before checking an on-demand image', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const root = new Container();
    const leaf = new Sprite(createTexture());
    root.addChild(leaf);
    const view = new View({ root, target, updateMode: 'on-demand' });
    context.renderView(view);
    expect(context.renderView(view)).toBe(false);
    queueNodeDemand(leaf, DemandPhase.Binding, () => {
      leaf.x = 8;
    });
    expect(context.renderView(view)).toBe(true);
    expect(leaf.x).toBe(8);
    expect(context.renderView(view)).toBe(false);
    view.destroy();
    root.destroy();
    target.destroy();
    context.destroy();
  });

  test('an offscreen subroot observes inherited modulation and alpha but excludes an outer composite opacity', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const parent = new Container();
    const root = new Container();
    const leaf = new Sprite(createTexture());
    root.addChild(leaf);
    parent.addChild(root);
    const view = new View({ root, target, updateMode: 'on-demand' });
    expect(context.renderView(view)).toBe(true);
    expect(context.renderView(view)).toBe(false);
    parent.setModulate(Color.red);
    expect(context.renderView(view)).toBe(true);
    expect(leaf.getRenderTint().toRgb()).toBe(Color.red.toRgb());
    expect(context.renderView(view)).toBe(false);
    parent.alpha = 0.5;
    expect(context.renderView(view)).toBe(true);
    expect(leaf.getRenderTint().a).toBe(0.5);
    expect(context.renderView(view)).toBe(false);
    parent.groupOpacity = 0.5;
    expect(context.renderView(view)).toBe(false);
    view.destroy();
    parent.destroy();
    target.destroy();
    context.destroy();
  });

  test('on-demand snapshots invalidate after backend restoration and unsubscribe at teardown', () => {
    const restored = new Signal();
    const { backend } = createMockBackend();
    Object.assign(backend, { onDeviceRestored: restored });
    const context = new RenderingContext(backend);
    expect(restored.count).toBe(0);
    const target = new RenderTexture(64, 64);
    const root = new Container();
    const view = new View({ root, target, updateMode: 'on-demand' });
    expect(context.renderView(view)).toBe(true);
    expect(restored.count).toBe(1);
    expect(context.renderView(view)).toBe(false);
    restored.dispatch();
    expect(context.renderView(view)).toBe(true);
    expect(restored.count).toBe(1);
    context.destroy();
    expect(restored.count).toBe(0);
    view.destroy();
    root.destroy();
    target.destroy();
    restored.destroy();
  });

  test('failed draws remain dirty and disposal during preparation cannot publish a cached image', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const target = new RenderTexture(64, 64);
    const root = new Container();
    const view = new View({ root, target, updateMode: 'on-demand' });
    const renderTo = vi.spyOn(context, 'renderTo').mockImplementationOnce(() => {
      throw new Error('injected draw failure');
    });
    expect(() => context.renderView(view)).toThrow('injected draw failure');
    expect(context.renderView(view)).toBe(true);
    expect(renderTo).toHaveBeenCalledTimes(2);
    queueNodeDemand(root, DemandPhase.Binding, () => {
      root.destroy();
    });
    expect(() => context.renderView(view)).toThrow(/destroyed/);
    view.destroy();
    target.destroy();
    context.destroy();
  });

  test('rejects on-demand canvas output and preserves exact clear alpha invalidation', () => {
    const { backend } = createMockBackend();
    const context = new RenderingContext(backend);
    const root = new Container();
    const view = new View({ root, updateMode: 'on-demand' });
    expect(() => context.renderView(view)).toThrow(/offscreen/);
    const target = new RenderTexture(64, 64);
    view.target = target;
    view.clear = new Color(0, 0.5);
    expect(context.renderView(view)).toBe(true);
    expect(context.renderView(view)).toBe(false);
    view.clear.a = 0.50001;
    expect(context.renderView(view)).toBe(true);
    view.destroy();
    root.destroy();
    target.destroy();
    context.destroy();
  });

  test.each(['always', 'on-demand'] as const)('rejects a canvas target supplied through JavaScript before drawing (%s)', updateMode => {
    const { backend, setViewSpy, setRenderTargetSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const root = new Container();
    const view = new View({ root, target: backend.renderTarget as RenderTexture, updateMode });
    setViewSpy.mockClear();
    setRenderTargetSpy.mockClear();

    expect(() => context.renderView(view)).toThrow(/RenderTexture/);
    expect(setViewSpy).not.toHaveBeenCalled();
    expect(setRenderTargetSpy).not.toHaveBeenCalled();
    view.destroy();
    root.destroy();
    context.destroy();
  });

  test('rejects incompatible runtime roots before changing backend presentation state', () => {
    const { backend, setViewSpy, setRenderTargetSpy } = createMockBackend();
    const context = new RenderingContext(backend);
    const foreign = new Container();
    Object.defineProperty(foreign, 'transformDimension', { value: '3d' });
    const view = new View({ root: foreign });
    setViewSpy.mockClear();
    setRenderTargetSpy.mockClear();

    expect(() => context.renderView(view)).toThrow(/2D RenderNode/);
    view.root = { destroyed: false } as Container;
    expect(() => context.renderView(view)).toThrow(/2D RenderNode/);
    expect(setViewSpy).not.toHaveBeenCalled();
    expect(setRenderTargetSpy).not.toHaveBeenCalled();
    view.destroy();
    foreign.destroy();
    context.destroy();
  });
});
