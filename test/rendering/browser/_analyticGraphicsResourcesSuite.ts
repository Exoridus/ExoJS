import { Color } from '#core/Color';
import type { AnyMaterial } from '#rendering/material/Material';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

type Backend = WebGl2Backend | WebGpuBackend;
const size = 64;

const trackCompilations = (backend: Backend) => {
  if (backend instanceof WebGpuBackend) {
    const shaders = vi.spyOn(backend.device, 'createShaderModule');
    const pipelines = vi.spyOn(backend.device, 'createRenderPipeline');
    const asynchronousPipelines = vi.spyOn(backend.device, 'createRenderPipelineAsync');

    return {
      // The first white-texture upload also creates normalization and mipmap
      // programs. Count the native mesh resources whose lifetime is tested.
      read: () => ({
        shaders: shaders.mock.calls.filter(([descriptor]) => descriptor.label === 'mesh:material-shader').length,
        pipelines: [...pipelines.mock.calls, ...asynchronousPipelines.mock.calls].filter(([descriptor]) =>
          descriptor.label?.startsWith('mesh:material'),
        ).length,
      }),
      restore: () => {
        shaders.mockRestore();
        pipelines.mockRestore();
        asynchronousPipelines.mockRestore();
      },
    };
  }

  const shaders = vi.spyOn(backend.context, 'createShader');
  const programs = vi.spyOn(backend.context, 'createProgram');

  return {
    read: () => ({ shaders: shaders.mock.calls.length, pipelines: programs.mock.calls.length }),
    restore: () => {
      shaders.mockRestore();
      programs.mockRestore();
    },
  };
};

export const analyticGraphicsResourcesSuite = (create: (size: number) => Promise<Backend>): void => {
  test('a thousand varied rounded rectangles use a bounded native analytic program set', async () => {
    const backend = await create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    const compilations = trackCompilations(backend);
    const device = backend instanceof WebGpuBackend ? backend.device : null;

    device?.pushErrorScope('validation');

    try {
      graphics.fillColor = Color.green;

      for (let index = 0; index < 1000; index++) {
        graphics.drawRoundedRectangle(
          8.2 + index * 0.0001,
          12.4 + (index % 17) * 0.01,
          24 + index * 0.01,
          16 + (index % 11) * 0.1,
          2 + (index % 13) * 0.1,
        );
      }

      backend.setRenderTarget(target);
      backend.clear(Color.transparent);
      graphics.render(backend);
      backend.flush();
      const pixels = await backend.readPixels(target, 0, 0, size, size);
      const meshes = graphics.children.filter((child): child is Mesh => child instanceof Mesh);

      expect([...pixels.slice((20 * size + 20) * 4, (20 * size + 20) * 4 + 4)]).toEqual([0, 255, 0, 255]);
      expect(meshes.length).toBe(1000);
      expect(new Set(meshes.map(mesh => mesh._renderMaterial)).size).toBe(1);
      expect(meshes.every(mesh => mesh._renderVertexCount === 16)).toBe(true);
      expect(compilations.read()).toEqual(device === null ? { shaders: 4, pipelines: 2 } : { shaders: 1, pipelines: 1 });
      expect((await device?.popErrorScope())?.message ?? null).toBeNull();
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
      compilations.restore();
    }
  });

  for (const count of [1, 2]) {
    test(`reuses native analytic compilation across three redraws of ${count} circle(s)`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      const compilations = trackCompilations(backend);
      const device = backend instanceof WebGpuBackend ? backend.device : null;
      let firstMaterial: AnyMaterial | null = null;
      let firstCounts: ReturnType<typeof compilations.read> | null = null;
      let disposals = 0;
      let backendDestroyed = false;

      device?.pushErrorScope('validation');

      try {
        graphics.fillColor = Color.green;
        backend.setRenderTarget(target);

        for (let frame = 0; frame < 3; frame++) {
          graphics.clear();
          graphics.fillColor = Color.green;

          for (let index = 0; index < count; index++) {
            graphics.drawCircle(18.3 + index * 26, 32.2, 8 + frame * 0.25);
          }

          backend.resetStats();
          backend.clear(Color.transparent);
          graphics.render(backend);
          backend.flush();
          const pixels = await backend.readPixels(target, 0, 0, size, size);

          expect([...pixels.slice((32 * size + 18) * 4, (32 * size + 18) * 4 + 4)]).toEqual([0, 255, 0, 255]);
          expect(backend.stats.drawCalls).toBe(1);

          if (frame === 0) {
            firstMaterial = graphics.getChildAt(0)._renderMaterial!;
            firstMaterial.onDispose(() => disposals++);
            firstCounts = compilations.read();
            expect(firstCounts).toEqual(
              device === null ? { shaders: count === 1 ? 2 : 4, pipelines: count === 1 ? 1 : 2 } : { shaders: 1, pipelines: 1 },
            );
          } else {
            expect(graphics.getChildAt(0)._renderMaterial).toBe(firstMaterial);
            expect(compilations.read()).toEqual(firstCounts);
          }
        }

        expect((await device?.popErrorScope())?.message ?? null).toBeNull();
        graphics.clear();
        expect(disposals).toBe(0);
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
        backendDestroyed = true;
        expect(disposals).toBe(1);
      } finally {
        graphics.destroy();

        if (!backendDestroyed) {
          backend.setRenderTarget(null);
          target.destroy();
          backend.destroy();
        }

        compilations.restore();
      }
    });
  }
};
