import { Geometry } from '@codexo/exojs/rendering';
import { describe, expect, it } from 'vitest';

import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { MeshParticles } from '../../../src/vfx/particles/renderModes/MeshParticles';
import { meshParticleShader } from '../../../src/vfx/particles/renderModes/particleShaders';
import { QuadParticles } from '../../../src/vfx/particles/renderModes/QuadParticles';

/** A right triangle with the right angle top-left, UVs spanning its bounds. */
const makeTriangle = (indexed = false): Geometry =>
  new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_uv', size: 2, type: 'f32', normalized: false, offset: 8 },
    ],
    // prettier-ignore
    vertexData: new Float32Array([
      -16, -16, 0, 0,
       16, -16, 1, 0,
      -16,  16, 0, 1,
    ]),
    stride: 16,
    indices: indexed ? new Uint16Array([0, 1, 2]) : null,
  });

const makeUntexturedTriangle = (): Geometry =>
  new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    vertexData: new Float32Array([-4, -4, 4, -4, -4, 4]),
    stride: 8,
  });

const spawnParticles = (system: ParticleSystem, count: number): void => {
  for (let i = 0; i < count; i++) {
    const slot = system._spawnSlot();

    system._storage.posX[slot] = i * 10;
    system._storage.posY[slot] = i * 20;
    system._storage.scaleX[slot] = 1 + i;
    system._storage.scaleY[slot] = 2 + i;
    system._storage.rotations[slot] = i * 15;
    system._storage.color[slot] = 0xff00ff00 + i;
    system._storage.lifetime[slot] = 5;
  }
};

describe('MeshParticles', () => {
  it('declares an instanced, GPU-eligible mode carrying the mesh topology', () => {
    const mode = new MeshParticles({ geometry: makeTriangle() });

    expect(mode.instanced).toBe(true);
    expect(mode.gpuEligible).toBe(true);
    expect(mode.vertexGeometry.topology).toBe('triangle-list');
  });

  it('keeps the supplied geometry as its mesh and draws one instance of it', () => {
    const mesh = makeTriangle();
    const mode = new MeshParticles({ geometry: mesh });

    expect(mode.mesh).toBe(mesh);
    // Non-indexed: the draw covers the mesh's own vertices per instance.
    expect(mode.vertexGeometry.indices).toBeNull();
    expect(mode.vertexGeometry.indexCount).toBe(mesh.vertexCount);
  });

  it('adopts the mesh index buffer when it has one', () => {
    const mesh = makeTriangle(true);
    const mode = new MeshParticles({ geometry: mesh });

    expect(mode.vertexGeometry.indices).toBe(mesh.indices);
    expect(mode.vertexGeometry.indexCount).toBe(3);
  });

  it('declares the shared 40-byte per-instance layout rather than the mesh layout', () => {
    const mode = new MeshParticles({ geometry: makeTriangle() });

    expect(mode.dataLayout.stride).toBe(40);
    expect(mode.dataLayout.attributes.map(attribute => attribute.name)).toEqual([
      'a_position',
      'a_scale',
      'a_rotation',
      'a_color',
      'a_uvMin',
      'a_uvMax',
    ]);
  });

  it('builds one 40-byte instance per live particle', () => {
    const system = new ParticleSystem({ capacity: 8 });
    const mode = new MeshParticles({ geometry: makeTriangle() });

    spawnParticles(system, 3);
    mode.build(system, system._storage);

    expect(mode.count).toBe(3);
    expect(mode.data.byteLength).toBeGreaterThanOrEqual(3 * 40);

    const floats = new Float32Array(mode.data);

    // Instance 1 starts at float index 10 (40 bytes / 4).
    expect(floats[10]).toBe(10);
    expect(floats[11]).toBe(20);
  });

  it('packs the same per-instance bytes the quad mode packs', () => {
    const system = new ParticleSystem({ capacity: 8 });
    const mesh = new MeshParticles({ geometry: makeTriangle() });
    const quad = new QuadParticles();

    spawnParticles(system, 4);
    mesh.build(system, system._storage);
    quad.build(system, system._storage);

    expect(mesh.count).toBe(quad.count);
    // Byte-for-byte equality is what keeps this mode GPU-eligible: the compute
    // pipeline emits this layout and no other.
    expect(new Uint8Array(mesh.data, 0, mesh.count * 40)).toEqual(new Uint8Array(quad.data, 0, quad.count * 40));
  });

  it('reports zero instances for an empty system', () => {
    const mode = new MeshParticles({ geometry: makeTriangle() });

    const empty = new ParticleSystem({ capacity: 8 });

    mode.build(empty, empty._storage);

    expect(mode.count).toBe(0);
  });

  it('normalises the mesh into a per-vertex geometry of (x, y, u, v)', () => {
    const mode = new MeshParticles({ geometry: makeTriangle() });
    const table = mode.vertexGeometry.vertexData as Float32Array;

    expect(mode.vertexGeometry.stride).toBe(16);
    expect(mode.vertexGeometry.attributes.map(attribute => attribute.name)).toEqual(['a_meshPosition', 'a_meshTexcoord']);
    // First two vertices of the triangle, each as position then UV.
    expect(Array.from(table.subarray(0, 8))).toEqual([-16, -16, 0, 0, 16, -16, 1, 0]);
  });

  it('carries no geometry-dependent literals in its shader source', () => {
    // A constant rather than a function of the mesh is what lets any number of
    // modes drawing different shapes share one compiled program per backend.
    // The old baked table declared a fixed-size array of vertex literals.
    expect(meshParticleShader.wgsl).not.toContain('array<vec4<f32>,');
    expect(meshParticleShader.wgsl).toContain('@location(6) meshPosition: vec2<f32>');
    expect(meshParticleShader.wgsl).toContain('@location(7) meshTexcoord: vec2<f32>');
  });

  it('mixes the mesh UV across the particle frame rather than the whole texture', () => {
    expect(meshParticleShader.wgsl).toContain('mix(input.uvMin, input.uvMax, input.meshTexcoord)');
  });

  it('carries zero UVs for a mesh without a texcoord attribute', () => {
    const mode = new MeshParticles({ geometry: makeUntexturedTriangle() });
    const table = mode.vertexGeometry.vertexData as Float32Array;

    // Every vertex carries UV (0, 0), so the mix collapses to uvMin and the
    // mesh samples one texel of its frame.
    expect(Array.from(table.subarray(0, 8))).toEqual([-4, -4, 0, 0, 4, -4, 0, 0]);
  });

  it('zero-fills the missing component of a scalar UV attribute instead of reading its neighbour', () => {
    const mesh = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
        { name: 'a_uv', size: 1, type: 'f32', normalized: false, offset: 8 },
        { name: 'weight', size: 1, type: 'f32', normalized: false, offset: 12 },
      ],
      vertexData: new Float32Array([2, 3, 0.25, 99]),
      stride: 16,
    });
    const mode = new MeshParticles({ geometry: mesh });

    expect(Array.from(mode.vertexGeometry.vertexData as Float32Array)).toEqual([2, 3, 0.25, 0]);
    mode.destroy();
    mesh.destroy();
  });

  it('does not read past a scalar UV attribute at the end of the vertex buffer', () => {
    const data = new ArrayBuffer(10);
    const view = new DataView(data);

    view.setFloat32(0, 2, true);
    view.setFloat32(4, 3, true);
    view.setUint16(8, 65535, true);

    const mesh = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
        { name: 'a_uv', size: 1, type: 'u16', normalized: true, offset: 8 },
      ],
      vertexData: data,
      stride: 10,
    });
    const mode = new MeshParticles({ geometry: mesh });

    expect(Array.from(mode.vertexGeometry.vertexData as Float32Array)).toEqual([2, 3, 1, 0]);
    mode.destroy();
    mesh.destroy();
  });

  it('re-reads the mesh after an in-place mutation', () => {
    const mesh = makeTriangle();
    const mode = new MeshParticles({ geometry: mesh });
    const system = new ParticleSystem({ capacity: 8 });
    const before = mode.vertexGeometry.version;

    (mesh.vertexData as Float32Array)[0] = 32;
    mesh.invalidate();
    mode.build(system, system._storage);

    expect((mode.vertexGeometry.vertexData as Float32Array)[0]).toBe(32);
    // A bumped version is what tells the executors to re-upload the buffer.
    expect(mode.vertexGeometry.version).toBeGreaterThan(before);
  });

  it('refreshes the vertex count when an unindexed source grows and shrinks', () => {
    const mesh = makeTriangle();
    const mode = new MeshParticles({ geometry: mesh });
    const system = new ParticleSystem({ capacity: 1 });

    mesh.vertexData = new Float32Array(8 * 4);
    mesh.invalidate();
    mode.build(system, system._storage);

    expect(mode.vertexGeometry.vertexCount).toBe(8);
    expect(mode.vertexGeometry.indexCount).toBe(8);

    mesh.vertexData = new Float32Array(3 * 4);
    mesh.invalidate();
    mode.build(system, system._storage);

    expect(mode.vertexGeometry.vertexCount).toBe(3);
    expect(mode.vertexGeometry.indices).toBeNull();
    expect(mode.vertexGeometry.indexCount).toBe(3);

    mode.destroy();
    mesh.destroy();
    system.destroy();
  });

  it('rejects a vertex shrink that leaves source indices outside the mesh on every retry', () => {
    const mesh = makeTriangle(true);
    const mode = new MeshParticles({ geometry: mesh });
    const system = new ParticleSystem({ capacity: 1 });

    mesh.vertexData = new Float32Array(2 * 4);
    mesh.invalidate();

    expect(() => mode.build(system, system._storage)).toThrow(/index.*out of range/i);
    expect(() => mode.build(system, system._storage)).toThrow(/index.*out of range/i);

    mode.destroy();
    mesh.destroy();
    system.destroy();
  });
});
