import { Color, Time } from '@codexo/exojs';
import { Box3 } from '@codexo/exojs/math';
import { Material3D, Node3D, VERTEX3D_FLOATS } from '@codexo/exojs/rendering/3d';
import { ColorGradient, Curve } from '@codexo/exojs/vfx';
import { describe, expect, test } from 'vitest';

import { EnergyBeam3D } from '../../../src/vfx/3d/trails/EnergyBeam3D';
import { Ribbon3D } from '../../../src/vfx/3d/trails/Ribbon3D';
import { SweptTrail3D } from '../../../src/vfx/3d/trails/SweptTrail3D';

const sample = (trail: SweptTrail3D, x: number, dt = 0.1): void => {
  trail.update(Time.seconds(dt));
  trail.sample({ x, y: -2, z: 3 }, { x, y: 2, z: 3 });
};

const xs = (trail: SweptTrail3D): number[] =>
  [...new Set(Array.from(trail.geometry.vertices).filter((_, index) => index % VERTEX3D_FLOATS === 0))].sort((a, b) => a - b);

const assertTriangles = (ribbon: Ribbon3D | SweptTrail3D): void => {
  const { vertices, indices } = ribbon.geometry;
  expect(vertices.every(Number.isFinite)).toBe(true);

  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index]! * VERTEX3D_FLOATS;
    const b = indices[index + 1]! * VERTEX3D_FLOATS;
    const c = indices[index + 2]! * VERTEX3D_FLOATS;
    const first = [vertices[b]! - vertices[a]!, vertices[b + 1]! - vertices[a + 1]!, vertices[b + 2]! - vertices[a + 2]!];
    const second = [vertices[c]! - vertices[a]!, vertices[c + 1]! - vertices[a + 1]!, vertices[c + 2]! - vertices[a + 2]!];
    const area = Math.hypot(
      first[1]! * second[2]! - first[2]! * second[1]!,
      first[2]! * second[0]! - first[0]! * second[2]!,
      first[0]! * second[1]! - first[1]! * second[0]!,
    );
    expect(area).toBeGreaterThan(0);
  }

  const bounds = ribbon.geometry.localBounds;

  for (let offset = 0; offset < vertices.length; offset += VERTEX3D_FLOATS) {
    expect(vertices[offset]).toBeGreaterThanOrEqual(bounds.min.x);
    expect(vertices[offset]).toBeLessThanOrEqual(bounds.max.x);
    expect(vertices[offset + 1]).toBeGreaterThanOrEqual(bounds.min.y);
    expect(vertices[offset + 1]).toBeLessThanOrEqual(bounds.max.y);
    expect(vertices[offset + 2]).toBeGreaterThanOrEqual(bounds.min.z);
    expect(vertices[offset + 2]).toBeLessThanOrEqual(bounds.max.z);
  }
};

describe('native spatial swept trails', () => {
  test('matches an independent distance lattice across frame partitions and uploads the active range', () => {
    for (const frames of [1, 17]) {
      const trail = new SweptTrail3D({ distance: 3, duration: 2 });
      sample(trail, 0, 0);
      expect(trail.geometry.indexCount).toBe(0);

      for (let frame = 1; frame <= frames; frame++) {
        sample(trail, (23 * frame) / frames, 0.5 / frames);
      }

      expect(xs(trail)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 23]);
      expect(trail.geometry.vertexCount).toBe(18);
      expect(trail.geometry.indexCount).toBe(48);
      expect(trail.geometry.vertices.length).toBe(18 * VERTEX3D_FLOATS);
      assertTriangles(trail);
      trail.destroy();
    }
  });

  test('samples spatial rotation even when the center remains still', () => {
    const trail = new SweptTrail3D({ distance: 1, duration: 1 });
    trail.sample({ x: -3, y: 0, z: 0 }, { x: 3, y: 0, z: 0 });
    trail.update(Time.seconds(0.1));
    trail.sample({ x: 0, y: 0, z: -3 }, { x: 0, y: 0, z: 3 });
    expect(trail.sampleCount).toBe(5);
    expect(trail.geometry.indexCount).toBeGreaterThan(0);
    assertTriangles(trail);
    trail.destroy();
  });

  test('clips the time boundary, expires without rendering and does not refresh stationary observations', () => {
    const trail = new SweptTrail3D({ distance: 10, duration: 0.5 });
    sample(trail, 0, 0);
    sample(trail, 20, 0.2);
    trail.update(Time.seconds(0.4));
    expect(xs(trail)[0]).toBeCloseTo(10);
    trail.sample({ x: 20, y: -2, z: 3 }, { x: 20, y: 2, z: 3 });
    trail.update(Time.seconds(0.11));
    expect(trail.geometry.indexCount).toBe(0);
    expect(trail.sampleCount).toBe(0);
    trail.destroy();
  });

  test('bounds huge steps and tiny distance ranks and disconnects on clear', () => {
    const trail = new SweptTrail3D({ capacity: 4, distance: 1, duration: 1 });
    sample(trail, 0, 0);
    sample(trail, 1_000_000);
    expect(trail.sampleCount).toBe(4);
    expect(trail.geometry.indexCount).toBeLessThanOrEqual(24);
    expect(xs(trail)).toEqual([999_997, 999_998, 999_999, 1_000_000]);
    trail.clear();
    sample(trail, -100);
    expect(trail.geometry.indexCount).toBe(0);
    sample(trail, -90);
    expect(xs(trail).every(x => x < 0)).toBe(true);
    trail.destroy();
    const tiny = new SweptTrail3D({ capacity: 4, distance: Number.MIN_VALUE, duration: 1 });
    sample(tiny, 0, 0);
    sample(tiny, 1);
    expect(tiny.sampleCount).toBeLessThanOrEqual(4);
    expect(tiny.geometry.vertices.every(Number.isFinite)).toBe(true);
    tiny.destroy();
  });

  test('applies width, repeat UVs and linear color with a separate age alpha', () => {
    const trail = new SweptTrail3D({
      distance: 10,
      duration: 1,
      textureLength: 4,
      uvOffset: 0.25,
      widthCurve: new Curve([{ t: 0, v: 0.5 }]),
      colorGradient: new ColorGradient([{ t: 0, color: new Color(128, 64, 32, 0.5) }]),
    });
    sample(trail, 0, 0);
    sample(trail, 10, 0.25);
    const vertices = trail.geometry.vertices;
    expect(vertices[1]).toBe(-1);
    expect(vertices[VERTEX3D_FLOATS + 1]).toBe(1);
    expect(vertices[6]).toBe(2.75);
    expect(vertices[2 * VERTEX3D_FLOATS + 6]).toBe(0.25);
    const independentSrgb = (channel: number): number => ((channel / 255 + 0.055) / 1.055) ** 2.4;
    expect(vertices[8]).toBeCloseTo(independentSrgb(128), 6);
    expect(vertices[9]).toBeCloseTo(independentSrgb(64), 6);
    expect(vertices[10]).toBeCloseTo(independentSrgb(32), 6);
    expect(vertices[11]).toBe(0.5);
    expect(vertices[2 * VERTEX3D_FLOATS + 11]).toBe(0.375);
    trail.destroy();
  });

  test('preserves local geometry under mirrored/nonuniform parents and releases only owned resources', () => {
    const parent = new Node3D().setPosition(5, 6, 7).setScale(-2, 3, 4);
    const material = new Material3D({ transparency: 'sorted' });
    const trail = new SweptTrail3D({ distance: 1, duration: 1, material });
    parent.addChild(trail);
    sample(trail, 0, 0);
    sample(trail, 2);
    const geometry = trail.geometry;
    const snapshot = geometry.vertices.slice();
    const bounds = trail.getWorldBounds(new Box3());
    expect(bounds.min.x).toBe(1);
    expect(bounds.max.x).toBe(5);
    expect(bounds.min.y).toBe(0);
    expect(bounds.max.y).toBe(12);
    expect(bounds.min.z).toBe(19);
    expect(bounds.max.z).toBe(19);
    const other = new Node3D().setPosition(-20, 0, 0);
    other.addChild(trail);
    expect(geometry.vertices).toEqual(snapshot);
    trail.destroy();
    expect(geometry.destroyed).toBe(true);
    expect(material.destroyed).toBe(false);
    trail.destroy();
    material.destroy();
    parent.destroy();
    other.destroy();
  });

  test('releases default material immediately on replacement and completes teardown after listener errors', () => {
    const trail = new SweptTrail3D();
    const owned = trail.material;
    const replacement = new Material3D();
    trail.material = replacement;
    expect(owned.destroyed).toBe(true);
    const geometry = trail.geometry;
    trail.onDestroy.add(() => {
      throw new Error('test listener');
    });
    expect(() => trail.destroy()).toThrow('test listener');
    expect(geometry.destroyed).toBe(true);
    expect(replacement.destroyed).toBe(false);
    replacement.destroy();
  });
});

describe('spatial ribbons and energy beams', () => {
  test('transports consistent orientation through a spatial curve and handles reversals without spikes', () => {
    const points = Array.from({ length: 60 }, (_, index) => ({ x: index * 0.2, y: Math.sin(index * 0.1), z: Math.cos(index * 0.1) }));
    const ribbon = new Ribbon3D({ capacity: 64, thickness: 0.1 });
    ribbon.setPath(points);
    assertTriangles(ribbon);
    const vertices = ribbon.geometry.vertices;
    let previous: number[] | null = null;

    for (let index = 0; index < ribbon.pointCount; index++) {
      const first = index * 2 * VERTEX3D_FLOATS;
      const second = first + VERTEX3D_FLOATS;
      const width = [
        vertices[second]! - vertices[first]!,
        vertices[second + 1]! - vertices[first + 1]!,
        vertices[second + 2]! - vertices[first + 2]!,
      ];
      expect(Math.hypot(...width)).toBeLessThan(0.101);

      if (previous !== null) {
        expect(width[0]! * previous[0]! + width[1]! * previous[1]! + width[2]! * previous[2]!).toBeGreaterThan(0);
      }

      previous = width;
    }

    ribbon.setPath([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ]);
    assertTriangles(ribbon);
    expect(ribbon.geometry.boundingRadius).toBeLessThan(1.1);
    ribbon.destroy();
  });

  test('compacts duplicates and honors explicit discontinuities without connecting distant spans', () => {
    const ribbon = new Ribbon3D({ capacity: 8, normal: { x: 0, y: 0, z: 1 } });
    ribbon.setPath(
      [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 100, y: 0, z: 0 },
        { x: 101, y: 0, z: 0 },
      ],
      [3],
    );
    expect(ribbon.pointCount).toBe(4);
    expect(ribbon.geometry.indexCount).toBe(12);
    assertTriangles(ribbon);

    for (let offset = 0; offset < ribbon.geometry.indices.length; offset += 3) {
      const values = Array.from(
        ribbon.geometry.indices.subarray(offset, offset + 3),
        index => ribbon.geometry.vertices[index * VERTEX3D_FLOATS]!,
      );
      expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
    }

    ribbon.destroy();
  });

  test('explicit camera preparation updates width orientation and restores deterministic transported geometry', () => {
    const ribbon = new Ribbon3D({ thickness: 0.2 });
    ribbon.setPath([
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
    ]);
    const snapshot = ribbon.geometry.vertices.slice();
    ribbon.faceCamera({ x: 0, y: 0, z: 10 });
    expect(ribbon.geometry.vertices[1]).not.toBe(snapshot[1]);
    assertTriangles(ribbon);
    ribbon.faceCamera({ x: 0, y: 10, z: 0 });
    expect(ribbon.geometry.vertices[2]).not.toBe(0);
    ribbon.useTransport();
    expect(ribbon.geometry.vertices).toEqual(snapshot);
    ribbon.destroy();
  });

  test('analytic beam evaluation is repeatable, reversible, continuous and has exact endpoint centers', () => {
    const beam = new EnergyBeam3D({ segments: 12, branches: 3, seed: 0xffffffff, frequency: 10 });
    beam.connect({ x: -3, y: 2, z: 1 }, { x: 4, y: 5, z: 6 }).evaluate(1.25);
    const snapshot = beam.geometry.vertices.slice();
    beam.evaluate(-20).evaluate(70).evaluate(1.25);
    expect(beam.geometry.vertices).toEqual(snapshot);
    expect(beam.geometry.indexCount).toBe(12 * 4 * 6);
    assertTriangles(beam);
    const vertices = beam.geometry.vertices;
    const last = 12 * 2 * VERTEX3D_FLOATS;
    expect((vertices[0]! + vertices[VERTEX3D_FLOATS]!) / 2).toBeCloseTo(-3, 6);
    expect((vertices[1]! + vertices[VERTEX3D_FLOATS + 1]!) / 2).toBeCloseTo(2, 6);
    expect((vertices[last + 2]! + vertices[last + VERTEX3D_FLOATS + 2]!) / 2).toBeCloseTo(6, 6);
    beam.evaluate(0.1 - 1e-6);
    const before = beam.geometry.vertices.slice();
    beam.evaluate(0.1 + 1e-6);
    expect(Math.max(...Array.from(before, (value, index) => Math.abs(value - beam.geometry.vertices[index]!)))).toBeLessThan(0.0001);
    beam.destroy();
  });

  test('resolves mirrored parent transforms, handles singularity and releases dead attachments', () => {
    const parent = new Node3D().setPosition(10, 20, 30).setScale(-2, 3, 4);
    const a = new Node3D().setPosition(1, 0, 0);
    const b = new Node3D().setPosition(3, 0, 0);
    parent.addChild(a, b);
    const beam = new EnergyBeam3D({ segments: 2, branches: 0, amplitude: 0, thickness: 0.1 });
    beam.connectAttachments(a, b).evaluate(0);
    const center = (): number => (beam.geometry.vertices[0]! + beam.geometry.vertices[VERTEX3D_FLOATS]!) / 2;
    expect(center()).toBe(8);
    const other = new Node3D().setPosition(100, 0, 0);
    other.addChild(b);
    beam.evaluate(0);
    expect(beam.geometry.localBounds.max.x).toBeGreaterThan(102.9);
    beam.setScale(0).evaluate(0);
    expect(beam.geometry.indexCount).toBe(0);
    beam.setScale(1).evaluate(0);
    expect(beam.geometry.indexCount).toBeGreaterThan(0);
    a.destroy();
    expect(beam.geometry.indexCount).toBe(0);
    beam.evaluate(0);
    expect(beam.geometry.indexCount).toBe(0);
    expect(b.destroyed).toBe(false);
    beam.destroy();
    expect(b.destroyed).toBe(false);
    parent.destroy();
    other.destroy();
  });

  test('bounds configuration and hides empty or coincident paths without invalid triangles', () => {
    expect(() => new Ribbon3D({ capacity: 1 })).toThrow(RangeError);
    expect(() => new SweptTrail3D({ capacity: 1 })).toThrow(RangeError);
    expect(() => new EnergyBeam3D({ seed: -1 })).toThrow(RangeError);
    const ribbon = new Ribbon3D({ capacity: 3 });
    expect(() => ribbon.setPath([{ x: NaN, y: 0, z: 0 }])).toThrow(RangeError);
    expect(() => ribbon.setPath([{ x: 0, y: 0, z: 0 }], [1])).toThrow(RangeError);
    ribbon.setPath([
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ]);
    expect(ribbon.geometry.indexCount).toBe(0);
    ribbon.destroy();
    const beam = new EnergyBeam3D();
    beam.connect({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }).evaluate(0);
    expect(beam.geometry.indexCount).toBe(0);
    beam.destroy();
  });
});
