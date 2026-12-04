import { MeshMaterial } from '#rendering/material/MeshMaterial';
import {
  analyticGraphicsBatchMaterial,
  createAnalyticGraphicsFill,
  retainAnalyticGraphicsMaterial,
} from '#rendering/primitives/analyticGraphicsFill';

const ellipse = { kind: 'ellipse', x: -10, y: -10, width: 20, height: 20 } as const;

describe('analytic Graphics fill geometry', () => {
  test.each([
    { ...ellipse, width: 0 },
    { ...ellipse, height: -1 },
    { ...ellipse, x: Number.NaN },
    { ...ellipse, y: Number.POSITIVE_INFINITY },
    { ...ellipse, width: Number.POSITIVE_INFINITY },
    { ...ellipse, kind: 'roundedRectangle' as const, radius: Number.NaN },
    { ...ellipse, kind: 'roundedRectangle' as const, radius: 0 },
    { ...ellipse, kind: 'roundedRectangle' as const },
  ])('refuses invalid source dimensions before acquiring GPU resources', shape => {
    expect(createAnalyticGraphicsFill(shape)).toBeNull();
  });

  test('selects the analytic path from projected size and handles reflection and skew', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;

    try {
      expect(fill.update(0.1, 0, 0, 0.1)).toBe(false);
      expect(fill.update(1, 0, 0, 1)).toBe(true);
      expect(fill.update(0, -2, 3, 0)).toBe(true);
      expect(fill.update(2, 1, 0, 1)).toBe(true);
      expect(fill.update(1, 100, 0, 1)).toBe(false);
      expect(fill.update(1, 1, 1, 1)).toBe(false);
      expect(fill.update(Number.NaN, 0, 0, 1)).toBe(false);
    } finally {
      fill.destroy();
    }
  });

  test('reuses eligibility and padding for an unchanged linear projection', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;
    const hypot = vi.spyOn(Math, 'hypot');

    try {
      expect(fill.update(2, 1, 0, 2)).toBe(true);
      expect(hypot).toHaveBeenCalled();
      hypot.mockClear();

      expect(fill.update(2, 1, 0, 2)).toBe(true);
      expect(hypot).not.toHaveBeenCalled();
      expect(fill.update(2, 1, 0, 0)).toBe(false);
      expect(fill.update(4, 1, 0, 2)).toBe(true);
      expect(hypot).toHaveBeenCalled();
    } finally {
      hypot.mockRestore();
      fill.destroy();
    }
  });

  test('pads every transformed edge without changing the shape coordinate field', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;

    try {
      expect(fill.update(2, 1, 0, 1)).toBe(true);

      // Inverse [[2,1],[0,1]] has row lengths sqrt(0.5) and 1.
      // A two-pixel reserve therefore needs local outsets sqrt(2) and 2.
      const expected = [-11.41421356, -12, 11.41421356, -12, -11.41421356, 12, 11.41421356, 12];

      for (let index = 0; index < expected.length; index++) {
        expect(fill.vertices[index]).toBeCloseTo(expected[index]!, 5);
        expect(fill.uvs[index]).toBeCloseTo(expected[index]! / 10, 5);
      }

      expect([...fill.indices]).toEqual([0, 1, 2, 1, 3, 2]);
      expect(fill.geometry.vertexCount).toBe(4);
      expect(fill.geometry.getLocalBounds().width).toBeCloseTo(22.82842712, 5);
    } finally {
      fill.destroy();
    }
  });

  test('retains buffers and geometry versions while the pixel footprint is unchanged', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;

    try {
      expect(fill.update(2, 0, 0, 2)).toBe(true);
      const vertices = fill.vertices;
      const uvs = fill.uvs;
      const version = fill.geometry.version;

      expect(fill.update(2, 0, 0, 2)).toBe(true);
      expect(fill.update(0, -2, 2, 0)).toBe(true);
      expect(fill.vertices).toBe(vertices);
      expect(fill.uvs).toBe(uvs);
      expect(fill.geometry.version).toBe(version);

      expect(fill.update(4, 0, 0, 4)).toBe(true);
      expect(fill.geometry.version).toBeGreaterThan(version);
      expect(fill.vertices[0]).toBe(-10.5);
    } finally {
      fill.destroy();
    }
  });

  for (const shape of [
    { kind: 'ellipse', x: 0, y: 0, width: 40, height: 40 },
    { kind: 'roundedRectangle', x: 0, y: 0, width: 40, height: 20, radius: 4 },
  ] as const) {
    test(`retains encoded ${shape.kind} geometry through a full rotation`, () => {
      const fill = createAnalyticGraphicsFill(shape)!;

      try {
        expect(fill.update(1, 0, 0, 1)).toBe(true);
        const vertices = fill.vertices.slice();
        const uvs = fill.uvs.slice();
        const version = fill.geometry.version;

        for (let degrees = 1; degrees <= 360; degrees++) {
          const angle = (degrees * Math.PI) / 180;
          const cosine = Math.cos(angle);
          const sine = Math.sin(angle);

          expect(fill.update(cosine, -sine, sine, cosine)).toBe(true);
          expect(fill.vertices).toEqual(vertices);
          expect(fill.uvs).toEqual(uvs);
          expect(fill.geometry.version).toBe(version);
        }

        expect(fill.update(2, 0, 0, 2)).toBe(true);
        expect(fill.vertices).not.toEqual(vertices);
        expect(fill.uvs).not.toEqual(uvs);
        expect(fill.geometry.version).toBe(version + 1);
      } finally {
        fill.destroy();
      }
    });
  }

  test('falls back when Float32 positions cannot preserve the projected boundary', () => {
    const fill = createAnalyticGraphicsFill({ ...ellipse, x: 1e12 })!;

    try {
      expect(fill.update(1, 0, 0, 1)).toBe(false);
    } finally {
      fill.destroy();
    }
  });

  test.each([{ x: 1e40 }, { y: 1e40 }])('falls back when finite source coordinates overflow Float32', offset => {
    const fill = createAnalyticGraphicsFill({ ...ellipse, ...offset })!;

    try {
      expect(fill.update(1, 0, 0, 1)).toBe(false);
    } finally {
      fill.destroy();
    }
  });

  test('shares material state across ellipse sizes and releases it after the last owner', () => {
    const first = createAnalyticGraphicsFill(ellipse)!;
    const second = createAnalyticGraphicsFill({ ...ellipse, x: 100, width: 60 })!;
    const material = first.material;
    let disposed = 0;

    material.onDispose(() => disposed++);

    expect(second.material).toBe(material);
    first.destroy();
    expect(disposed).toBe(0);
    expect(second.update(1, 0, 0, 1)).toBe(true);
    second.destroy();
    second.destroy();
    expect(disposed).toBe(1);
    expect(second.update(1, 0, 0, 1)).toBe(false);

    const replacement = createAnalyticGraphicsFill(ellipse)!;

    try {
      expect(replacement.material).not.toBe(material);
      expect(replacement.material.shader).toBe(material.shader);
    } finally {
      replacement.destroy();
    }
  });

  test('shares rounded rectangle material state across dimensions and radii', () => {
    const first = createAnalyticGraphicsFill({ kind: 'roundedRectangle', x: 0, y: 0, width: 40, height: 20, radius: 4 })!;
    const scaled = createAnalyticGraphicsFill({ kind: 'roundedRectangle', x: 10, y: 20, width: 80, height: 40, radius: 8 })!;
    const different = createAnalyticGraphicsFill({ kind: 'roundedRectangle', x: 0, y: 0, width: 40, height: 20, radius: 8 })!;

    try {
      expect(scaled.material).toBe(first.material);
      expect(different.material).toBe(first.material);
      expect(different.material.shader).toBe(first.material.shader);
      expect(first.update(1, 0, 0, 1)).toBe(true);
      expect(first.update(1, 0, 0, 0.05)).toBe(false);
    } finally {
      first.destroy();
      scaled.destroy();
      different.destroy();
    }
  });

  test('uses one material for a thousand distinct rounded rectangle parameters', () => {
    const fills = Array.from({ length: 1000 }, (_, index) =>
      createAnalyticGraphicsFill({
        kind: 'roundedRectangle',
        x: index * 0.1,
        y: index * -0.07,
        width: 20 + index * 0.025,
        height: 12 + (index % 17) * 0.2,
        radius: 2 + (index % 11) * 0.1,
      })!,
    );

    try {
      expect(fills.every(fill => fill.update(1, 0, 0, 1))).toBe(true);
      expect(new Set(fills.map(fill => fill.material)).size).toBe(1);
      expect(new Set(fills.map(fill => analyticGraphicsBatchMaterial(fill.material))).size).toBe(1);
    } finally {
      for (const fill of fills) {
        fill.destroy();
      }
    }
  });

  test('uses a continuous nine-cell rounded rectangle coordinate field', () => {
    const fill = createAnalyticGraphicsFill({ kind: 'roundedRectangle', x: -20, y: -10, width: 40, height: 20, radius: 4 })!;

    try {
      expect(fill.update(1, 0, 0, 1)).toBe(true);
      expect(fill.geometry.vertexCount).toBe(16);
      expect(fill.indices.length).toBe(54);

      const xs = [-22, -16, 16, 22];
      const ys = [-12, -6, 6, 12];
      const coordinates = [-1.5, 0, 0, 1.5];

      for (let row = 0; row < 4; row++) {
        for (let column = 0; column < 4; column++) {
          const index = (row * 4 + column) * 2;

          expect([...fill.vertices.subarray(index, index + 2)]).toEqual([xs[column], ys[row]]);
          expect([...fill.uvs.subarray(index, index + 2)]).toEqual([coordinates[column], coordinates[row]]);
        }
      }

      expect([...fill.indices.slice(0, 6)]).toEqual([0, 1, 4, 1, 5, 4]);
      expect([...fill.indices.slice(-6)]).toEqual([10, 11, 14, 11, 15, 14]);
    } finally {
      fill.destroy();
    }
  });

  test('shares the alternate batch material across all analytic shape parameters', () => {
    const first = createAnalyticGraphicsFill(ellipse)!;
    const scaled = createAnalyticGraphicsFill({ ...ellipse, width: 40 })!;
    const rounded = createAnalyticGraphicsFill({ kind: 'roundedRectangle', x: 0, y: 0, width: 40, height: 20, radius: 4 })!;
    const unrelated = new MeshMaterial({ shader: first.material.shader });

    try {
      const batch = analyticGraphicsBatchMaterial(first.material);

      expect(batch).not.toBeNull();
      expect(batch).not.toBe(first.material);
      expect(analyticGraphicsBatchMaterial(first.material)).toBe(batch);
      expect(analyticGraphicsBatchMaterial(scaled.material)).toBe(batch);
      expect(analyticGraphicsBatchMaterial(rounded.material)).toBe(batch);
      expect(analyticGraphicsBatchMaterial(unrelated)).toBeNull();
      expect(batch!.shader).not.toBe(first.material.shader);
      expect(batch!.shader.glsl!.fragment).toBe(first.material.shader.glsl!.fragment);
    } finally {
      first.destroy();
      scaled.destroy();
      rounded.destroy();
      unrelated.destroy();
    }
  });

  test('releases both native material variants with the final analytic owner', () => {
    const first = createAnalyticGraphicsFill(ellipse)!;
    const second = createAnalyticGraphicsFill(ellipse)!;
    const material = first.material;
    const batch = analyticGraphicsBatchMaterial(material)!;
    let disposed = 0;
    let batchDisposed = 0;

    material.onDispose(() => disposed++);
    batch.onDispose(() => batchDisposed++);
    first.destroy();

    expect(disposed).toBe(0);
    expect(batchDisposed).toBe(0);
    expect(analyticGraphicsBatchMaterial(second.material)).toBe(batch);
    second.destroy();
    second.destroy();

    expect(disposed).toBe(1);
    expect(batchDisposed).toBe(1);
    expect(analyticGraphicsBatchMaterial(material)).toBeNull();
  });

  test('keeps both material variants alive across redraw until the final renderer releases them', () => {
    let fill = createAnalyticGraphicsFill(ellipse)!;
    const material = fill.material;
    const batch = analyticGraphicsBatchMaterial(material)!;
    const releaseLegacy = retainAnalyticGraphicsMaterial(material)!;
    const releaseBatch = retainAnalyticGraphicsMaterial(batch)!;
    let disposed = 0;
    let batchDisposed = 0;

    material.onDispose(() => disposed++);
    batch.onDispose(() => batchDisposed++);

    for (let frame = 0; frame < 3; frame++) {
      fill.destroy();
      expect(disposed).toBe(0);
      expect(batchDisposed).toBe(0);
      fill = createAnalyticGraphicsFill({ ...ellipse, width: 20 + frame })!;
      expect(fill.material).toBe(material);
      expect(analyticGraphicsBatchMaterial(fill.material)).toBe(batch);
    }

    fill.destroy();
    releaseLegacy();
    releaseLegacy();
    expect(disposed).toBe(0);
    expect(batchDisposed).toBe(0);
    releaseBatch();
    releaseBatch();
    expect(disposed).toBe(1);
    expect(batchDisposed).toBe(1);
    expect(retainAnalyticGraphicsMaterial(material)).toBeNull();
    expect(retainAnalyticGraphicsMaterial(batch)).toBeNull();
  });

  test('does not retain unrelated public materials', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;
    const unrelated = new MeshMaterial({ shader: fill.material.shader });

    try {
      expect(retainAnalyticGraphicsMaterial(unrelated)).toBeNull();
    } finally {
      fill.destroy();
      unrelated.destroy();
    }
  });

  test('releases its native geometry exactly once', () => {
    const fill = createAnalyticGraphicsFill(ellipse)!;
    let disposed = 0;

    fill.geometry._onDispose(() => disposed++);
    fill.destroy();
    fill.destroy();

    expect(disposed).toBe(1);
  });
});
