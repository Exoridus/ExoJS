import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { analyticGraphicsBatchMaterial, createAnalyticGraphicsFill } from '#rendering/primitives/analyticGraphicsFill';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderNode } from '#rendering/RenderNode';

import type { RgbaTuple } from './_pixels';
import { expectPixelNear } from './_pixels';

interface AnalyticFixture<T extends RenderBackend> {
  create(size: number): Promise<T>;
  render(ctx: { skip(reason: string): void }, backend: T, node: RenderNode, clear: Color): Promise<boolean>;
  draw(ctx: { skip(reason: string): void }, backend: T, draw: () => void, clear: Color): Promise<boolean>;
  pixels(backend: T, size: number): (x: number, y: number) => RgbaTuple;
}

const size = 64;

export const analyticGraphicsFillSuite = <T extends RenderBackend>(fixture: AnalyticFixture<T>): void => {
  for (const kind of ['ellipse', 'roundedRectangle'] as const) {
    test(`draws ${kind} instances through native transform slots in one draw`, async ctx => {
      const backend = await fixture.create(size);
      const fill = createAnalyticGraphicsFill({ kind, x: -9, y: -7, width: 18, height: 14, radius: 3 })!;

      expect(fill.update(1, 0, 0, 1)).toBe(true);

      const material = analyticGraphicsBatchMaterial(fill.material)!;
      const mesh = new Mesh({ geometry: fill.geometry, material });
      const transforms = [new Matrix(1, 0, 18, 0, 1, 20), new Matrix(0, -1, 46, -1, 0, 42)];
      const tints = [new Color(128, 64, 200, 0.5), new Color(0, 255, 0)];

      try {
        if (!(await fixture.draw(ctx, backend, () => backend.drawInstanced(mesh, transforms, tints, 2), Color.transparent))) {
          return;
        }

        const pixels = fixture.pixels(backend, size);

        expect(backend.stats.drawCalls).toBe(1);
        expectPixelNear(pixels(18, 20), [92, 44, 146, 128], 2);
        expectPixelNear(pixels(46, 42), [0, 255, 0, 255]);
        expectPixelNear(pixels(28, 20), [0, 0, 0, 0]);
        expectPixelNear(pixels(46, 53), [0, 0, 0, 0]);

        let fractionalPixels = 0;

        for (let y = 31; y < 53; y++) {
          for (let x = 36; x < 56; x++) {
            const alpha = pixels(x, y)[3];

            fractionalPixels += Number(alpha > 0 && alpha < 255);
          }
        }

        expect(fractionalPixels).toBeGreaterThan(10);
      } finally {
        mesh.destroy();
        fill.destroy();
        backend.destroy();
      }
    });
  }

  const affineCases = [
    { name: 'ellipse', kind: 'ellipse', width: 36, height: 22, radius: 6 },
    { name: 'rounded rectangle', kind: 'roundedRectangle', width: 36, height: 22, radius: 6 },
    { name: 'long rounded rectangle with small corners', kind: 'roundedRectangle', width: 44, height: 14, radius: 2.5 },
    { name: 'capsule with collapsed middle row', kind: 'roundedRectangle', width: 44, height: 14, radius: 7 },
    { name: 'circle with collapsed middle row and column', kind: 'roundedRectangle', width: 22, height: 22, radius: 11 },
  ] as const;

  for (const { name, kind, width, height, radius } of affineCases) {
    test(`covers an affine ${name} in a single-sample render texture`, async ctx => {
      const backend = await fixture.create(size);
      const shape = { kind, x: -width / 2, y: -height / 2, width, height, radius };
      const fill = createAnalyticGraphicsFill(shape)!;

      expect(fill.update(1, 0, 0, 1)).toBe(true);

      const mesh = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });

      mesh.setPosition(32.2, 32.3).setScale(-0.9, 1.1).setRotation(23).setShear(15, 0);
      const transform = mesh.getGlobalTransform();
      expect(fill.update(transform.a, transform.b, transform.c, transform.d)).toBe(true);
      mesh.recomputeLocalBounds();
      mesh.tint = Color.white;

      try {
        if (!(await fixture.render(ctx, backend, mesh, Color.transparent))) {
          return;
        }

        const pixels = fixture.pixels(backend, size);
        const determinant = transform.a * transform.d - transform.b * transform.c;
        let fractionalPixels = 0;
        let maximumError = 0;
        let actualArea = 0;
        let expectedArea = 0;

        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            let covered = 0;

            // Independent area reference: integrate exact shape membership over
            // the pixel square, rather than evaluating the shader's distance ramp.
            for (let sy = 0; sy < 12; sy++) {
              for (let sx = 0; sx < 12; sx++) {
                const px = x + (sx + 0.5) / 12 - transform.x;
                const py = y + (sy + 0.5) / 12 - transform.y;
                const localX = (transform.d * px - transform.b * py) / determinant;
                const localY = (-transform.c * px + transform.a * py) / determinant;
                const cornerX = Math.max(Math.abs(localX) - width / 2 + radius, 0);
                const cornerY = Math.max(Math.abs(localY) - height / 2 + radius, 0);
                const inside =
                  kind === 'ellipse'
                    ? (4 * localX * localX) / (width * width) + (4 * localY * localY) / (height * height) <= 1
                    : cornerX * cornerX + cornerY * cornerY <= radius * radius;

                covered += Number(inside);
              }
            }

            const expected = covered / 144;
            const actual = pixels(x, y)[3] / 255;

            maximumError = Math.max(maximumError, Math.abs(actual - expected));
            actualArea += actual;
            expectedArea += expected;

            if (actual > 0 && actual < 1) {
              fractionalPixels++;
            }
          }
        }

        expect(fractionalPixels).toBeGreaterThan(30);
        expect(maximumError).toBeLessThan(0.19);
        expect(Math.abs(actualArea - expectedArea)).toBeLessThan(3);
      } finally {
        mesh.destroy();
        fill.destroy();
        backend.destroy();
      }
    });
  }

  test('decodes authored tint and associates its alpha once', async ctx => {
    const backend = await fixture.create(size);
    const fill = createAnalyticGraphicsFill({ kind: 'ellipse', x: -10, y: -10, width: 20, height: 20 })!;

    expect(fill.update(1, 0, 0, 1)).toBe(true);
    const mesh = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });

    mesh.setPosition(32, 32);
    mesh.tint = new Color(128, 64, 200, 0.5);

    try {
      if (!(await fixture.render(ctx, backend, mesh, Color.transparent))) {
        return;
      }

      const pixels = fixture.pixels(backend, size);

      expectPixelNear(pixels(32, 32), [92, 44, 146, 128], 2);
      expectPixelNear(pixels(4, 4), [0, 0, 0, 0]);
    } finally {
      mesh.destroy();
      fill.destroy();
      backend.destroy();
    }
  });

  test('preserves independent source-over coverage for overlapping shapes', async ctx => {
    const backend = await fixture.create(size);
    const fill = createAnalyticGraphicsFill({ kind: 'ellipse', x: -12, y: -12, width: 24, height: 24 })!;

    expect(fill.update(1, 0, 0, 1)).toBe(true);

    const first = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });
    const second = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });
    const root = new Container();

    first.setPosition(24, 32);
    second.setPosition(40, 32);
    first.tint = new Color(255, 255, 255, 0.5);
    second.tint = new Color(255, 255, 255, 0.5);
    root.addChild(first).addChild(second);

    try {
      if (!(await fixture.render(ctx, backend, root, Color.transparent))) {
        return;
      }

      const pixels = fixture.pixels(backend, size);

      expect(pixels(18, 32)[3]).toBeCloseTo(128, -1);
      expect(pixels(32, 32)[3]).toBeCloseTo(191, -1);
    } finally {
      root.destroy();
      fill.destroy();
      backend.destroy();
    }
  });

  test('keeps stencil and rectangle mask intersections', async ctx => {
    const backend = await fixture.create(size);
    const fill = createAnalyticGraphicsFill({ kind: 'ellipse', x: -20, y: -20, width: 40, height: 40 })!;

    expect(fill.update(1, 0, 0, 1)).toBe(true);

    const mesh = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });
    const root = new Container();
    const clip = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 32, 0, 0, 64, 32, 0, 32, 64, 0, 64]),
      stride: 8,
    });

    mesh.setPosition(32, 32);
    root.clip = true;
    root.clipShape = clip;
    root.mask = new Rectangle(0, 0, 64, 32);
    root.addChild(mesh);

    try {
      if (!(await fixture.render(ctx, backend, root, Color.transparent))) {
        return;
      }

      const pixels = fixture.pixels(backend, size);

      expectPixelNear(pixels(24, 24), [255, 255, 255, 255]);
      expectPixelNear(pixels(40, 24), [0, 0, 0, 0]);
      expectPixelNear(pixels(24, 40), [0, 0, 0, 0]);
    } finally {
      root.destroy();
      clip.destroy();
      fill.destroy();
      backend.destroy();
    }
  });

  test('preserves an analytic mask through native offscreen compositing', async ctx => {
    const backend = await fixture.create(size);
    const fill = createAnalyticGraphicsFill({ kind: 'ellipse', x: -20, y: -20, width: 40, height: 40 })!;

    expect(fill.update(1, 0, 0, 1)).toBe(true);

    const mesh = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });
    const mask = new Mesh({ vertices: fill.vertices, indices: fill.indices, uvs: fill.uvs, material: fill.material });

    mesh.setPosition(32, 32);
    mask.setPosition(24, 32);
    mask.tint = new Color(255, 255, 255, 0.5);
    mesh.mask = mask;

    try {
      if (!(await fixture.render(ctx, backend, mesh, Color.transparent))) {
        return;
      }

      const pixels = fixture.pixels(backend, size);

      expect(pixels(24, 32)[3]).toBeCloseTo(128, -1);
      expectPixelNear(pixels(48, 32), [0, 0, 0, 0]);
    } finally {
      mesh.destroy();
      mask.destroy();
      fill.destroy();
      backend.destroy();
    }
  });
};
