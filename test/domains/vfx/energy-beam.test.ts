import { Color } from '@codexo/exojs';
import { Container } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { EnergyBeam } from '../../../src/vfx/EnergyBeam';

describe('analytic native energy connections', () => {
  test('replays exact geometry without history and bounds every emitted vertex', () => {
    const beam = new EnergyBeam({ segments: 12, branches: 4, seed: 0xffffffff });
    beam.connect({ x: -30, y: 80 }, { x: 470, y: -50 }).evaluate(1.25);
    const snapshot = beam.vertices.slice();
    beam.evaluate(400).evaluate(-20).evaluate(1.25);
    expect(beam.vertices).toEqual(snapshot);
    expect(beam.vertexCount).toBe(12 * 5 * 3 * 6);
    const bounds = beam.getLocalBounds();

    for (let index = 0; index < beam.vertexCount; index++) {
      expect(beam.vertices[index * 2]).toBeGreaterThanOrEqual(bounds.x - 0.0001);
      expect(beam.vertices[index * 2]).toBeLessThanOrEqual(bounds.x + bounds.width + 0.0001);
      expect(beam.vertices[index * 2 + 1]).toBeGreaterThanOrEqual(bounds.y - 0.0001);
      expect(beam.vertices[index * 2 + 1]).toBeLessThanOrEqual(bounds.y + bounds.height + 0.0001);
    }

    // Both sides of consecutive ribbon sections share the same vertex pair.
    for (let index = 0; index < 11; index++) {
      expect(Array.from(beam.vertices.subarray(index * 12 + 4, index * 12 + 6))).toEqual(
        Array.from(beam.vertices.subarray((index + 1) * 12, (index + 1) * 12 + 2)),
      );
    }

    beam.destroy();
  });

  test('resolves transformed and reparented attachments and releases destroyed targets', () => {
    const parent = new Container().setPosition(200, 80).setScale(2);
    const start = new Container().setPosition(10, 5);
    const end = new Container().setPosition(110, 5);
    const beam = new EnergyBeam({ segments: 2, branches: 0, amplitude: 0, thickness: 2 });
    parent.addChild(start, end);
    beam.connectAttachments(start, end).evaluate(0);
    expect(beam.vertices[0]).toBe(220);
    expect(beam.vertices[1]).toBeCloseTo(90 + 5.6);
    const other = new Container().setPosition(400, 180);
    other.addChild(end);
    beam.evaluate(0);
    expect(beam.getLocalBounds().width).toBeGreaterThan(280);
    start.destroy();
    beam.evaluate(0);
    expect(beam.vertexCount).toBe(0);
    expect(end.destroyed).toBe(false);
    beam.destroy();
    expect(end.destroyed).toBe(false);
    parent.destroy();
    other.destroy();
  });

  test('handles singular transforms and coincident endpoints with finite bounded geometry', () => {
    const start = new Container();
    const end = new Container();
    const beam = new EnergyBeam({ branches: 0 }).connectAttachments(start, end);
    beam.setScale(0).evaluate(0);
    expect(beam.vertexCount).toBe(0);
    beam.setScale(1).evaluate(0);
    expect(beam.vertices.every(Number.isFinite)).toBe(true);
    beam.destroy();
    start.destroy();
    end.destroy();
  });

  test('validates bounded work and copies source tint', () => {
    expect(() => new EnergyBeam({ segments: 257 })).toThrow(RangeError);
    expect(() => new EnergyBeam({ branches: -1 })).toThrow(RangeError);
    expect(() => new EnergyBeam({ seed: 2 ** 32 })).toThrow(RangeError);
    const color = new Color(50, 80, 120, 0.5);
    const beam = new EnergyBeam({ color });
    const colors = beam.colors!.slice();
    color.set(255, 0, 0, 1);
    beam.evaluate(10);
    expect(beam.colors).toEqual(colors);
    expect(() => beam.evaluate(Infinity)).toThrow(RangeError);
    expect(() => beam.connect({ x: NaN, y: 0 }, { x: 0, y: 0 })).toThrow(RangeError);
    beam.destroy();
  });

  test('encloses float32-rendered coordinates at large world positions exactly', () => {
    const beam = new EnergyBeam({ segments: 8, branches: 1 });
    beam.connect({ x: 999999970, y: -999999970 }, { x: 999999800, y: -999999800 }).evaluate(2);
    const bounds = beam.getLocalBounds();

    for (let index = 0; index < beam.vertexCount; index++) {
      expect(beam.vertices[index * 2]).toBeGreaterThanOrEqual(bounds.x);
      expect(beam.vertices[index * 2]).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(beam.vertices[index * 2 + 1]).toBeGreaterThanOrEqual(bounds.y);
      expect(beam.vertices[index * 2 + 1]).toBeLessThanOrEqual(bounds.y + bounds.height);
    }

    beam.destroy();
  });
});
