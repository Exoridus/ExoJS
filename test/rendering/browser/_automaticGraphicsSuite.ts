import { Color } from '#core/Color';
import { Circle } from '#math/Circle';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Graphics } from '#rendering/primitives/Graphics';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

type Backend = WebGl2Backend | WebGpuBackend;
const size = 128;

export const automaticGraphicsSuite = (create: (size: number) => Promise<Backend>): void => {
  for (const shape of ['circle', 'roundedRectangle'] as const) {
    test(`ordinary ${shape} children batch with independent transforms and tints`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();

      try {
        for (const color of [Color.red, Color.green, Color.blue]) {
          graphics.fillColor = color;

          if (shape === 'circle') {
            graphics.drawCircle(18, 30, 12);
          } else {
            graphics.drawRoundedRectangle(6, 18, 24, 24, 5);
          }
        }

        graphics.getChildAt(1).setPosition(36, 0);
        graphics.getChildAt(2).setPosition(72, 0);
        backend.setRenderTarget(target);
        backend.clear(Color.black);
        graphics.render(backend);
        backend.flush();
        expect(backend.stats.drawCalls).toBe(1);
        const pixels = await backend.readPixels(target, 0, 0, size, size);
        const rgb = (x: number) => [...pixels.slice((30 * size + x) * 4, (30 * size + x) * 4 + 3)];
        expect(rgb(18)).toEqual([255, 0, 0]);
        expect(rgb(54)).toEqual([0, 255, 0]);
        expect(rgb(90)).toEqual([0, 0, 255]);
        expect(graphics.children.length).toBe(3);
        expect(graphics.getChildAt(0).material).toBeNull();
      } finally {
        graphics.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    });
  }

  test('mutable child arrays leave packing while preserving edits and draw order', async () => {
    const backend = await create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();

    try {
      graphics.fillColor = Color.red;
      graphics.drawRectangle(10, 10, 30, 30);
      graphics.fillColor = Color.green;
      graphics.drawRectangle(20, 20, 30, 30);
      graphics.fillColor = Color.blue;
      graphics.drawRectangle(30, 30, 30, 30);
      backend.setRenderTarget(target);
      backend.clear(Color.black);
      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(1);
      const child = graphics.getChildAt(1);
      const vertices = child.vertices;

      for (let i = 0; i < vertices.length; i += 2) {
        vertices[i]! += 60;
      }

      child.recomputeLocalBounds();
      backend.resetStats();
      backend.clear(Color.black);
      graphics.render(backend);
      backend.flush();
      expect(child.vertices).toBe(vertices);
      expect(backend.stats.drawCalls).toBe(3);
      const pixels = await backend.readPixels(target, 0, 0, size, size);
      const rgb = (x: number, y: number) => [...pixels.slice((y * size + x) * 4, (y * size + x) * 4 + 3)];
      expect(rgb(25, 25)).toEqual([255, 0, 0]);
      expect(rgb(35, 35)).toEqual([0, 0, 255]);
      expect(rgb(90, 25)).toEqual([0, 255, 0]);
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });

  test('clearing Graphics after renderer flush preserves already recorded geometry and uniforms', async () => {
    const backend = await create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.fillColor = Color.green;
    const device = backend instanceof WebGpuBackend ? backend.device : null;

    device?.pushErrorScope('validation');

    try {
      graphics.drawCircle(24, 24, 16);
      graphics.drawCircle(64, 24, 16);
      backend.setRenderTarget(target);
      backend.clear(Color.black);
      graphics.render(backend);
      backend.rendererRegistry.resolve(graphics.getChildAt(0)).flush();
      graphics.clear();
      backend.flush();
      const pixels = await backend.readPixels(target, 0, 0, size, size);
      expect([...pixels.slice((24 * size + 24) * 4, (24 * size + 24) * 4 + 3)]).toEqual([0, 255, 0]);
      expect((await device?.popErrorScope()) ?? null).toBeNull();
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });

  for (const property of ['vertices', 'indices', 'uvs', 'colors'] as const) {
    test(`reading public ${property} before renderer flush preserves the queued representation`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.fillColor = Color.red;
      graphics.drawCircle(30, 30, 20);
      const child = graphics.getChildAt(0);
      const renderer = backend.rendererRegistry.resolve(child);
      const device = backend instanceof WebGpuBackend ? backend.device : null;

      device?.pushErrorScope('validation');

      try {
        backend.setRenderTarget(target);
        graphics.render(backend);
        backend.flush();
        expect(child._renderVertexCount).toBe(4);
        backend.clear(Color.black);
        renderer.render(child);
        void child[property];
        renderer.flush();
        backend.flush();
        const first = await backend.readPixels(target, 0, 0, size, size);
        expect([...first.slice((30 * size + 30) * 4, (30 * size + 30) * 4 + 3)]).toEqual([255, 0, 0]);

        const vertices = child.vertices;

        for (let index = 0; index < vertices.length; index += 2) {
          vertices[index]! += 64;
        }

        child.recomputeLocalBounds();
        backend.clear(Color.black);
        graphics.render(backend);
        backend.flush();
        const second = await backend.readPixels(target, 0, 0, size, size);
        expect([...second.slice((30 * size + 30) * 4, (30 * size + 30) * 4 + 3)]).toEqual([0, 0, 0]);
        expect([...second.slice((30 * size + 94) * 4, (30 * size + 94) * 4 + 3)]).toEqual([255, 0, 0]);
        expect((await device?.popErrorScope()) ?? null).toBeNull();
      } finally {
        graphics.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    });
  }

  for (const operation of ['clear', 'destroy'] as const) {
    test(`${operation} before renderer flush preserves the queued child and parent transform`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.fillColor = Color.green;
      graphics.setPosition(12, 8);
      graphics.drawCircle(24, 24, 16);
      const child = graphics.getChildAt(0);
      const renderer = backend.rendererRegistry.resolve(child);
      const device = backend instanceof WebGpuBackend ? backend.device : null;

      device?.pushErrorScope('validation');

      try {
        backend.setRenderTarget(target);
        graphics.render(backend);
        backend.flush();
        backend.clear(Color.black);
        renderer.render(child);
        graphics[operation]();
        renderer.flush();
        backend.flush();
        const pixels = await backend.readPixels(target, 0, 0, size, size);
        expect([...pixels.slice((32 * size + 36) * 4, (32 * size + 36) * 4 + 3)]).toEqual([0, 255, 0]);
        expect([...pixels.slice((8 * size + 12) * 4, (8 * size + 12) * 4 + 3)]).toEqual([0, 0, 0]);
        expect((await device?.popErrorScope()) ?? null).toBeNull();
      } finally {
        graphics.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    });
  }

  test('a first public array edit between enqueue and flush has the ordinary Mesh mutation semantics', async () => {
    const backend = await create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(30, 30, 20);
    const child = graphics.getChildAt(0);
    const renderer = backend.rendererRegistry.resolve(child);

    try {
      backend.setRenderTarget(target);
      graphics.render(backend);
      backend.flush();
      backend.clear(Color.black);
      renderer.render(child);
      const vertices = child.vertices;

      for (let index = 0; index < vertices.length; index += 2) {
        vertices[index]! += 64;
      }

      child.recomputeLocalBounds();
      renderer.flush();
      backend.flush();
      const pixels = await backend.readPixels(target, 0, 0, size, size);
      expect([...pixels.slice((30 * size + 30) * 4, (30 * size + 30) * 4 + 3)]).toEqual([0, 0, 0]);
      expect([...pixels.slice((30 * size + 94) * 4, (30 * size + 94) * 4 + 3)]).toEqual([255, 0, 0]);
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });

  for (const kind of ['rectangle', 'circle'] as const) {
    test(`a borrowed ${kind} edit after enqueue remains live until renderer flush`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics({ fill: Color.red });
      const source = kind === 'rectangle' ? new Rectangle(20, 20, 20, 20) : new Circle(30, 30, 10);
      graphics.addShape(source);
      const child = graphics.getChildAt(0);
      const renderer = backend.rendererRegistry.resolve(child);

      try {
        backend.setRenderTarget(target);
        graphics.render(backend);
        backend.flush();
        backend.clear(Color.black);
        renderer.render(child);
        source.x += 64;
        renderer.flush();
        backend.flush();
        const pixels = await backend.readPixels(target, 0, 0, size, size);
        expect([...pixels.slice((30 * size + 30) * 4, (30 * size + 30) * 4 + 3)]).toEqual([0, 0, 0]);
        expect([...pixels.slice((30 * size + 94) * 4, (30 * size + 94) * 4 + 3)]).toEqual([255, 0, 0]);
      } finally {
        graphics.destroy();
        source.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    });
  }

  test('many packed retained groups keep earlier recorded buffers alive through submission', async () => {
    const backend = await create(size);
    const target = new RenderTexture(size, size);
    const graphics = new Container();
    const device = backend instanceof WebGpuBackend ? backend.device : null;

    device?.pushErrorScope('validation');

    try {
      for (let i = 0; i < 70; i++) {
        const x = 2 + (i % 10) * 12;
        const y = 2 + Math.floor(i / 10) * 16;
        const group = new RetainedContainer();
        const shapes = new Graphics();
        shapes.fillColor = Color.green;
        group.addChild(shapes);
        graphics.addChild(group);

        for (let j = 0; j < 2; j++) {
          shapes.drawRoundedRectangle(x, y, 10, 10, 2.2 + i * 0.02);
        }
      }

      backend.setRenderTarget(target);
      backend.clear(Color.black);
      graphics.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(70);
      const pixels = await backend.readPixels(target, 0, 0, size, size);
      expect([...pixels.slice((7 * size + 7) * 4, (7 * size + 7) * 4 + 3)]).toEqual([0, 255, 0]);
      expect((await device?.popErrorScope()) ?? null).toBeNull();
    } finally {
      graphics.destroy();
      backend.setRenderTarget(null);
      target.destroy();
      backend.destroy();
    }
  });

  for (const kind of ['analytic', 'triangles'] as const) {
    test(`over-budget ${kind} runs preserve ordinary draw layouts, tint and painter order`, async () => {
      const backend = await create(size);
      const target = new RenderTexture(size, size);
      const graphics = new Graphics();
      graphics.preserveDrawOrder = true;
      const device = backend instanceof WebGpuBackend ? backend.device : null;
      device?.pushErrorScope('validation');

      try {
        for (let index = 0; index < 300; index++) {
          const x = index < 256 ? 12 : 76;
          graphics.fillColor = Color.red;

          if (kind === 'analytic') {
            graphics.drawCircle(x + 12, 32, 12);
          } else {
            graphics.drawRectangle(x, 20, 24, 24);
          }

          graphics.fillColor = Color.green;

          if (kind === 'analytic') {
            graphics.drawRoundedRectangle(x + 8, 26, 20, 20, 5);
          } else {
            graphics.drawRectangle(x + 8, 26, 20, 20);
          }

          graphics.fillColor = Color.blue;

          if (kind === 'analytic') {
            graphics.drawRectangle(108, 96, 12, 12);
          } else {
            graphics.drawCircle(114, 102, 6);
          }
        }

        backend.setRenderTarget(target);

        for (let frame = 0; frame < 2; frame++) {
          backend.resetStats();
          graphics.position.x = frame * 2;
          backend.clear(Color.black);
          graphics.render(backend);
          backend.flush();
          expect(backend.stats.drawCalls).toBe(644);
          const pixels = await backend.readPixels(target, 0, 0, size, size);
          const rgb = (x: number, y: number) => [...pixels.slice((y * size + x + frame * 2) * 4, (y * size + x + frame * 2) * 4 + 3)];
          expect(rgb(16, 32)).toEqual([255, 0, 0]);
          expect(rgb(28, 32)).toEqual([0, 255, 0]);
          expect(rgb(80, 32)).toEqual([255, 0, 0]);
          expect(rgb(92, 32)).toEqual([0, 255, 0]);
          expect(rgb(114, 102)).toEqual([0, 0, 255]);
        }

        expect((await device?.popErrorScope()) ?? null).toBeNull();
      } finally {
        graphics.destroy();
        backend.setRenderTarget(null);
        target.destroy();
        backend.destroy();
      }
    });
  }
};
