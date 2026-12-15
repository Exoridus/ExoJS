/// <reference lib="dom" />

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { type Profiler, Session } from 'node:inspector';
import { cpus } from 'node:os';

import type { Material3D, Mesh3D, Node3D } from '@codexo/exojs/spatial';
import { JSDOM } from 'jsdom';

import type { SpatialPreparation } from '../../../packages/exojs-spatial/src/scene/SpatialPreparation.ts';

export const HIERARCHY_CPU_SCENARIOS = {
  static: 'No mutation; retained no-op preparation.',
  single: 'Translate one living mesh by 0.125 along Z.',
  sparse: 'Translate every hundredth living mesh by 0.125 along Z.',
  full: 'Translate every living mesh by 0.125 along Z.',
  parent: 'Translate the scene root by 0.125 along X.',
  detach: 'Detach and immediately reattach every hundredth living mesh to its original parent.',
  destroy: 'Destroy every hundredth mesh and create its replacement, borrowing the fixture geometry/material.',
  material: 'Toggle opacity on one shared material, notifying every mesh.',
  'sparse-appearance': 'Toggle opacity on every hundredth independently owned per-mesh material.',
  'dense-appearance': 'Toggle opacity on every independently owned per-mesh material.',
  regroup: 'Toggle every hundredth per-mesh material between opaque and cutout.',
  reparent: 'Move every hundredth mesh between its original parent and a translated sibling parent.',
  'geometry-replace': 'Replace every hundredth mesh geometry by alternating two living borrowed geometries.',
  'material-replace': 'Construct and assign new materials to every hundredth mesh, then destroy replaced fixture-owned materials.',
} as const;

export type HierarchyCpuScenario = keyof typeof HIERARCHY_CPU_SCENARIOS;
export type HierarchyCpuShape = 'flat' | 'deep';

export interface HierarchyCpuSettings {
  readonly count: number;
  readonly shape: HierarchyCpuShape;
  readonly repeats: number;
  readonly warmup: number;
  readonly frames: number;
  readonly scenarios: readonly HierarchyCpuScenario[];
  readonly profile: HierarchyCpuScenario | 'cold' | null;
}

type SpatialApi = typeof import('@codexo/exojs/spatial');
type HierarchyApi = Pick<SpatialApi, 'Node3D' | 'Mesh3D' | 'Material3D' | 'createBox3D' | 'createQuad3D'> & {
  readonly SpatialPreparation: typeof SpatialPreparation;
};

export interface HierarchyCpuSample {
  readonly frame: number;
  readonly warmup: boolean;
  readonly mutationMs: number;
  readonly preparationMs: number;
  readonly totalMs: number;
  readonly layers: number;
  readonly metrics: SpatialPreparation['metrics'] | null;
}

export interface HierarchyCpuRow {
  readonly repetition: number;
  readonly scenario: HierarchyCpuScenario;
  readonly contract: string;
  readonly samples: HierarchyCpuSample[];
}

export interface HierarchyCpuColdSample {
  readonly repetition: number;
  readonly constructionMs: number;
  readonly firstPrepareMs: number;
  readonly metrics: SpatialPreparation['metrics'] | null;
  destructionMs: number | null;
}

export interface HierarchyCpuObservation {
  status: 'running' | 'complete' | 'failed';
  error: string | null;
  readonly timestamp: string;
  readonly node: string;
  readonly v8: string;
  readonly cpu: string | null;
  readonly settings: HierarchyCpuSettings;
  readonly cold: HierarchyCpuColdSample[];
  readonly rows: HierarchyCpuRow[];
}

const privateMaterialScenarios: readonly HierarchyCpuScenario[] = ['sparse-appearance', 'dense-appearance', 'regroup', 'material-replace'];

export const validateHierarchyScenarios = (scenarios: readonly HierarchyCpuScenario[]): void => {
  assert(scenarios.length > 0 && scenarios.every(scenario => scenario in HIERARCHY_CPU_SCENARIOS), 'Unknown or empty hierarchy scenario.');
  assert(new Set(scenarios).size === scenarios.length, 'Duplicate hierarchy scenario.');
  const shared = scenarios.indexOf('material');
  assert(
    shared < 0 || !scenarios.some((scenario, index) => privateMaterialScenarios.includes(scenario) && index < shared),
    'Shared-material mutation must precede scenarios that install independent per-mesh materials.',
  );
};

const inspectorCall = (
  session: Session,
  method: 'Profiler.enable' | 'Profiler.start' | 'Profiler.stop',
): Promise<Profiler.Profile | null> =>
  new Promise((resolve, reject) => {
    session.post(method, (error, result: Profiler.StopReturnType | undefined) => {
      if (error !== null) {
        reject(error);
      } else {
        resolve(result?.profile ?? null);
      }
    });
  });

/** Only the lazy built-in color fixture needs a canvas; this process performs no rasterization or native rendering. */
const prepareHost = (): JSDOM => {
  const dom = new JSDOM('<!doctype html>', { url: 'http://localhost/' });

  for (const name of ['window', 'document', 'HTMLCanvasElement', 'HTMLImageElement', 'HTMLVideoElement', 'Image', 'ImageData'] as const) {
    Object.defineProperty(globalThis, name, { configurable: true, value: name === 'window' ? dom.window : dom.window[name] });
  }

  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: (kind: string) => (kind === '2d' ? { fillStyle: '', fillRect: (): void => undefined } : null),
  });

  return dom;
};

/** Invoked by the generated arm entry after bundling that checkout's exact engine sources. */
export const runHierarchyWorker = async (load: () => Promise<HierarchyApi>): Promise<void> => {
  const settings = JSON.parse(readFileSync(process.argv[2], 'utf8')) as HierarchyCpuSettings;
  const output = process.argv[3];
  const observation: HierarchyCpuObservation = {
    status: 'running',
    error: null,
    timestamp: new Date().toISOString(),
    node: process.version,
    v8: process.versions.v8,
    cpu: cpus()[0]?.model ?? null,
    settings,
    cold: [],
    rows: [],
  };
  const checkpoint = (): void => writeFileSync(output, `${JSON.stringify(observation, null, 2)}\n`);
  const dom = prepareHost();
  const session = settings.profile === null ? null : new Session();

  try {
    validateHierarchyScenarios(settings.scenarios);
    const api = await load();

    if (session !== null) {
      session.connect();
      await inspectorCall(session, 'Profiler.enable');
    }

    for (let repetition = 0; repetition < settings.repeats; repetition++) {
      globalThis.gc?.();

      if (session !== null && settings.profile === 'cold') {
        await inspectorCall(session, 'Profiler.start');
      }

      const root = new api.Node3D();
      const geometry = api.createBox3D();
      const alternateGeometry = api.createQuad3D();
      const material = new api.Material3D();
      const meshes: Mesh3D[] = [];
      const parents: Node3D[] = [];
      const privateMaterials: Material3D[] = [];
      let alternateParent: Node3D | null = null;
      const constructionStart = performance.now();
      let parent = root;

      for (let index = 0; index < settings.count; index++) {
        if (settings.shape === 'deep' && index % 128 === 0) {
          parent = root;

          for (let depth = 0; depth < 32; depth++) {
            const child = new api.Node3D();
            parent.addChild(child);
            parent = child;
          }
        }

        const mesh = new api.Mesh3D(geometry, material).setPosition(index % 100, Math.floor(index / 100) % 100, 0);
        parent.addChild(mesh);
        meshes.push(mesh);
        parents.push(parent);
      }

      const constructionMs = performance.now() - constructionStart;
      const prepared = api.SpatialPreparation.acquire(root);
      const initialStart = performance.now();
      prepared.prepare();
      const firstPrepareMs = performance.now() - initialStart;
      const cold: HierarchyCpuColdSample = {
        repetition,
        constructionMs,
        firstPrepareMs,
        metrics: prepared.metrics === undefined ? null : { ...prepared.metrics },
        destructionMs: null,
      };
      observation.cold.push(cold);

      if (session !== null && settings.profile === 'cold') {
        writeFileSync(`${output}.cold-${repetition}.cpuprofile`, JSON.stringify(await inspectorCall(session, 'Profiler.stop')));
      }

      checkpoint();

      for (const scenario of settings.scenarios) {
        if (privateMaterialScenarios.includes(scenario) && privateMaterials.length === 0) {
          for (let index = 0; index < settings.count; index++) {
            const ownMaterial = new api.Material3D();
            privateMaterials.push(ownMaterial);
            meshes[index].material = ownMaterial;
          }

          prepared.prepare();

          for (const layer of prepared.layers) {
            layer.dirtyTracker.consume(layer.count);
          }
        }

        if (scenario === 'reparent') {
          alternateParent = new api.Node3D().setPosition(-10, 1, 3);
          root.addChild(alternateParent);
          prepared.prepare();
        }

        if (session !== null && settings.profile === scenario) {
          await inspectorCall(session, 'Profiler.start');
        }

        const row: HierarchyCpuRow = { repetition, scenario, contract: HIERARCHY_CPU_SCENARIOS[scenario], samples: [] };
        observation.rows.push(row);

        for (let frame = 0; frame < settings.warmup + settings.frames; frame++) {
          const mutationStart = performance.now();

          if (scenario === 'parent') {
            root.position.x += 0.125;
          } else if (scenario === 'material') {
            material.opacity = material.opacity === 1 ? 0.75 : 1;
          } else if (scenario !== 'static') {
            const step = scenario === 'single' ? settings.count : scenario === 'full' || scenario === 'dense-appearance' ? 1 : 100;

            for (let index = 0; index < settings.count; index += step) {
              let mesh = meshes[index];

              if (scenario === 'detach') {
                mesh.removeFromParent();
                parents[index].addChild(mesh);
              } else if (scenario === 'destroy') {
                const { x, y, z } = mesh.position;
                mesh.destroy();
                mesh = new api.Mesh3D(geometry, privateMaterials[index] ?? material).setPosition(x, y, z + 0.125);
                meshes[index] = mesh;
                parents[index].addChild(mesh);
              } else if (scenario === 'sparse-appearance' || scenario === 'dense-appearance') {
                mesh.material.opacity = mesh.material.opacity === 1 ? 0.75 : 1;
              } else if (scenario === 'regroup') {
                mesh.material.transparency = mesh.material.transparency === 'opaque' ? 'cutout' : 'opaque';
              } else if (scenario === 'reparent') {
                assert(alternateParent !== null);
                (mesh.parent === alternateParent ? parents[index] : alternateParent).addChild(mesh);
              } else if (scenario === 'geometry-replace') {
                mesh.geometry = mesh.geometry === geometry ? alternateGeometry : geometry;
              } else if (scenario === 'material-replace') {
                const previous = privateMaterials[index];
                const replacement = new api.Material3D({ color: (index * 7919) & 0xffffff, opacity: frame % 2 === 0 ? 1 : 0.75 });
                mesh.material = replacement;
                privateMaterials[index] = replacement;
                previous.destroy();
              } else {
                mesh.position.z += 0.125;
              }
            }
          }

          const mutationMs = performance.now() - mutationStart;
          const preparationStart = performance.now();
          prepared.prepare();
          const preparationMs = performance.now() - preparationStart;
          const sample: HierarchyCpuSample = {
            frame,
            warmup: frame < settings.warmup,
            mutationMs,
            preparationMs,
            totalMs: mutationMs + preparationMs,
            layers: prepared.layers.length,
            metrics: prepared.metrics === undefined ? null : { ...prepared.metrics },
          };
          row.samples.push(sample);

          for (const layer of prepared.layers) {
            layer.dirtyTracker.consume(layer.count);
          }

          assert.equal(prepared.meshes.length, settings.count, 'Prepared mesh membership changed.');
          assert.equal(
            prepared.layers.reduce((count, layer) => count + layer.activeCount, 0),
            settings.count,
            'Prepared population membership changed.',
          );
        }

        if (session !== null && settings.profile === scenario) {
          writeFileSync(`${output}.${scenario}-${repetition}.cpuprofile`, JSON.stringify(await inspectorCall(session, 'Profiler.stop')));
        }

        checkpoint();
      }

      const destroyStart = performance.now();
      prepared.release();
      root.destroy();
      cold.destructionMs = performance.now() - destroyStart;
      material.destroy();

      for (const ownMaterial of privateMaterials) {
        ownMaterial.destroy();
      }

      geometry.destroy();
      alternateGeometry.destroy();
      checkpoint();
      console.log(`Completed hierarchy repetition ${repetition + 1}/${settings.repeats}: ${settings.count} meshes, ${settings.shape}.`);
    }

    observation.status = 'complete';
  } catch (error) {
    observation.status = 'failed';
    observation.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    process.exitCode = 1;
    console.error(error);
  } finally {
    session?.disconnect();
    dom.window.close();
    checkpoint();
  }
};
