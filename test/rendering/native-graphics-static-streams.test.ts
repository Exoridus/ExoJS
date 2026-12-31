import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Geometry } from '#rendering/geometry/Geometry';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { createAnalyticGraphicsStroke } from '#rendering/primitives/analyticGraphicsStroke';
import { normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';
import { BufferTypes } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

class NativeMesh extends Mesh {
  public override get _autoBatchGeometry(): boolean {
    return true;
  }
}

const makeNativeMesh = (alpha: number, dynamic = false, native = true) => {
  const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, normalizeGraphicsStrokeOptions({ cap: 'round' }))!;
  stroke.update({ a: 1, b: 0, c: 0, d: 1 }, { a: 1, b: 0, c: 0, d: 1 });
  const geometry = new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
    ],
    vertexData: new Float32Array(stroke.geometry.vertexData as Float32Array),
    indices: stroke.indices.slice(),
    stride: 16,
    usage: dynamic ? 'dynamic' : 'static',
  });
  const material = native ? stroke.material : new MeshMaterial({ shader: stroke.material.shader });
  const mesh = new NativeMesh({ geometry, material });
  mesh.tint = new Color(0xffffff, alpha);
  mesh.setPosition(20, 20);

  return {
    mesh,
    geometry,
    destroy() {
      mesh.destroy();
      geometry.destroy();

      if (!native) {
        material.destroy();
      }

      stroke.destroy();
    },
  };
};

describe('immutable native Graphics scalar geometry', () => {
  test.each([1, 0.001])('WebGPU retains singleton buffers while preserving float alpha %s', async alpha => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const drawing = makeNativeMesh(alpha);
    const write = vi.spyOn(backend.device.queue, 'writeBuffer');

    try {
      drawing.mesh.render(backend);
      backend.flush();
      expect(environment.writeBufferLabels()).toContain('mesh:cached-geometry-vertex-buffer');
      expect(environment.writeBufferLabels()).not.toContain('mesh:material-vertex-buffer');
      const before = environment.writeBufferLabels().length;

      for (let frame = 0; frame < 3; frame++) {
        drawing.mesh.setRotation(frame + 1);
        drawing.mesh.render(backend);
        backend.flush();
      }

      expect(
        environment
          .writeBufferLabels()
          .slice(before)
          .filter(label => /(?:vertex|index)-buffer$/.test(label)),
      ).toEqual([]);
      const uniforms = write.mock.calls.filter(([buffer]) => buffer.label === 'mesh:material-uniform-buffer');
      expect(uniforms).toHaveLength(4);
      expect(uniforms.every(([, , data]) => (data as Float32Array)[27] === Math.fround(alpha))).toBe(true);
    } finally {
      vi.restoreAllMocks();
      drawing.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('WebGPU keeps dynamic and user-material streams separate from native cached geometry', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const drawings = [makeNativeMesh(0.001), makeNativeMesh(0.002, true), makeNativeMesh(0.003), makeNativeMesh(0.004, false, false)];
    const root = new Container();
    root.preserveDrawOrder = true;
    root.addChild(...drawings.map(drawing => drawing.mesh));
    const uniformSnapshots: Float32Array[] = [];
    const originalWrite = backend.device.queue.writeBuffer.bind(backend.device.queue);
    const write = vi.spyOn(backend.device.queue, 'writeBuffer').mockImplementation((...args) => {
      if (args[0].label === 'mesh:material-uniform-buffer') {
        // Model writeBuffer's synchronous copy, not a retained JS reference.
        uniformSnapshots.push(new Float32Array(args[2] as Float32Array));
      }

      originalWrite(...args);
    });

    drawings.forEach(({ mesh }, index) => mesh.setPosition(20 + index * 7, 40 + index * 5));

    try {
      root.render(backend);
      backend.flush();
      write.mockClear();
      uniformSnapshots.length = 0;
      root.setRotation(2);
      root.render(backend);
      backend.flush();

      const vertices = write.mock.calls.filter(([buffer]) => buffer.label === 'mesh:material-vertex-buffer');
      const indices = write.mock.calls.filter(([buffer]) => buffer.label === 'mesh:material-index-buffer');
      expect(vertices.map(call => call[4])).toEqual([80, 80]);
      expect(indices.map(call => call[4])).toEqual([12, 12]);
      expect(write.mock.calls.some(([buffer]) => buffer.label.startsWith('mesh:cached-geometry'))).toBe(false);
      const uniforms = write.mock.calls.filter(([buffer]) => buffer.label === 'mesh:material-uniform-buffer');
      expect(uniforms).toHaveLength(4);
      expect(new Set(uniforms.map(([, , data]) => data)).size).toBe(1);
      expect(uniformSnapshots.map(data => [data[20], data[21], data[27]])).toEqual(
        drawings.map(({ mesh }) => [
          Math.fround(mesh.getGlobalTransform().x),
          Math.fround(mesh.getGlobalTransform().y),
          Math.fround(mesh.tint.a),
        ]),
      );
      expect(uniformSnapshots.every(data => data.slice(32).every(value => value === 0))).toBe(true);

      write.mockClear();
      drawings[0]!.geometry.invalidate();
      root.invalidateContent();
      root.render(backend);
      backend.flush();
      expect(write.mock.calls.filter(([buffer]) => buffer.label.startsWith('mesh:cached-geometry'))).toHaveLength(2);
    } finally {
      vi.restoreAllMocks();
      root.destroy();

      for (const drawing of drawings) {
        drawing.destroy();
      }

      backend.destroy();
      environment.restore();
    }
  });

  test('WebGPU rebuilds native scalar buffers after renderer reconnect and returns to zero warm geometry uploads', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const drawing = makeNativeMesh(0.001);
    const geometryWrites = () => environment.writeBufferLabels().filter(label => label.startsWith('mesh:cached-geometry')).length;

    try {
      drawing.mesh.render(backend);
      backend.flush();
      expect(geometryWrites()).toBe(2);
      backend.rendererRegistry.disconnect();
      backend.rendererRegistry.connect(backend);
      drawing.mesh.render(backend);
      backend.flush();
      expect(geometryWrites()).toBe(4);
      drawing.mesh.setRotation(2);
      drawing.mesh.render(backend);
      backend.flush();
      expect(geometryWrites()).toBe(4);
    } finally {
      drawing.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test.each([false, true])('WebGPU submits native draws before a cached rewrite after a late failure: %s', async lateFailure => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const drawings = [makeNativeMesh(0.001), makeNativeMesh(0.002)];
    const renderer = backend.rendererRegistry.resolve(drawings[0]!.mesh);
    const active = backend.passCoordinator.acquirePass();
    const originalDraw = active.pass.drawIndexed.bind(active.pass);
    const originalSubmit = backend.device.queue.submit.bind(backend.device.queue);
    const originalWrite = backend.device.queue.writeBuffer.bind(backend.device.queue);
    const events: string[] = [];
    let drawn = 0;
    let fail = lateFailure;

    vi.spyOn(active.pass, 'drawIndexed').mockImplementation((...args) => {
      if (++drawn === 2 && fail) {
        throw new Error('later native draw failed');
      }

      originalDraw(...args);
    });
    vi.spyOn(backend.device.queue, 'submit').mockImplementation(commands => {
      events.push('submit');
      originalSubmit(commands);
    });
    vi.spyOn(backend.device.queue, 'writeBuffer').mockImplementation((buffer, ...args) => {
      if (buffer.label.startsWith('mesh:cached-geometry')) {
        events.push('rewrite');
      }

      originalWrite(buffer, ...args);
    });

    try {
      backend.draw(drawings[0]!.mesh);
      backend.draw(drawings[1]!.mesh);

      if (lateFailure) {
        expect(() => renderer.flush()).toThrow('later native draw failed');
      } else {
        renderer.flush();
        backend.draw(drawings[0]!.mesh);
      }

      fail = false;
      events.length = 0;
      drawings[0]!.geometry.invalidate();
      renderer.flush();
      expect(events).toEqual(['submit', 'rewrite', 'rewrite']);
      backend.flush();
    } finally {
      fail = false;
      vi.restoreAllMocks();

      for (const drawing of drawings) {
        drawing.destroy();
      }

      backend.destroy();
      environment.restore();
    }
  });

  test('WebGL2 preserves scalar alpha and every cached VAO element binding across warm draws', () => {
    installFakeWebGl2Globals();
    const recorder = new GlRecorder();
    const gl = createFakeWebGl2Context(recorder);
    const backend = new WebGl2Backend({
      canvas: createFakeCanvas(128, 128, gl),
      options: { canvas: { width: 128, height: 128 }, rendering: { debug: false } },
    } as unknown as Application);
    const drawings = [makeNativeMesh(0.001), makeNativeMesh(0.002), makeNativeMesh(0.003)];
    const root = new Container();
    root.preserveDrawOrder = true;
    root.addChild(...drawings.map(drawing => drawing.mesh));
    let activeVao: WebGLVertexArrayObject | null = null;
    const elements = new Map<WebGLVertexArrayObject | null, WebGLBuffer | null>();
    const draws: Array<WebGLBuffer | null | undefined> = [];
    const tintAlphas: number[] = [];
    const bindVertexArray = gl.bindVertexArray.bind(gl);
    const bindBuffer = gl.bindBuffer.bind(gl);
    const drawElements = gl.drawElements.bind(gl);
    const uniform4fv = gl.uniform4fv.bind(gl);

    vi.spyOn(gl, 'bindVertexArray').mockImplementation(vao => {
      activeVao = vao;
      bindVertexArray(vao);
    });
    vi.spyOn(gl, 'bindBuffer').mockImplementation((target, buffer) => {
      if (target === Number(BufferTypes.ElementArrayBuffer)) {
        elements.set(activeVao, buffer);
      }

      bindBuffer(target, buffer);
    });
    vi.spyOn(gl, 'drawElements').mockImplementation((...args) => {
      draws.push(elements.get(activeVao));
      drawElements(...args);
    });
    vi.spyOn(gl, 'uniform4fv').mockImplementation((location, data, ...rest) => {
      if ((location as unknown as { name?: string })?.name === 'u_tint') {
        tintAlphas.push(Array.from(data)[3]!);
      }

      uniform4fv(location, data, ...rest);
    });

    try {
      materializeRendererBindings(backend, buildCoreRendererBindings({}));
      root.render(backend);
      backend.flush();
      const firstDraws = [...draws];
      expect(firstDraws).toHaveLength(3);
      expect(new Set(firstDraws).size).toBe(3);
      expect(firstDraws.every(Boolean)).toBe(true);
      draws.length = 0;
      tintAlphas.length = 0;
      recorder.reset();
      root.setRotation(1);
      root.render(backend);
      backend.flush();

      expect(draws).toEqual(firstDraws);
      expect(recorder.bufferUploads).toBe(0);
      expect(tintAlphas).toEqual([0.001, 0.002, 0.003].map(Math.fround));
    } finally {
      vi.restoreAllMocks();
      root.destroy();

      for (const drawing of drawings) {
        drawing.destroy();
      }

      backend.destroy();
    }
  });
});
