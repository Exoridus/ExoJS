import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { AutomaticMeshBatchCache } from '#rendering/mesh/automaticMeshBatch';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

class OwnedMesh extends Mesh {
  public override get _autoBatchGeometry(): boolean {
    return true;
  }

  public override destroy(): void {
    if (!this.destroyed) {
      this.geometry?.destroy();
    }

    super.destroy();
  }
}

const makeMesh = (size: number, automatic = true): Mesh => {
  const geometry = new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    vertexData: new Float32Array([0, 0, size, 0, 0, size]),
    indices: new Uint16Array([0, 1, 2]),
    stride: 8,
  });

  return automatic ? new OwnedMesh({ geometry }) : new Mesh({ geometry });
};

describe('automatic native mesh consolidation', () => {
  test('a borrowed rectangle mutation stays live until the caller flushes its queued draw', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics({ fill: Color.red });
    const source = new Rectangle(0, 0, 2, 2);

    try {
      graphics.addShape(source);
      graphics.render(backend);
      backend.flush();
      backend.resetStats();
      const child = graphics.getChildAt(0);
      const renderer = backend.rendererRegistry.resolve(child);
      renderer.render(child);
      source.width = 3;
      expect(backend.stats.drawCalls).toBe(0);
      renderer.flush();
      expect(backend.stats.drawCalls).toBe(1);
      expect(child._renderVertices[2]).toBe(3);
    } finally {
      graphics.destroy();
      source.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('bounds rebuild and upload work when one retained primitive changes inside a large drawing', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics({ fill: Color.red });
    const source = new Rectangle(0, 0, 2, 2);

    try {
      graphics.addShape(source);
      graphics.fillColor = Color.red;

      for (let index = 1; index < 9000; index++) {
        graphics.drawRectangle(0, 0, 2, 2);
      }

      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(3);
      const before = environment.writeBufferLabels().length;
      source.width = 3;
      backend.resetStats();
      graphics.render(backend);
      backend.flush();
      const writes = environment.writeBufferLabels().slice(before);

      expect(backend.stats.drawCalls).toBe(3);
      expect(writes.filter(label => label === 'mesh:cached-geometry-vertex-buffer')).toHaveLength(1);
      expect(writes.filter(label => label === 'mesh:cached-geometry-index-buffer')).toHaveLength(1);
      expect(graphics.children).toHaveLength(9000);
      expect(graphics.getChildAt(0).getLocalBounds().width).toBe(3);
    } finally {
      graphics.destroy();
      source.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('packs ordinary analytic circles using native transform slots', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics();

    try {
      for (let i = 0; i < 3; i++) {
        graphics.fillColor = new Color(i === 0 ? 0xff0000 : i === 1 ? 0x00ff00 : 0x0000ff);
        graphics.drawCircle(20 + i * 5, 24, 8);
      }

      const children = [...graphics.children];
      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(1);
      expect(graphics.children).toEqual(children);
      expect(children.every(child => child instanceof Mesh && child.material === null)).toBe(true);
      expect(environment.writeBufferLabels()).not.toContain('mesh:material-vertex-buffer');
    } finally {
      graphics.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('packs distinct owned geometries into one ordered draw without changing the children', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const root = new Container();
    const children = [makeMesh(12), makeMesh(20), makeMesh(28)];

    try {
      root.preserveDrawOrder = true;
      root.addChild(...children);
      children[0]!.tint = Color.red;
      children[1]!.tint = Color.green;
      children[2]!.tint = Color.blue;
      root.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(1);
      expect(root.children).toEqual(children);
      expect(children.map(child => child.vertexCount)).toEqual([3, 3, 3]);
      expect(environment.drawIndexedCount()).toBe(1);
    } finally {
      root.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('warm transform-only frames retain the packed vertex and index buffers', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const root = new Container();
    const children = [makeMesh(12), makeMesh(20), makeMesh(28)];

    try {
      root.preserveDrawOrder = true;
      root.addChild(...children);
      root.render(backend);
      backend.flush();
      const before = environment.writeBufferLabels().length;

      children[1]!.position.x = 2;
      backend.resetStats();
      root.render(backend);
      backend.flush();
      const writes = environment.writeBufferLabels().slice(before);

      expect(backend.stats.drawCalls).toBe(1);
      expect(writes).not.toContain('mesh:vertex-buffer');
      expect(writes).not.toContain('mesh:index-buffer');
      expect(writes).not.toContain('mesh:cached-geometry-vertex-buffer');
      expect(writes).not.toContain('mesh:cached-geometry-index-buffer');
    } finally {
      root.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('171 interleaved analytic runs reuse every packed buffer during warm motion', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;

    try {
      for (let index = 0; index < 512; index++) {
        switch (index % 3) {
          case 0:
            graphics.drawCircle(20, 20, 4);
            break;
          case 1:
            graphics.drawRoundedRectangle(16, 16, 8, 8, 2);
            break;
          default:
            graphics.drawRectangle(16, 16, 8, 8);
        }
      }

      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(341);
      const before = environment.writeBufferLabels().length;
      const createdBefore = environment.createBufferLabels().length;
      graphics.position.x = 2;
      backend.resetStats();
      graphics.render(backend);
      backend.flush();
      const writes = environment.writeBufferLabels().slice(before);

      expect(backend.stats.drawCalls).toBe(341);
      expect(writes.filter(label => label === 'mesh:instanced-uniform-buffer')).toHaveLength(1);
      expect(writes.filter(label => label === 'mesh:cached-geometry-vertex-buffer')).toHaveLength(0);
      expect(writes.filter(label => label === 'mesh:cached-geometry-index-buffer')).toHaveLength(0);
      expect(environment.createBufferLabels().slice(createdBefore)).not.toContain('mesh:cached-geometry-vertex-buffer');
      expect(environment.createBufferLabels().slice(createdBefore)).not.toContain('mesh:cached-geometry-index-buffer');
    } finally {
      graphics.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('over-budget runs choose scalar layouts once per flush attempt and survive a failed pass', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.preserveDrawOrder = true;
    const getPack = vi.spyOn(AutomaticMeshBatchCache.prototype, 'get');

    try {
      for (let index = 0; index < 300; index++) {
        graphics.drawCircle(20, 20, 4);
        graphics.drawRoundedRectangle(16, 16, 8, 8, 2);
        graphics.drawRectangle(16, 16, 8, 8);
      }

      graphics.render(backend);
      const renderer = backend.rendererRegistry.resolve(graphics.getChildAt(0)) as unknown as {
        _drawCalls: Array<{ automaticMesh: Mesh | null; batchLength: number }>;
      };
      const acquire = vi.spyOn(backend.passCoordinator, 'acquirePass').mockImplementationOnce(() => {
        throw new Error('pass failed after admission');
      });
      expect(() => backend.flush()).toThrow('pass failed after admission');
      expect(getPack).toHaveBeenCalledTimes(300);
      expect(getPack.mock.results.filter(result => result.type === 'return' && result.value === null)).toHaveLength(44);
      expect(renderer._drawCalls).toHaveLength(900);
      expect(renderer._drawCalls.every(draw => draw.automaticMesh === null && draw.batchLength === 1)).toBe(true);
      acquire.mockRestore();

      backend.flush();
      expect(backend.stats.drawCalls).toBe(644);
      expect(getPack).toHaveBeenCalledTimes(600);
      expect(renderer._drawCalls).toHaveLength(0);
      const before = environment.writeBufferLabels().length;
      backend.resetStats();
      graphics.position.x = 2;
      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(644);
      expect(getPack).toHaveBeenCalledTimes(900);
      expect(environment.writeBufferLabels().slice(before)).not.toContain('mesh:cached-geometry-vertex-buffer');
      expect(environment.writeBufferLabels().slice(before)).not.toContain('mesh:cached-geometry-index-buffer');
    } finally {
      vi.restoreAllMocks();
      backend.destroy();
      graphics.destroy();
      environment.restore();
    }
  });

  test('keeps continuous alpha on the existing float-uniform path', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const root = new Container();

    try {
      for (let i = 0; i < 3; i++) {
        const mesh = makeMesh(10 + i);
        mesh.tint = new Color(0xffffff, 0.001);
        root.addChild(mesh);
      }

      root.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(3);
      expect(environment.writeBufferLabels()).toContain('mesh:uniform-buffer');
    } finally {
      root.destroy();
      backend.destroy();
      environment.restore();
    }
  });
});
