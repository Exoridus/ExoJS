// Lighting setups and the places they belong to.
import type { GltfInstance, GltfModel } from '@codexo/exojs/gltf';
import { PointLight3D, type SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Geometry3D, Mesh3D, Node3D } from '@codexo/exojs/spatial';
import { PbrEnvironment } from '@codexo/exojs/spatial/pbr';
import { assets } from '@codexo/exojs-assets';

import type { Library } from './character.js';
import { asWorld, type FigureCapsules, WorldMaterial } from './shading.js';
import type { Vec3 } from './types.js';
import type { Fire } from './vfx.js';
import type { WorldStage } from './world.js';

export type StageName = 'court' | 'dusk' | 'studio' | 'inspect';

interface Grade {
  exposure: number;
  vignette: number;
  tint: Vec3;
  contrast: number;
  saturation: number;
  glow?: number;
}

export interface Stage extends WorldStage {
  name: StageName;
  root: Node3D;
  spawn: Vec3;
  heading: number;
  light: PbrEnvironment;
  look: Grade;
  penumbra: number;
  sunny?: boolean;
  fires?: Fire[];
  ground?: GltfInstance;
  sky?: GltfInstance;
  dispose(): void;
}

interface Layout {
  colliders: Stage['colliders'];
  braziers: Vec3[];
  crates: Array<[number, number, number, number]>;
  crate: Vec3;
}

interface Skies {
  day: { sun: Vec3; power: Vec3 };
  dusk: { sun: Vec3; power: Vec3 };
}

const lights = {
  studio: assets.models.meridianLightStudio,
  inspect: assets.models.meridianLightStudio,
  court: assets.models.meridianLightDay,
  dusk: assets.models.meridianLightDusk,
};

const half = (h: number): number => {
  const e = (h >> 10) & 31,
    m = h & 1023,
    v = e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024);

  return h & 32768 ? -v : v;
};

/** Interleaved position, normal, texture coordinate, colour. */
export const mesh = (data: number[], index: number[], label: string): Geometry3D =>
  new Geometry3D(new Float32Array(data), data.length / 12 > 65535 ? new Uint32Array(index) : new Uint16Array(index), label);

const loadEnvironment = async (library: Library, name: StageName, size: number): Promise<PbrEnvironment> => {
  const raw = new Uint16Array((await library.loader.load(lights[name])) as ArrayBuffer),
    data = new Float32Array(raw.length);

  for (let i = 0; i < raw.length; i++) {
    data[i] = half(raw[i]);
  }

  return new PbrEnvironment(
    { width: 512, height: 256, data, channels: 3 },
    { irradianceSize: 32, specularSize: size, sampleCount: 96, brdfSize: 64 },
  );
};

/** A seamless photo backdrop: floor, fillet and wall in one sweep. */
const cyclorama = (radius = 24, wall = 19, fillet = 18) => {
  const profile: Array<[number, number, number, number]> = [[0, 0, 0, 1]];

  for (let i = 1; i <= 24; i++) {
    profile.push([(radius - fillet) * (i / 24), 0, 0, 1]);
  }

  for (let i = 1; i <= 40; i++) {
    const a = ((i / 40) * Math.PI) / 2;
    profile.push([radius - fillet + Math.sin(a) * fillet, fillet - Math.cos(a) * fillet, -Math.sin(a), Math.cos(a)]);
  }

  profile.push([radius, wall, -1, 0]);
  const data: number[] = [],
    index: number[] = [],
    n = 96;

  for (let j = 0; j <= n; j++) {
    const a = (j / n) * Math.PI * 2,
      c = Math.cos(a),
      s = Math.sin(a);

    for (const [r, y, nr, ny] of profile) {
      data.push(c * r, y, s * r, c * nr, ny, s * nr, (c * r) / 3, (s * r) / 3, 1, 1, 1, 1);
    }
  }

  const m = profile.length;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < m - 1; i++) {
      const k = j * m + i;
      index.push(k, k + m, k + 1, k + 1, k + m, k + m + 1);
    }
  }

  return mesh(data, index, 'cyclorama');
};

interface StageContext {
  library: Library;
  environment: SpatialEnvironment;
  capsules: FigureCapsules;
  quality: string | null;
}

export const createStage = async (name: StageName, { library, environment: env, capsules, quality }: StageContext): Promise<Stage> => {
  const root = new Node3D(`stage ${name}`),
    stage = { name, root, spawn: [0, 0, 0], heading: 0, colliders: [], penumbra: 0.4 } as unknown as Stage;
  const own: Array<{ destroy(): void }> = [];
  const size = quality === 'low' ? 64 : 128;
  // Asked for before the light is prepared, so that the largest file of a place is first in line.
  const day = name === 'court',
    outdoors = day || name === 'dusk';
  const outside = outdoors
    ? Promise.all([
        library.loadModel(assets.models.meridianCourtyard, () => 'world'),
        library.loadModel(day ? assets.models.meridianSkyDay : assets.models.meridianSkyDusk, () => 'sky'),
        library.loadModel(assets.models.meridianCrate, () => 'prop'),
        library.loader.load(assets.models.meridianCourtyardLayout),
        library.loader.load(assets.models.meridianSkies),
      ])
    : null;
  // Awaited only below: a file that fails before that must not surface as unhandled.
  outside?.catch(() => undefined);
  stage.light = await loadEnvironment(library, name, size);
  env.pointLights.length = 0;
  env.fogDensity = 0;
  env.ambientIntensity = 0;
  env.shadowEnabled = true;
  env.shadowBias = 0.0022;
  Object.assign(env.sun, { shadowExtent: 3.2, shadowDistance: 14, shadowNear: 1, shadowFar: 30 });

  if (name === 'studio' || name === 'inspect') {
    const inspect = name === 'inspect';
    stage.light.intensity = inspect ? 1.15 : 0.55;
    stage.light.rotation = inspect ? 0 : 2.2;
    const sweep = cyclorama(),
      paint = new WorldMaterial(
        { baseColorFactor: inspect ? [0.42, 0.42, 0.42, 1] : [0.075, 0.077, 0.082, 1], roughnessFactor: 0.88, environment: stage.light },
        capsules,
        library.shaders,
      );
    root.addChild(new Mesh3D(sweep, paint));
    own.push(paint, sweep);
    env.sun.direction.set(-0.55, 0.78, 0.72);
    env.sun.color = [1, 0.955, 0.9];
    env.sun.intensity = inspect ? 2.2 : 3.4;

    if (!inspect) {
      env.pointLights.push(
        new PointLight3D({ position: { x: 2.6, y: 2.7, z: -2.6 }, color: [0.62, 0.78, 1], intensity: 15, radius: 7 }),
        new PointLight3D({ position: { x: -2.9, y: 2.2, z: -2.2 }, color: [1, 0.78, 0.55], intensity: 9, radius: 7 }),
      );
    }

    stage.look = { exposure: inspect ? 0.92 : 1.12, vignette: inspect ? 0.05 : 0.45, tint: [1, 1, 1], contrast: 1.16, saturation: 1.1 };
    stage.penumbra = 0.55;
  }

  // Destroying the nodes leaves materials and geometry alive; what this place made itself goes with it.
  stage.dispose = () => {
    root.destroy();

    for (const r of own) {
      r.destroy();
    }

    env.pointLights.length = 0;
    stage.light.destroy();
  };

  if (outside) {
    const [yard, sky, crate, plan, skies] = (await outside.catch((error: unknown) => {
      stage.dispose();

      throw error;
    })) as [GltfModel, GltfModel, GltfModel, Layout, Skies];

    for (const m of yard.materials) {
      asWorld(m, capsules, library.shaders);
      m.environment = stage.light;
    }

    stage.ground = yard.instantiate({ name: 'courtyard' });
    stage.sky = sky.instantiate({ name: 'sky' });

    for (const m of sky.materials) {
      m.castShadow = false;
      m.receiveShadow = false;
    }

    root.addChild(stage.ground, stage.sky);
    Object.assign(stage, {
      colliders: plan.colliders,
      crates: plan.crates,
      crateHalf: plan.crate,
      spawn: [0, 0, 5.5],
      heading: Math.PI,
      sunny: day,
    });
    stage.crateModel = crate;

    for (const m of crate.materials) {
      m.environment = stage.light;
    }

    const s = skies[day ? 'day' : 'dusk'],
      top = Math.max(...s.power);
    env.sun.direction.set(...(day ? s.sun : ([-0.35, 0.8, 0.5] as Vec3)));
    env.sun.color = day ? (s.power.map(v => v / top) as Vec3) : [0.45, 0.58, 1];
    env.sun.intensity = day ? top * 1.75 : 0.35;
    Object.assign(env.sun, { shadowExtent: 11, shadowDistance: 34, shadowNear: 1, shadowFar: 70 });
    stage.light.intensity = day ? 0.95 : 0.55;
    // Fire bowls: lit from the start at dusk, by hand during the day.
    const fires: Fire[] = plan.braziers.map((p, i) => ({
      at: p,
      lit: !day && i < 2,
      gain: day ? 0.3 : 1,
      power: 0,
      seed: i * 1.7,
      light: new PointLight3D({ position: { x: p[0], y: p[1] + 0.45, z: p[2] }, color: [1, 0.52, 0.2], intensity: 0, radius: 11 }),
    }));
    stage.fires = fires;

    for (const f of fires) {
      env.pointLights.push(f.light);
    }

    stage.look = day
      ? { exposure: 0.76, vignette: 0.24, tint: [1.03, 1, 0.95], contrast: 1.2, saturation: 1.16, glow: 0.3 }
      : { exposure: 0.8, vignette: 0.38, tint: [1.02, 1, 0.99], contrast: 1.16, saturation: 1.12, glow: 0.4 };
    stage.penumbra = day ? 0.35 : 0.8;
  }

  env.groundAmbient = [stage.penumbra, 0, 0];
  env.skyAmbient = [1, 1, 1];

  return stage;
};
