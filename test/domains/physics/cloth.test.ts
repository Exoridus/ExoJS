import { runInNewContext } from 'node:vm';

import { CircleShape, Cloth2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Cloth3D, PhysicsBody3D, PhysicsWorld3D, SphereShape3D } from '@codexo/exojs/physics/3d';
import { Mesh } from '@codexo/exojs/rendering';
import { Geometry3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

const base = { columns: 2, rows: 2, width: 1, height: 1, damping: 0 };
const zero = { x: 0, y: 0, z: 0 };

describe('fixed-step cloth', () => {
  it('integrates free fall independently of constraints, including variable dt and mirrored Y', () => {
    const sheet = new Cloth2D({ ...base, acceleration: { x: 0, y: 9.81 } });
    const cape = new Cloth3D(base);
    let t = 0,
      sum = 0;

    for (const dt of [0.01, 0.008, 0.1, 0.25, 1 / 60]) {
      sheet.step(dt);
      cape.step(dt);
      t += dt;
      sum += (dt * dt) / Math.max(4, Math.ceil(dt * 120));
    }

    // Semi-implicit Euler integrates a constant acceleration exactly up to the right-sum error.
    expect(sheet.y[3]).toBeCloseTo(1 + (9.81 * (t * t + sum)) / 2, 10);
    expect(cape.y[3]).toBeCloseTo(-sheet.y[3], 10);
  });
  it('balances one compliant spring analytically and respects unequal mass', () => {
    const sheet = new Cloth2D({
      ...base,
      substeps: 1,
      iterations: 8,
      acceleration: zero,
      shear: null,
      area: null,
      stretch: 0.0001,
      mass: [1, 3, 1, 3],
    });
    sheet.applyImpulse(0, { x: -1, y: 0 });
    sheet.applyImpulse(2, { x: -1, y: 0 });
    const h = 0.005;
    sheet.step(h);
    const delta = h / (1 + 1 / 3 + 0.0001 / (h * h));
    expect(sheet.x[0]).toBeCloseTo(-h + delta, 12);
    expect(sheet.x[1]).toBeCloseTo(1 - delta / 3, 12);
  });
  it('recovers signed area after mirroring both triangles', () => {
    const sheet = new Cloth2D({ ...base, pins: [0, 1], area: 0, acceleration: zero, damping: 30, iterations: 8 });
    sheet.pin(2, { x: 0, y: -1 });
    sheet.pin(3, { x: 1, y: -1 });
    sheet.step(1 / 60);
    sheet.step(1 / 60);
    sheet.release(2);
    sheet.release(3);

    for (let i = 0; i < 100; i++) {
      sheet.step(1 / 60);
    }

    expect(sheet.y[2]).toBeCloseTo(1, 5);
    expect(sheet.y[3]).toBeCloseTo(1, 5);
  });
  it('sweeps rigid collider centers through cloth, skipping pinned particles', () => {
    const world = new PhysicsWorld();
    const circle = world.add(new PhysicsBody({ position: { x: -10, y: 0 }, colliders: [{ shape: new CircleShape(0.1) }] }));
    const spatial = new PhysicsWorld3D();
    const sphere = spatial.add(new PhysicsBody3D({ position: { ...zero, z: -10 }, shape: new SphereShape3D(0.1) }));
    const options = { ...base, pins: [1], substeps: 1, acceleration: zero };
    const sheet = new Cloth2D({ ...options, obstacles: [{ center: circle.colliders[0].worldCenter, radius: 0.1 }] });
    const cape = new Cloth3D({ ...options, obstacles: [{ center: sphere.colliderPosition, radius: 0.1 }] });
    circle.setTransform({ x: 10, y: 0 });
    sphere.teleport({ ...zero, z: 10 });
    sheet.step(0.005);
    cape.step(0.005);
    expect(sheet.x[0]).toBeCloseTo(10.1);
    expect(cape.z[0]).toBeCloseTo(10.1);
    expect(sheet.x[1]).toBe(1);
    expect(cape.z[1]).toBe(0);
    expect(sphere.linearVelocity.z).toBe(0);
    spatial.destroy();
    world.destroy();
  });
  it('interpolates on borrowed buffers and updates bounds and unit normals', () => {
    const sheet = new Cloth2D({ ...base, pins: [0] });
    const mesh = new Mesh({ vertices: new Float32Array(8), indices: sheet.indices });
    sheet.pin(0, { x: 10, y: -2 });
    sheet.step(1 / 60);
    sheet.sync(mesh, 0.25);
    expect(mesh.vertices[0]).toBe(2.5);
    expect(mesh.getLocalBounds().y).toBeLessThanOrEqual(-0.5);
    const cloth = new Cloth3D({ ...base, pins: [0, 1] });
    const vertices = new Float32Array(48).fill(1);
    const geometry = new Geometry3D(vertices, cloth.indices);
    cloth.applyImpulse(3, { ...zero, z: 2 });
    cloth.step(1 / 60);
    cloth.sync(geometry, 0.5);
    expect(geometry.version).toBe(2);
    expect(vertices[38]).toBeCloseTo(cloth.z[3] / 2);
    expect(geometry.localBounds.max.z).toBeGreaterThan(0);
    expect(Math.hypot(vertices[3], vertices[4], vertices[5])).toBeCloseTo(1);
    expect(vertices[5]).toBeGreaterThan(0.9);
    expect(vertices[6]).toBe(1);
    cloth.destroy();
    expect(() => cloth.step(1 / 60)).toThrow();
    expect(geometry.destroyed).toBe(false);
    geometry.destroy();
    mesh.destroy();
  });
  it('replays 3600 rapid moving-anchor ticks and settles under gravity', () => {
    const make = () => new Cloth3D({ ...base, columns: 6, rows: 7, pins: [0, 1, 2, 3, 4, 5], damping: 4, tolerance: 1e-8 });
    const a = make(),
      b = make();

    for (let i = 0; i < 3600; i++) {
      for (const cloth of [a, b]) {
        cloth.pin(0, { x: 0, y: 0, z: i < 300 ? (i % 2 ? 3 : -3) : 0 });
        cloth.step(i % 2 ? 1 / 45 : 1 / 90);
      }
    }

    expect(a.x).toEqual(b.x);
    expect(a.y).toEqual(b.y);
    expect(a.z).toEqual(b.z);

    for (let i = 6; i < a.x.length; i++) {
      const j = i - 6;
      expect(Math.abs(6 * Math.hypot(a.x[i] - a.x[j], a.y[i] - a.y[j], a.z[i] - a.z[j]) - 1)).toBeLessThan(0.02);
    }
  });
  it('reserves the WebGL2 primitive restart index in both domains', () => {
    const grid = { ...base, columns: 256, rows: 256 };
    expect(() => new Cloth2D(grid)).toThrow(RangeError);
    expect(() => new Cloth3D(grid)).toThrow(RangeError);
    const sheet = new Cloth2D({ ...grid, columns: 257, rows: 255 });
    expect(sheet.indices.includes(65534)).toBe(true);
    expect(sheet.indices.includes(65535)).toBe(false);
  });
  it('rejects invalid budgets and stays finite at extreme mass ratios and time steps', () => {
    for (const extra of [
      { rows: 0 },
      { columns: 1.5 },
      { mass: [1] },
      { mass: NaN },
      { iterations: 17 },
      { substeps: 33 },
      { pins: [4] },
      { bend: -1 },
    ]) {
      expect(() => new Cloth2D({ ...base, ...extra })).toThrow(RangeError);
    }

    const sheet = new Cloth2D({ ...base, mass: [1e-9, 1e9, 1e-9, 1e9], pins: [1], obstacles: [{ center: zero, radius: 0.2 }] });
    sheet.applyImpulse(0, { x: 1e5, y: -1e5 });

    for (const dt of [1e-6, 0.25, 0.1, 1 / 60]) {
      sheet.step(dt);
      expect(sheet.x.every(Number.isFinite) && sheet.y.every(Number.isFinite)).toBe(true);
    }

    expect(() => sheet.step(1)).toThrow();
    expect(() => sheet.pin(0, { x: 1, y: NaN })).toThrow();
  });
});
it('limits tensile reach from top pins while allowing slack and release', () => {
  const cape = new Cloth3D({ ...base, pins: [0, 1], tether: 1.005, stretch: 1, shear: null });
  cape.applyImpulse(2, { x: 10, y: -100, z: 40 });
  cape.step(1 / 60);
  expect(Math.hypot(cape.x[2], cape.y[2], cape.z[2])).toBeLessThanOrEqual(1.0050001);
  cape.release(0);
  cape.applyImpulse(2, { x: 0, y: -100, z: 0 });
  cape.step(1 / 60);
  expect(Math.abs(cape.y[2])).toBeGreaterThan(1.1);
});

describe('cloth render topology', () => {
  it.each([
    {
      indices: new Uint16Array([0, 3, 2, 0, 1, 3]),
      normals: [
        [1, -1, -2],
        [0, -1, -1],
        [1, 0, -1],
        [1, -1, -2],
      ],
      name: 'reversed winding',
    },
    {
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
      normals: [
        [0, 0, 1],
        [-1, 1, 2],
        [-1, 1, 2],
        [-1, 1, 1],
      ],
      name: 'alternate diagonal',
    },
  ])('uses the rendered triangles on a bent sheet with $name', ({ indices, normals }) => {
    const cloth = new Cloth3D({ ...base, pins: [0, 1, 2, 3] });
    cloth.pin(3, { x: 1, y: -1, z: 1 });
    cloth.step(1 / 60);
    const geometry = new Geometry3D(new Float32Array(48).fill(1), indices);
    cloth.sync(geometry);

    for (const [i, expected] of normals.entries()) {
      const length = Math.hypot(...expected);

      for (let j = 0; j < 3; j++) {
        expect(geometry.vertices[i * 12 + 3 + j]).toBeCloseTo(expected[j] / length, 6);
      }
    }

    geometry.destroy();
    cloth.destroy();
  });

  it.each([16, 24, 24 + 48, 24 + 48 + 20])('rejects indices overlapping cloth writes at byte %i without mutating either view', offset => {
    const cloth = new Cloth3D(base);
    const bytes = new Uint8Array(24 + 48 * 4);
    const vertices = new Float32Array(bytes.buffer, 24, 48).fill(1);
    const indices = new Uint16Array(bytes.buffer, offset, 6);
    indices.set([0, 3, 2, 0, 1, 3]);
    const geometry = new Geometry3D(vertices, indices);
    const before = bytes.slice();
    expect(() => cloth.sync(geometry)).toThrow(RangeError);
    expect(bytes).toEqual(before);
    expect(geometry.version).toBe(1);
    geometry.destroy();
    cloth.destroy();
  });

  it('rejects index storage aliased through a cloned SharedArrayBuffer', () => {
    const cloth = new Cloth3D(base);
    const storage = new SharedArrayBuffer(48 * 4);
    const vertices = new Float32Array(storage).fill(1);
    const indices = new Uint16Array(structuredClone(storage), 0, 6);
    indices.set([0, 3, 2, 0, 1, 3]);
    const geometry = new Geometry3D(vertices, indices);
    const before = vertices.slice();
    expect(() => cloth.sync(geometry)).toThrow(RangeError);
    expect(vertices).toEqual(before);
    expect(geometry.version).toBe(1);
    geometry.destroy();
    cloth.destroy();
  });

  it.each(['vertices', 'indices'])('checks the shared prefix when %s predate WebAssembly memory growth', older => {
    const cloth = new Cloth3D(base);
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
    const first = memory.buffer;
    memory.grow(1);
    const vertices = new Float32Array(older === 'vertices' ? first : memory.buffer, 0, 48).fill(1);
    const storage = older === 'indices' ? first : memory.buffer;
    const indices = new Uint16Array(storage, older === 'vertices' ? 0 : 48, 6);
    indices.set([0, 3, 2, 0, 1, 3]);
    const geometry = new Geometry3D(vertices, indices);
    const before = vertices.slice();
    expect(() => cloth.sync(geometry)).toThrow(RangeError);
    expect(vertices).toEqual(before);
    expect(geometry.version).toBe(1);

    const separate = new Uint16Array(storage, vertices.byteLength, 6);
    separate.set(indices);
    geometry.update(vertices, separate);
    cloth.sync(geometry);
    expect(Array.from(separate)).toEqual([0, 3, 2, 0, 1, 3]);
    expect(vertices[5]).toBe(-1);
    expect(geometry.version).toBe(3);
    geometry.destroy();
    cloth.destroy();
  });

  it('distinguishes separate same-sized ArrayBuffers from another realm', () => {
    const cloth = new Cloth3D(base);
    const [positions, triangles] = runInNewContext('[new ArrayBuffer(192), new ArrayBuffer(192)]') as [ArrayBuffer, ArrayBuffer];
    const vertices = new Float32Array(positions).fill(1);
    const indices = new Uint16Array(triangles, 0, 6);
    indices.set([0, 3, 2, 0, 1, 3]);
    const geometry = new Geometry3D(vertices, indices);
    cloth.sync(geometry);
    expect(vertices[5]).toBe(-1);
    expect(geometry.version).toBe(2);
    geometry.destroy();
    cloth.destroy();
  });

  it.each([0, 24 + 24, 24 + 48 * 4])('supports indices sharing storage outside the written fields at byte %i', offset => {
    const cloth = new Cloth3D(base);
    const storage = new ArrayBuffer(24 + 48 * 4 + 24);
    const vertices = new Float32Array(storage, 24, 48).fill(1);
    const indices = new Uint32Array(storage, offset, 6);
    indices.set([0, 3, 2, 0, 1, 3]);
    const geometry = new Geometry3D(vertices, indices);
    cloth.sync(geometry);
    expect(Array.from(indices)).toEqual([0, 3, 2, 0, 1, 3]);
    expect(vertices[5]).toBe(-1);
    expect(geometry.version).toBe(2);
    geometry.destroy();
    cloth.destroy();
  });

  it.each([12, 14])('rejects a nonfinite preserved attribute before changing vertices of stride %i', stride => {
    const cloth = new Cloth3D(base);
    const vertices = new Float32Array(4 * stride).fill(1);
    const geometry = new Geometry3D(vertices, cloth.indices, 'sheet', { stride: stride * 4 });
    vertices[vertices.length - 1] = NaN;
    const before = vertices.slice();
    expect(() => cloth.sync(geometry)).toThrow(RangeError);
    expect(vertices).toEqual(before);
    expect(geometry.version).toBe(1);
    geometry.destroy();
    cloth.destroy();
  });

  it('rejects a stale out-of-range index before changing any vertex', () => {
    const cloth = new Cloth3D(base);
    const geometry = new Geometry3D(new Float32Array(48).fill(1), cloth.indices.slice());
    const before = geometry.vertices.slice();
    geometry.indices[5] = 4;
    expect(() => cloth.sync(geometry)).toThrow(RangeError);
    expect(geometry.vertices).toEqual(before);
    expect(geometry.version).toBe(1);
    geometry.destroy();
    cloth.destroy();
  });
});
