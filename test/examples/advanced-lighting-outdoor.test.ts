import { Signal } from '@codexo/exojs';
import { Box3 } from '@codexo/exojs/math';
import { InstancedMesh3D, Mesh3D } from '@codexo/exojs/rendering/3d';
import { afterEach, describe, expect, test } from 'vitest';

import { AdvancedLightingScene } from '../../examples/shared/advanced-lighting.ts';
import { lightingScenarioKind, lightingScenarios } from '../../scripts/qualification/lighting/contracts';

const scenes: AdvancedLightingScene[] = [];

const createScene = (kind: 'interior' | 'outdoor'): AdvancedLightingScene => {
  const scene = new AdvancedLightingScene(kind, false);
  Object.defineProperty(scene, 'app', {
    value: {
      width: 1280,
      height: 720,
      input: {
        onPointerMove: new Signal(),
        onPointerUp: new Signal(),
        onPointerCancel: new Signal(),
        onMouseWheel: new Signal(),
      },
    },
  });
  scenes.push(scene);
  scene.motion = 'static';
  scene.deterministic = true;
  scene.init();

  return scene;
};

const fixture = (scene: AdvancedLightingScene) => ({
  camera: Array.from(scene.camera.getWorldMatrix().elements),
  sun: {
    direction: [scene.environment.sunDirection.x, scene.environment.sunDirection.y, scene.environment.sunDirection.z],
    color: [...scene.environment.sunColor],
    intensity: scene.environment.sunIntensity,
  },
  sky: [...scene.environment.skyAmbient],
  ground: [...scene.environment.groundAmbient],
  ambient: scene.environment.ambientIntensity,
  pointLights: scene.environment.pointLights.map(light => ({
    position: [light.position.x, light.position.y, light.position.z],
    color: [...light.color],
    intensity: light.intensity,
    radius: light.radius,
  })),
  surfaces: scene.world.children.map(node => {
    if (!(node instanceof Mesh3D) && !(node instanceof InstancedMesh3D)) {
      throw new Error('The outdoor fixture requires native mesh geometry.');
    }

    return {
      matrix: Array.from(node.getWorldMatrix().elements),
      vertices: Array.from(node.geometry.vertices),
      indices: Array.from(node.geometry.indices),
      instances: node instanceof InstancedMesh3D ? Array.from(node.instanceData) : null,
      material: {
        color: node.material.color,
        emissive: node.material.emissive,
        specular: node.material.specular,
        unlit: node.material.unlit,
        opacity: node.material.opacity,
        transparency: node.material.transparency,
      },
    };
  }),
});

afterEach(() => {
  for (const scene of scenes.splice(0)) {
    scene.destroy();
    scene._teardownInternals();
    expect(scene.world.destroyed).toBe(true);
    expect(scene.view.texture.destroyed).toBe(true);
    expect(scene.illumination.destroyed).toBe(true);
  }
});

describe('outdoor spatial lighting qualification fixture', () => {
  test('constructs open terrain, grounded vegetation and bounded emissive surfaces independently of the interior', () => {
    const outdoor = createScene('outdoor');
    const interior = createScene('interior');
    const meshes = outdoor.world.children.filter((node): node is Mesh3D => node instanceof Mesh3D);
    const populations = outdoor.world.children.filter((node): node is InstancedMesh3D => node instanceof InstancedMesh3D);
    expect(() => outdoor.environment.validate()).not.toThrow();
    expect(outdoor.environment.sunIntensity).toBeGreaterThan(interior.environment.sunIntensity);
    expect(outdoor.environment.skyAmbient[2]).toBeGreaterThan(outdoor.environment.groundAmbient[2]);
    expect(outdoor.environment.shadowEnabled).toBe(true);
    expect(meshes).toHaveLength(38);
    expect(populations.map(node => [node.label, node.activeCount])).toEqual([
      ['outdoor-flagstones', 18],
      ['outdoor-shrubs', 12],
    ]);

    const tallSpans = (values: readonly Mesh3D[]): Mesh3D[] =>
      values.filter(mesh => {
        const bounds = mesh.getWorldBounds(new Box3());

        return bounds.max.y - bounds.min.y > 2 && Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z) > 6;
      });
    expect(tallSpans(meshes)).toHaveLength(0);
    expect(tallSpans(interior.world.children.filter((node): node is Mesh3D => node instanceof Mesh3D))).toHaveLength(2);

    const trunks = meshes.filter(mesh => mesh.geometry.label === 'cylinder' && mesh.getWorldBounds(new Box3()).min.y < 0.11);
    expect(trunks).toHaveLength(6);

    for (const trunk of trunks) {
      expect(trunk.getWorldBounds(new Box3()).min.y).toBeCloseTo(0.1, 5);
    }

    const emitters = meshes.filter(mesh => mesh.material.emissive > 0);
    expect(emitters).toHaveLength(3);
    expect(new Set(emitters.map(mesh => mesh.material.color)).size).toBe(3);

    for (const emitter of emitters) {
      const bounds = emitter.getWorldBounds(new Box3());
      expect(Number.isFinite(emitter.material.emissive)).toBe(true);
      expect(emitter.material.emissive).toBeGreaterThan(1);
      expect(bounds.max.x - bounds.min.x).toBeLessThan(2);
      expect(bounds.max.z - bounds.min.z).toBeLessThan(1);
      expect(bounds.min.y).toBeGreaterThan(0.1);
    }
  });

  test('keeps native geometry, emission, camera and the three direct lights fixed across comparison arms and static frames', () => {
    const scene = createScene('outdoor');
    const before = fixture(scene);
    expect(before.pointLights).toHaveLength(3);

    for (const arm of ['direct', 'ray-march', 'visibility-bitmask'] as const) {
      scene.illumination.enabled = arm !== 'direct';
      scene.illumination.technique = arm === 'visibility-bitmask' ? 'visibility-bitmask' : 'ray-march';
      scene.setFrame(600);
      expect(fixture(scene)).toEqual(before);
    }
  });

  test('includes the distinct outdoor case in the spatial measurement matrix', () => {
    // interior-many-lights runs its own point-light arms instead of the GI comparison matrix.
    const spatial = lightingScenarios.filter(
      scenario => lightingScenarioKind(scenario) === 'spatial' && scenario !== 'interior-many-lights',
    );
    expect(spatial).toContain('outdoor-static');
    expect(new Set(spatial).size).toBe(spatial.length);
    expect(spatial.length * 2 * 3 * 2 * 2 * 3).toBe(576);
  });
});
