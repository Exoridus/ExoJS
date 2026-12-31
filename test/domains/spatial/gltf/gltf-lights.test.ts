import { describe, expect, test } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { PointLight3D } from '#lighting/3d/PointLight3D';
import { PunctualLight3D } from '#lighting/3d/PunctualLight3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialLightAssignment, spatialLightRecordTexel } from '#lighting/3d/SpatialLightAssignment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { enableClusteredLights } from '#rendering/3d/clustered-lights/enableClusteredLights';
import { Node3D } from '#rendering/3d/Node3D';
import {
  ClusteredSpatialLightAssignment,
  spatialLightClusterCount,
} from '#rendering/3d/rendering/lightAssignment/ClusteredSpatialLightAssignment';

import { createGltfLoader } from './gltfTestData';

const extension = 'KHR_lights_punctual';

const source = (lights: unknown[], light = 0) => ({
  json: {
    asset: { version: '2.0' },
    extensionsUsed: [extension],
    extensionsRequired: [extension],
    extensions: { [extension]: { lights } },
    nodes: [
      { children: [1, 2], scale: [2, 3, 4], translation: [1, 0, 0] },
      { translation: [0, 1, 2], extensions: { [extension]: { light } } },
      { extensions: { [extension]: { light } } },
      { extensions: { [extension]: { light } } },
    ],
    scenes: [{ nodes: [0] }, { nodes: [3] }],
  },
});

describe('KHR_lights_punctual', () => {
  test.each([
    [[], '.lights'],
    [[{}], '.type'],
    [[{ type: 'ambient' }], '.type'],
    [[{ type: 'point', color: [1, 1, 1.1] }], '.color'],
    [[{ type: 'point', color: [0, 1] }], '.color'],
    [[{ type: 'point', intensity: -1 }], '.intensity'],
    [[{ type: 'point', range: 0 }], '.range'],
    [[{ type: 'directional', range: 2 }], '.range'],
    [[{ type: 'point', spot: {} }], '.spot'],
    [[{ type: 'spot' }], '.spot'],
    [[{ type: 'spot', spot: { innerConeAngle: -1 } }], '.innerConeAngle'],
    [[{ type: 'spot', spot: { outerConeAngle: 2 } }], '.outerConeAngle'],
    [[{ type: 'spot', spot: { innerConeAngle: 1, outerConeAngle: 1 } }], '.outerConeAngle'],
  ] as const)('rejects malformed light definitions at the source path %j', async (lights, path) => {
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source: source([...lights]) })).rejects.toThrow(path);
    } finally {
      loader.destroy();
    }
  });

  test('checks source references before creating native lights', async () => {
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source: source([{ type: 'point' }], 1) })).rejects.toThrow(
        'nodes[1].extensions.KHR_lights_punctual.light',
      );
    } finally {
      loader.destroy();
    }
  });

  test('owns only lights in the selected scene, follows hierarchy changes and releases registrations by identity', async () => {
    const loader = createGltfLoader();
    const env = new SpatialEnvironment();
    const owner = new Node3D();
    const original = new PunctualLight3D('directional', owner);
    env.punctualLights.push(original);

    try {
      const model = await loader.load({ type: GltfAssetType, source: source([{ type: 'spot', range: 6, spot: {} }]) });
      expect(model.diagnostics).toHaveLength(0);
      expect(model.lights[0]).toMatchObject({
        type: 'spot',
        intensity: 1,
        color: [1, 1, 1],
        range: 6,
        spot: { innerConeAngle: 0, outerConeAngle: Math.PI / 4 },
      });
      const first = model.instantiate({ environment: env });
      const second = model.instantiate({ scene: 1, environment: env });
      const unbound = model.instantiate();
      expect(unbound.lights).toHaveLength(2);
      expect(first.lights.map(light => light.nodeIndex)).toEqual([1, 2]);
      expect(second.lights.map(light => light.nodeIndex)).toEqual([3]);
      const light = first.lights[0]!.light;
      expect(env.punctualLights).toEqual([original, light, first.lights[1]!.light, second.lights[0]!.light]);
      expect(light.position).toMatchObject({ x: 1, y: 3, z: 8 });
      expect(light.direction.z).toBe(-1);
      first.rotation.set(0, Math.SQRT1_2, 0, Math.SQRT1_2);
      expect(light.position.x).toBeCloseTo(8);
      expect(light.direction.x).toBeCloseTo(-1);
      expect(light.range).toBe(6);
      light.color[0] = 0;
      expect(first.lights[1]!.light.color[0]).toBe(1);
      expect(second.lights[0]!.light.color[0]).toBe(1);
      first.nodes[1]!.destroy();
      expect(env.punctualLights).not.toContain(light);
      first.destroy();
      expect(env.punctualLights).toEqual([original, second.lights[0]!.light]);
      second.destroy();
      unbound.destroy();
      expect(env.punctualLights).toEqual([original]);
    } finally {
      loader.destroy();
      owner.destroy();
    }
  });

  test('keeps application-tagged point lights on the ordinary point-light path', () => {
    const camera = new Camera3D().sync('webgl2', 1);
    const light = Object.assign(new PointLight3D({ radius: 3 }), { type: 'point' });

    try {
      for (const assignment of [new SpatialLightAssignment(), new ClusteredSpatialLightAssignment()]) {
        assignment.assign(camera, [light], 'clusters');
        expect(new Float32Array(assignment.data.buffer)[spatialLightRecordTexel * 4 + 3]).toBe(3);
      }
    } finally {
      camera.destroy();
    }
  });

  test.each([
    [0, 0.01],
    [0, 0.00001],
    [0.3, 0.3 + Number.EPSILON],
    [0, 1e-30],
  ])('preserves the full inner cone for narrow spot angles %d to %d', (inner, outer) => {
    const node = new Node3D();
    const light = new PunctualLight3D('spot', node);
    light.innerConeAngle = inner;
    light.outerConeAngle = outer;
    const record = new Float32Array(8);
    light._pack(record, 0);
    const scale = record[5]!;
    const threshold = record[6]!;
    const intensity = (chordSquared: number): number => Math.max(0, Math.min(1, 1 + (threshold - chordSquared) * scale)) ** 2;

    expect(Number.isFinite(scale)).toBe(true);
    expect(intensity(0)).toBe(1);
    expect(intensity(Math.fround(4 * Math.sin(inner / 2) ** 2))).toBe(1);
    const edge = Math.fround(4 * Math.sin(outer / 2) ** 2);

    if (edge > threshold) {
      expect(intensity((edge + threshold) / 2)).toBeCloseTo(0.25);
      expect(intensity(edge)).toBeCloseTo(0);
    } else {
      expect(intensity(Math.max(2 ** -126, threshold * (1 + 2 ** -23)))).toBe(0);
    }

    node.destroy();
  });

  test('checks the shared capacity atomically and updates packed inputs in list and cluster modes', async () => {
    const loader = createGltfLoader();
    const camera = new Camera3D().sync('webgl2', 1);
    const env = new SpatialEnvironment();
    env.maxPointLights = 8;
    env.pointLights.push(...Array.from({ length: 7 }, () => new PointLight3D()));

    try {
      const model = await loader.load({ type: GltfAssetType, source: source([{ type: 'spot', spot: {} }]) });
      expect(() => model.instantiate({ environment: env })).toThrow('light limit');
      expect(env.punctualLights).toHaveLength(0);
      enableClusteredLights(env);
      const instance = model.instantiate({ environment: env });
      expect(() => enableClusteredLights(env, { maxPointLights: 8 })).toThrow('more than 8');
      env.pointLights.length = 0;
      env.validate();
      const light = instance.lights[0]!.light;

      for (const assignment of [new SpatialLightAssignment(), new ClusteredSpatialLightAssignment()]) {
        const assign = (): void => assignment.assign(camera, env.punctualLights, 'clusters');
        assign();

        if (!assignment.listMode) {
          expect(assignment.pairs).toBe(2 * spatialLightClusterCount);
        }

        const version = assignment.version;
        assign();
        expect(assignment.version).toBe(version);
        light.innerConeAngle += 0.1;
        assign();
        expect(assignment.version).toBe(version + 1);
        const floats = new Float32Array(assignment.data.buffer);
        const aux = -floats[spatialLightRecordTexel * 4 + 3]! * 4;
        expect(floats[aux + 3]).toBe(0);
        expect(floats[aux + 4]).toBe(2);
        expect(floats[aux + 5]).toBeCloseTo(0.5 / (Math.cos(light.innerConeAngle) - Math.cos(light.outerConeAngle)));
        instance.nodes[1]!.rotation.set(0, 1, 0, 0);
        assign();
        expect(floats[aux + 2]).toBe(1);
        instance.nodes[1]!.rotation.set(0, 0, 0, 1);
      }

      instance.destroy();
    } finally {
      loader.destroy();
      camera.destroy();
    }
  });
});
