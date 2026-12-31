import { Matrix4 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';

import {
  createLightingReferenceScenes,
  referenceAngularMeasure,
  referenceBitmaskModel,
  referenceCameraPosition,
  referenceCapture,
  referenceDiffuse,
  referencePixel,
  referenceProject,
  referenceProjectedRayModel,
  referenceQuad,
  referenceRectangleFactor,
  referenceSliceIntegral,
  referenceTrace,
} from '../../../scripts/qualification/lighting/reference';
import gates from '../../../scripts/qualification/lighting/selection-gates.json';

describe('independent diffuse transport references', () => {
  test('matches the closed-form parallel rectangular emitter view factor', () => {
    const emission = [4, 1, 0.25] as const;
    const surfaces = referenceQuad([0, 2, 0], [1, 0, 0], [0, 0, 1], emission);
    const factor = referenceRectangleFactor(1, 1, 2);
    const estimate = referenceDiffuse(surfaces, [0, 0, 0], [0, 1, 0], 65536);

    for (let channel = 0; channel < 3; channel++) {
      expect(Math.abs(estimate.incoming[channel] - emission[channel] * factor)).toBeLessThan(0.004);
    }
  });

  test('preserves constant HDR radiance and counts all missed directions', () => {
    expect(referenceDiffuse([], [0, 0, 0], [0, 1, 0], 4096, Infinity, [4, 0.25, 1])).toEqual({
      incoming: [4, 0.25, 1],
      visibility: 1,
      samples: 4096,
    });
  });

  test('a thin opaque surface blocks radiance and a back-facing emitter stays dark', () => {
    const emitter = referenceQuad([0, 2, 0], [1, 0, 0], [0, 0, 1], [4, 1, 0.25]);
    const blocker = referenceQuad([0, 1, 0], [2, 0, 0], [0, 0, 2]);
    const estimate = referenceDiffuse([...emitter, ...blocker], [0, 0, 0], [0, 1, 0], 4096);
    expect(estimate.incoming).toEqual([0, 0, 0]);
    expect(referenceTrace(emitter, [0, 3, 0], [0, -1, 0])?.radiance).toEqual([0, 0, 0]);
    expect(referenceTrace(emitter, [0, 0, 0], [0, 1, 0])?.radiance).toEqual([4, 1, 0.25]);
  });

  test.each([-Math.PI / 2, -1, -0.3, 0, 0.3, 1, Math.PI / 2])(
    'numerical angular integration agrees with hemisphere normalization at %s',
    angle => {
      const integrated = referenceAngularMeasure(angle, angle - Math.PI / 2, angle + Math.PI / 2, 8192);
      const expected = Math.cos(angle) + angle * Math.sin(angle);
      expect(integrated).toBeCloseTo(expected, 6);
    },
  );
});

describe('projected estimator selection against independent geometry', () => {
  test.each(Object.entries(gates.relativeL1Limits))('satisfies the fixed center receiver gate for %s', (name, threshold) => {
    const scene = createLightingReferenceScenes().find(candidate => candidate.name === name)!;
    const [width, height] = gates.captureResolution;
    const snapshot = referenceCapture(scene, width, height);
    const [u, v] = referenceProject(scene.camera, scene.probes[0].position);
    const x = Math.floor(u * width);
    const y = Math.floor(v * height);
    const receiver = referencePixel(snapshot, x, y)!;
    const exact = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, gates.referenceSamples, gates.radius);
    const estimate = referenceProjectedRayModel(snapshot, x, y, {
      radius: gates.radius,
      thickness: gates.thickness,
      rays: 64,
      steps: 128,
      slices: 6,
    });
    const magnitude = exact.incoming.reduce((sum, value) => sum + value, 0);
    const error = estimate.incoming.reduce((sum, value, channel) => sum + Math.abs(value - exact.incoming[channel]), 0) / magnitude;
    expect(error).toBeLessThanOrEqual(threshold);
    expect(estimate.incoming.every(value => Number.isFinite(value) && value >= 0)).toBe(true);
    expect(estimate.visibility).toBeGreaterThanOrEqual(0);
    expect(estimate.visibility).toBeLessThanOrEqual(1);
  });

  test('a captured opaque blocker contributes no hidden source radiance', () => {
    const scene = createLightingReferenceScenes().find(candidate => candidate.name === 'occluder-closed')!;
    const [width, height] = gates.captureResolution;
    const snapshot = referenceCapture(scene, width, height);
    const [u, v] = referenceProject(scene.camera, scene.probes[0].position);
    const estimate = referenceProjectedRayModel(snapshot, Math.floor(u * width), Math.floor(v * height), {
      radius: gates.radius,
      thickness: gates.thickness,
      rays: 64,
      steps: 128,
      slices: 6,
    });
    expect(estimate.incoming).toEqual([0, 0, 0]);
  });

  test('an edge-on wall can be absent from identical first-layer images while changing true transport', () => {
    const scene = createLightingReferenceScenes().find(candidate => candidate.name === 'thin-wall')!;
    const withoutWall = { ...scene, surfaces: scene.surfaces.filter(surface => Math.abs(surface.normal[0]) < 0.5) };
    const a = referenceCapture(scene, 96, 64);
    const b = referenceCapture(withoutWall, 96, 64);
    expect(a.depth.every((value, index) => value === b.depth[index])).toBe(true);
    expect(a.normals.every((value, index) => value === b.normals[index])).toBe(true);
    expect(a.radiance.every((value, index) => value === b.radiance[index])).toBe(true);
    expect(referenceDiffuse(scene.surfaces, [-0.8, 0, 0], [0, 1, 0], 65536, 6).incoming).toEqual([0, 0, 0]);
    expect(referenceDiffuse(withoutWall.surfaces, [-0.8, 0, 0], [0, 1, 0], 65536, 6).incoming[0]).toBeGreaterThan(0.1);
  });
});

describe('visibility-bitmask angular decomposition against exact geometry', () => {
  // Fully visible 2 x 2 diffuse wall at distance 1 in front of an upward-facing receiver.
  const wall = referenceQuad([0, 1, -1], [1, 0, 0], [0, 1, 0], [1, 1, 1]);
  const exact = referenceDiffuse(wall, [0, 0, 0], [0, 1, 0], 65536).incoming[0];

  test.each([85, 75, 60, 45, 30, 15])('stays within 3%% of the wall irradiance at a %i degree camera pitch', pitch => {
    const angle = (pitch * Math.PI) / 180;
    const estimate = referenceSliceIntegral(wall, [0, 0, 0], [0, 1, 0], [0.3, 4 * Math.sin(angle), 4 * Math.cos(angle)], 32);
    expect(Math.abs(estimate[0] / exact - 1)).toBeLessThanOrEqual(0.03);
  });

  test('a back-facing sender occludes without contributing radiance', () => {
    const backFacing = referenceQuad([0, 1, -1], [0, 1, 0], [1, 0, 0], [1, 1, 1]);
    const hidden = referenceQuad([0, 1, -2], [3, 0, 0], [0, 3, 0], [5, 5, 5]);
    expect(referenceDiffuse([...backFacing, ...hidden], [0, 0, 0], [0, 1, 0], 4096).incoming[0]).toBeGreaterThan(0);
    expect(referenceSliceIntegral(backFacing, [0, 0, 0], [0, 1, 0], [0, 3, 3], 16)).toEqual([0, 0, 0]);
    const blocked = referenceSliceIntegral([...backFacing, ...hidden], [0, 0, 0], [0, 1, 0], [0, 3, 3], 16);
    const open = referenceSliceIntegral(hidden, [0, 0, 0], [0, 1, 0], [0, 3, 3], 16);
    expect(blocked[0]).toBeLessThan(open[0]);
  });
});

describe('experimental visibility-bitmask estimator', () => {
  // Experimental bounds at the high profile: these do not meet the 5% one-bounce acceptance gate.
  const high = { radius: 6, thickness: 0.15, rays: 0, slices: 8, steps: 256 };
  const scenes = createLightingReferenceScenes();

  const centerError = (name: string): number => {
    const scene = scenes.find(candidate => candidate.name === name)!;
    const snapshot = referenceCapture(scene, 1280, 720);
    const [u, v] = referenceProject(scene.camera, scene.probes[0].position);
    const x = Math.floor(u * 1280);
    const y = Math.floor(v * 720);
    const receiver = referencePixel(snapshot, x, y)!;
    const exact = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, 16384, high.radius).incoming;
    const estimate = referenceBitmaskModel(snapshot, x, y, high).incoming;

    return (
      estimate.reduce((sum, value, channel) => sum + Math.abs(value - exact[channel]), 0) / exact.reduce((sum, value) => sum + value, 0)
    );
  };

  test.each(['parallel-area-emitter', 'colored-interior'])('keeps the %s center receiver within 20%', name => {
    expect(centerError(name)).toBeLessThanOrEqual(0.2);
  });

  test('a captured closed blocker contributes no source radiance', () => {
    const scene = scenes.find(candidate => candidate.name === 'occluder-closed')!;
    const snapshot = referenceCapture(scene, 1280, 720);

    for (const probe of scene.probes) {
      const [u, v] = referenceProject(scene.camera, probe.position);
      expect(referenceBitmaskModel(snapshot, Math.floor(u * 1280), Math.floor(v * 720), high).incoming).toEqual([0, 0, 0]);
    }
  });
});

describe('native camera inputs against an independent lighting reconstruction', () => {
  test.each([
    { projection: 'perspective', far: 100 },
    { projection: 'perspective', far: Infinity },
    { projection: 'orthographic', far: 100 },
  ] as const)('reconstructs positive linear depth for $projection and far=$far', ({ projection, far }) => {
    const eye = [3, 2, 5] as const;
    const target = [-1, 0.4, -2] as const;
    const settings = { eye, target, projection, fovY: 1.1, orthoHeight: 8, aspect: 1.6 };
    const camera = new Camera3D({
      projection,
      position: { x: eye[0], y: eye[1], z: eye[2] },
      target: { x: target[0], y: target[1], z: target[2] },
      fovY: settings.fovY,
      orthoHeight: settings.orthoHeight,
      aspect: settings.aspect,
      near: 0.2,
      far,
    });

    for (const backend of ['webgl2', 'webgpu'] as const) {
      camera.sync(backend);
      const inverse = new Matrix4().copy(camera.viewProjectionMatrix).invert();

      for (const [u, v, depth] of [
        [0.1, 0.2, 1],
        [0.5, 0.5, 7],
        [0.82, 0.74, 30],
      ]) {
        const expected = referenceCameraPosition(settings, u, v, depth);
        const a = inverse.transformPoint(new Vector3(u * 2 - 1, 1 - v * 2, backend === 'webgl2' ? -1 : 0), new Vector3());
        const b = inverse.transformPoint(new Vector3(u * 2 - 1, 1 - v * 2, 0.5), new Vector3());
        const line = b.subtract(a);
        const offset =
          (depth -
            a
              .clone()
              .subtract(new Vector3(...eye))
              .dot(camera.forward)) /
          line.dot(camera.forward);
        const actual = a.addScaledVector(line, offset);
        expect(actual.x).toBeCloseTo(expected[0], 9);
        expect(actual.y).toBeCloseTo(expected[1], 9);
        expect(actual.z).toBeCloseTo(expected[2], 9);
      }
    }

    camera.destroy();
  });
});
