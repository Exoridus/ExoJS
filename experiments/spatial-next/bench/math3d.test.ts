/**
 * Independent Node-side unit tests for 3D math, backend clip-Z projections,
 * Gribb-Hartmann frustum culling, ray picking, Transform3D lazy hierarchy,
 * and DirtyRangeTracker block coalescing.
 */

import assert from 'node:assert/strict';

import { Camera3D } from '../core/Camera3D';
import { DirtyRangeTracker } from '../core/DirtyRangeTracker';
import { createQuad3D } from '../core/Geometry3D';
import { INSTANCE_FLOATS, InstancedLayer3D } from '../core/InstancedLayer3D';
import {
  aabb3Transform,
  frustumCreate,
  frustumFromViewProjection,
  frustumIntersectsAabb,
  frustumIntersectsSphere,
  mat4ComposeTRS,
  mat4Create,
  mat4Invert,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  mat4TransformPoint,
  quatFromEulerYXZ,
  quatIdentity,
  quatSlerp,
  rayIntersectAabb,
  rayIntersectGroundPlane,
  vec3,
} from '../core/math3d';
import { Node3D } from '../core/Transform3D';

let passed = 0;

const test = (name: string, fn: () => void): void => {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
};

console.log('Running spatial-next Node unit tests...');

test('perspective projection maps near/far to [-1,1] for WebGL2 and [0,1] for WebGPU', () => {
  const pGl = mat4Perspective(mat4Create(), Math.PI / 3, 16 / 9, 1, 100, 'webgl2');
  const pGpu = mat4Perspective(mat4Create(), Math.PI / 3, 16 / 9, 1, 100, 'webgpu');

  const nearGl = mat4TransformPoint(vec3(), pGl, vec3(0, 0, -1));
  const farGl = mat4TransformPoint(vec3(), pGl, vec3(0, 0, -100));
  assert.ok(Math.abs(nearGl.z - -1) < 1e-5, `expected -1, got ${nearGl.z}`);
  assert.ok(Math.abs(farGl.z - 1) < 1e-5, `expected 1, got ${farGl.z}`);

  const nearGpu = mat4TransformPoint(vec3(), pGpu, vec3(0, 0, -1));
  const farGpu = mat4TransformPoint(vec3(), pGpu, vec3(0, 0, -100));
  assert.ok(Math.abs(nearGpu.z - 0) < 1e-5, `expected 0, got ${nearGpu.z}`);
  assert.ok(Math.abs(farGpu.z - 1) < 1e-5, `expected 1, got ${farGpu.z}`);
});

test('orthographic projection maps near/far identically to backend clip-Z conventions', () => {
  const oGl = mat4Ortho(mat4Create(), -10, 10, -5, 5, 2, 52, 'webgl2');
  const oGpu = mat4Ortho(mat4Create(), -10, 10, -5, 5, 2, 52, 'webgpu');

  assert.ok(Math.abs(mat4TransformPoint(vec3(), oGl, vec3(0, 0, -2)).z - -1) < 1e-5);
  assert.ok(Math.abs(mat4TransformPoint(vec3(), oGl, vec3(0, 0, -52)).z - 1) < 1e-5);
  assert.ok(Math.abs(mat4TransformPoint(vec3(), oGpu, vec3(0, 0, -2)).z - 0) < 1e-5);
  assert.ok(Math.abs(mat4TransformPoint(vec3(), oGpu, vec3(0, 0, -52)).z - 1) < 1e-5);
});

test('mat4ComposeTRS + mat4Invert produces identity within float32 tolerance', () => {
  const q = quatFromEulerYXZ(quatIdentity(), 0.7, -0.4, 0.25);
  const m = mat4ComposeTRS(mat4Create(), vec3(3.5, -2.1, 8.2), q, vec3(1.5, 0.8, 2.2));
  const inv = mat4Create();
  assert.equal(mat4Invert(inv, m), true);
  const prod = mat4Multiply(mat4Create(), m, inv);

  for (let i = 0; i < 16; i++) {
    const expected = i % 5 === 0 ? 1 : 0;
    assert.ok(Math.abs(prod[i]! - expected) < 1e-5, `entry ${i}: got ${prod[i]}`);
  }
});

test('quatSlerp interpolates unit length halfway rotation', () => {
  const a = quatIdentity();
  const b = quatFromEulerYXZ(quatIdentity(), Math.PI * 0.5, 0, 0);
  const mid = quatSlerp(quatIdentity(), a, b, 0.5);
  const len = Math.hypot(mid.x, mid.y, mid.z, mid.w);
  assert.ok(Math.abs(len - 1) < 1e-6);
  const expected = quatFromEulerYXZ(quatIdentity(), Math.PI * 0.25, 0, 0);
  assert.ok(Math.abs(mid.y - expected.y) < 1e-5);
});

test('frustum culling matches between WebGL2 and WebGPU clip-Z conventions', () => {
  const camGl = new Camera3D({ position: vec3(0, 4, 12), target: vec3(0, 0, 0), near: 1, far: 40 });
  const camGpu = new Camera3D({ position: vec3(0, 4, 12), target: vec3(0, 0, 0), near: 1, far: 40 });
  camGl.sync('webgl2', 16 / 9);
  camGpu.sync('webgpu', 16 / 9);

  const testPoints: readonly [number, number, number, boolean][] = [
    [0, 0, 0, true],
    [0, 0, 11.5, false], // closer than near=1 (camera at z=12)
    [0, 0, -45, false], // beyond far=40
    [25, 0, 0, false], // outside right plane
    [-25, 0, 0, false], // outside left plane
  ];

  for (const [x, y, z, expected] of testPoints) {
    assert.equal(frustumIntersectsSphere(camGl.frustum, x, y, z, 0.25), expected, `GL point (${x},${y},${z})`);
    assert.equal(frustumIntersectsSphere(camGpu.frustum, x, y, z, 0.25), expected, `GPU point (${x},${y},${z})`);
  }

  const f = frustumFromViewProjection(frustumCreate(), camGpu.viewProjectionMatrix, 'webgpu');
  const box = aabb3Transform(
    { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 },
    { minX: -1, minY: -1, minZ: -1, maxX: 1, maxY: 1, maxZ: 1 },
    mat4ComposeTRS(mat4Create(), vec3(0, 0, 0), quatIdentity(), vec3(1, 1, 1)),
  );
  assert.equal(frustumIntersectsAabb(f, box), true);
});

test('Camera3D screenToRay and worldToScreen round-trip accurately on both backends', () => {
  for (const mode of ['webgl2', 'webgpu'] as const) {
    const cam = new Camera3D({ position: vec3(6, 8, 12), target: vec3(0, 1, 0), near: 0.2, far: 120 });
    cam.sync(mode, 960 / 600);

    const target = vec3(1.5, 0, -2.25);
    const projected = vec3();
    assert.equal(cam.worldToScreen(target, 960, 600, projected), true);

    const ray = { origin: vec3(), direction: vec3() };
    cam.screenToRay(projected.x, projected.y, 960, 600, ray);

    const hit = vec3();
    const t = rayIntersectGroundPlane(ray, 0, hit);
    assert.ok(t > 0);
    assert.ok(Math.abs(hit.x - target.x) < 1e-3, `${mode} hit.x=${hit.x}`);
    assert.ok(Math.abs(hit.z - target.z) < 1e-3, `${mode} hit.z=${hit.z}`);

    const boxHit = rayIntersectAabb(ray, {
      minX: target.x - 0.5,
      minY: -0.5,
      minZ: target.z - 0.5,
      maxX: target.x + 0.5,
      maxY: 0.5,
      maxZ: target.z + 0.5,
    });
    assert.ok(boxHit > 0);
  }
});

test('Node3D lazy world matrix propagates parent moves without eager descendant walks', () => {
  const root = new Node3D('root');
  const child = new Node3D('child');
  root.addChild(child);

  root.transform.setPosition(10, 0, 0);
  child.transform.setPosition(0, 5, 0);

  let w = child.getWorldMatrix();
  assert.equal(w[12], 10);
  assert.equal(w[13], 5);

  const v1 = child.transform.worldVersion;
  // Re-reading without mutation should not advance version
  child.getWorldMatrix();
  assert.equal(child.transform.worldVersion, v1);

  // Moving parent lazily invalidates child on next getWorldMatrix()
  root.transform.setPosition(25, 2, -3);
  w = child.getWorldMatrix();
  assert.equal(w[12], 25);
  assert.equal(w[13], 7);
  assert.equal(w[14], -3);
  assert.ok(child.transform.worldVersion > v1);
});

test('DirtyRangeTracker coalesces contiguous 64-slot blocks and collapses scattered > maxRuns', () => {
  const tracker = new DirtyRangeTracker(64, 4);
  tracker.ensureCapacity(8192);

  // Two disjoint blocks (0..63 and 128..191) -> 2 ranges
  tracker.markSlot(5);
  tracker.markSlot(42);
  tracker.markSlot(130);
  let res = tracker.consume(8192);
  assert.equal(res.count, 2);
  assert.deepEqual(res.ranges[0], { start: 0, count: 64 });
  assert.deepEqual(res.ranges[1], { start: 128, count: 64 });

  // Consuming again without dirty marks yields 0 ranges
  res = tracker.consume(8192);
  assert.equal(res.count, 0);

  // 5 disjoint blocks exceeds maxRuns=4 -> collapses to 1 covering range
  tracker.markSlot(0);
  tracker.markSlot(200);
  tracker.markSlot(400);
  tracker.markSlot(600);
  tracker.markSlot(800);
  res = tracker.consume(8192);
  assert.equal(res.count, 1);
  assert.equal(res.ranges[0]!.start, 0);
  assert.equal(res.ranges[0]!.count, Math.ceil(801 / 64) * 64);
});

test('persistent and repacked instance buffers cover complete GPU texture rows at every capacity', () => {
  const camera = new Camera3D();
  camera.sync('webgl2');

  for (const capacity of [0, 1, 16, 31, 32, 63, 64, 65, 127, 129]) {
    const layer = new InstancedLayer3D(createQuad3D(), {
      initialCapacity: capacity,
      uploadStrategy: 'repack',
      frustumCulling: false,
    });

    for (let i = 0; i < capacity; i++) {
      layer.add({ position: vec3(i, 0, 0) });
    }

    layer.prepareVisibility(camera);
    const neededFloats = Math.ceil(capacity / 64) * 64 * INSTANCE_FLOATS;
    assert.ok(layer.instanceData.length >= neededFloats, `persistent capacity ${capacity}`);
    assert.ok(layer.repackData.length >= neededFloats, `repack capacity ${capacity}`);

    for (let i = 0; i < capacity; i++) {
      assert.equal(layer.repackData[i * INSTANCE_FLOATS + 3], i);
    }

    if (capacity > 0) {
      layer.clear();
      layer.add({ position: vec3(9, 8, 7) });
      layer.prepareVisibility(camera);
      assert.equal(layer.repackData[3], 9);
      assert.ok(layer.repackData.length >= 64 * INSTANCE_FLOATS);
    }
  }
});

console.log(`All ${passed} spatial-next Node unit tests PASSED.`);
