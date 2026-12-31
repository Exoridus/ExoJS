import { Application, Color, Scene } from '@codexo/exojs';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Matrix4, Quaternion, Vector3 } from '@codexo/exojs/math';
import { Graphics, type RenderingContext, Texture } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createQuad3D,
  type Geometry3D,
  InstancedMesh3D,
  Material3D,
  Mesh3D,
  Node3D,
  SpatialView,
  TextureArray3D,
} from '@codexo/exojs/rendering/3d';
import { gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';

import { fail, installMeasurement, observation, type SceneMeasurements, settings, startScene } from './browser-common.ts';
import { createHierarchyGroups, HIERARCHY_GROUP_CAPACITY, updateHierarchyGroups } from './hierarchy-workload.ts';

declare const __EXO_SPATIAL_CPU_PROFILE__: boolean;
import type { HybridLoad } from './hybrid-load.ts';

interface Item {
  node: Mesh3D | null;
  population: InstancedMesh3D | null;
  slot: number;
  x: number;
  y: number;
  z: number;
}
const additiveMetricKeys = [
  'drawCalls',
  'clearDrawCalls',
  'shadowDrawCalls',
  'opaqueDrawCalls',
  'transparentDrawCalls',
  'wboitCompositeDraws',
  'visibleInstances',
  'culledInstances',
  'sortedInstances',
  'instanceUploadedBytes',
  'orderUploadedBytes',
  'uniformUploadedBytes',
  'textureUploadedBytes',
  'geometryUploadedBytes',
  'totalUploadedBytes',
  'dirtyUploadRanges',
  'visibilityCacheHits',
  'shadowCacheHits',
  'gpuVisibilityDispatches',
  'gpuVisibilityInstances',
  'gpuIndirectDrawCalls',
  'gpuVisibilityUploadedBytes',
] as const;

class SpatialBenchmarkScene extends Scene {
  private readonly _world = this.track(new Node3D());
  private readonly _environment = new SpatialEnvironment();
  private readonly _items: Item[] = [];
  private readonly _groups: Node3D[] = [];
  private readonly _views: SpatialView[] = [];
  private readonly _metrics: SceneMeasurements = { updateMs: 0, drawMs: 0, preparationCount: null, spatial: null };
  private readonly _matrix = new Matrix4();
  private readonly _rotation = new Quaternion();
  private readonly _position = new Vector3();
  private readonly _scale = new Vector3(1, 1, 1);
  private readonly _target = new Vector3();
  private _geometry: Geometry3D | null = null;
  private _material: Material3D | null = null;
  private _extent = 1;
  private _frame = 0;
  private _hybrid: HybridLoad | null = null;
  private _hybridConstructor: typeof HybridLoad | null = null;

  public override async load(): Promise<void> {
    if (settings.scenario === 'hybrid') {
      this._hybridConstructor = (await import('./hybrid-load.ts')).HybridLoad;
    }
  }

  public override init(): void {
    const started = performance.now();
    const scenario = settings.scenario;
    const transparent = scenario === 'sorted' || scenario === 'wboit';
    const hierarchy = scenario.startsWith('hierarchy');
    const ancestorDepth = scenario.startsWith('hierarchy-deep') ? 64 : 0;
    const shadows = scenario === 'shadows' || scenario === 'multi-view-shadows';
    const graph =
      scenario === 'graph-static' ||
      scenario === 'graph-sparse' ||
      scenario === 'graph-full-dynamic' ||
      hierarchy ||
      scenario === 'materials' ||
      scenario === 'graph-churn';
    const columns = Math.ceil(Math.sqrt(settings.count));
    const spacing = transparent ? 0.8 : 1.25;
    this._extent = columns * spacing;
    this._geometry = this.track(transparent ? createQuad3D(1.2, 1.2, { centeredY: true }) : createBox3D(0.75, 0.75, 0.75, { aoBottom: 1 }));
    this._environment.shadowEnabled = shadows;
    this._environment.shadowExtent = this._extent;
    this._environment.sunIntensity = 1;
    this._environment.ambientIntensity = 0.45;
    const countMaterials = scenario === 'materials' ? 16 : 1;
    const materials: Material3D[] = [];

    for (let index = 0; index < countMaterials; index++) {
      materials.push(
        this.track(
          new Material3D({
            color: index === 0 ? 0x62c69b : 0x444444 + ((index * 0x17652b) & 0xaaaaaa),
            unlit: !shadows,
            transparency: transparent ? scenario : 'opaque',
            opacity: transparent ? 0.48 : 1,
            cullMode: transparent ? 'none' : 'back',
          }),
        ),
      );
    }

    this._material = materials[0];

    if (scenario === 'materials') {
      for (let index = 0; index < materials.length; index++) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const paint = canvas.getContext('2d');

        if (paint === null) {
          throw new Error('Cannot create texture diversity fixtures.');
        }

        paint.fillStyle = `hsl(${index * 23} 60% 65%)`;
        paint.fillRect(0, 0, 32, 32);
        paint.fillStyle = '#fff';
        paint.fillRect(0, 0, 8, 8);
        materials[index].texture = this.track(new Texture(canvas));
      }
    }

    let population: InstancedMesh3D | null = null;

    if (!graph) {
      population = new InstancedMesh3D(this._geometry, this._material, {
        initialCapacity: settings.count,
        frustumCulling: !settings.comparison,
        visibility: settings.visibility,
      });
      this._world.addChild(population);
    }

    if (scenario === 'texture-array' && population !== null) {
      const pixels: Uint8Array[] = [];

      for (let layer = 0; layer < 16; layer++) {
        const data = new Uint8Array(32 * 32 * 4);

        for (let offset = 0; offset < data.length; offset += 4) {
          data[offset] = 60 + layer * 11;
          data[offset + 1] = 205 - layer * 7;
          data[offset + 2] = 160;
          data[offset + 3] = 255;
        }

        pixels.push(data);
      }

      const array = this.track(new TextureArray3D(32, 32, pixels, { colorSpace: 'srgb', alphaMode: 'straight' }));
      population.textureBindings = { textures: [], textureArray: array };
    }

    if (hierarchy) {
      this._groups.push(...createHierarchyGroups(this._world, settings.count, ancestorDepth));
    }

    for (let index = 0; index < settings.count; index++) {
      const x = ((index % columns) - (columns - 1) / 2) * spacing * (scenario === 'culling' ? 5 : 1);
      const z = transparent ? (index % 7) * 0.12 : (Math.floor(index / columns) - (columns - 1) / 2) * spacing;
      const y = transparent ? (Math.floor(index / columns) - (columns - 1) / 2) * spacing : 0;
      const item: Item = { node: null, population, slot: -1, x, y, z };

      if (graph) {
        const mesh = new Mesh3D(this._geometry, materials[index % materials.length]).setPosition(x, y, z);
        (hierarchy ? this._groups[Math.floor(index / HIERARCHY_GROUP_CAPACITY)] : this._world).addChild(mesh);
        item.node = mesh;
      } else if (population !== null) {
        item.slot = population.add({ position: { x, y, z }, texSlot: scenario === 'texture-array' ? index % 16 : 0 });
      }

      this._items.push(item);
    }

    if (shadows) {
      const groundGeometry = this.track(createBox3D(this._extent + 2, 0.15, this._extent + 2, { aoBottom: 1 }));
      const groundMaterial = this.track(new Material3D({ color: 0xa2a8b2, unlit: false }));
      this._world.addChild(new Mesh3D(groundGeometry, groundMaterial).setPosition(0, -0.5, 0));
    }

    if (this._hybridConstructor !== null) {
      this._hybrid = new this._hybridConstructor(this, this._world, this._extent);
    }

    const viewCount = scenario === 'multi-view' || scenario === 'multi-view-shadows' ? 2 : 1;

    for (let index = 0; index < viewCount; index++) {
      const camera = this.track(new Camera3D({ fovY: (48 * Math.PI) / 180, near: 0.1, far: Math.max(200, this._extent * 10) }));

      if (transparent) {
        camera.position.set(0, 0, this._extent * 1.4);
        camera.lookAt(this._target);
      } else {
        camera.setOrbit(0.35 + index * 0.8, 0.72, this._extent * 1.4);
      }

      const view = this.track(
        new SpatialView(this._world, camera, {
          width: Math.floor(settings.width / viewCount),
          height: settings.height,
          environment: this._environment,
          shadowMapSize: 1024,
          ...(settings.visibility === 'cpu' || gpuSpatialVisibility === undefined ? {} : { gpuVisibility: gpuSpatialVisibility }),
          clear: new Color(0x101827),
        }),
      );
      view.display.position.x = Math.floor(settings.width / viewCount) * index;
      this._views.push(view);
    }

    const hud = new Graphics();
    hud.fillColor = new Color(0xf0dda0);
    hud.drawRectangle(12, 12, 72, 4);
    this.ui.addChild(hud);
    observation.sceneCreationMs = performance.now() - started;
    observation.metadata = {
      ...observation.metadata,
      population: settings.count,
      columns,
      extent: this._extent,
      objectDimensions: transparent ? [1.2, 1.2, 0] : [0.75, 0.75, 0.75],
      trianglesPerObject: transparent ? 2 : 12,
      viewCount,
      representation: graph ? 'ordinary Mesh3D hierarchy' : 'native InstancedMesh3D',
      transparency: transparent ? scenario : 'opaque',
      shadows,
      shadowMapSize: 1024,
      mutationPattern: hierarchy
        ? scenario.endsWith('static')
          ? 'unchanged hierarchy'
          : scenario === 'hierarchy-sparse'
            ? '1% parent groups, contiguous selections with phase stride 131'
            : 'all parent groups'
        : scenario === 'full-dynamic' || scenario === 'graph-full-dynamic'
          ? 'all leaf transforms'
          : '1% scattered; stride 97, phase stride 131 where mutations are enabled',
      hierarchyGroups: this._groups.length,
      hierarchyAncestorDepth: ancestorDepth,
      hierarchyGroupCapacity: hierarchy ? HIERARCHY_GROUP_CAPACITY : null,
      hierarchyLastGroupCount: hierarchy ? ((settings.count - 1) % HIERARCHY_GROUP_CAPACITY) + 1 : null,
      hierarchyMutatedGroupsPerFrame:
        scenario === 'hierarchy-sparse'
          ? Math.max(1, Math.floor(this._groups.length * 0.01))
          : scenario === 'hierarchy' || scenario === 'hierarchy-deep'
            ? this._groups.length
            : 0,
      allocationStrategy: graph ? 'ordinary node construction' : 'preallocated instance slots',
      requestedVisibility: settings.visibility,
      gpuVisibilityAvailable: gpuSpatialVisibility !== undefined,
      populationVisibility: population === null ? null : (population.visibility ?? 'cpu'),
      visibilityStrategyScope: 'Explicit instanced populations; prepared ordinary meshes use the runtime default.',
      geometryAoBottom: 1,
      materials: countMaterials,
      textureLayers: scenario === 'texture-array' ? 16 : 0,
      outputBoundary: 'Spatial offscreen render + native 2D composite and UI + Application output transform',
      deterministicFrameState: true,
      culling: settings.comparison ? 'disabled in both compared engines' : 'per-instance frustum',
      gpuTimerBoundary:
        'Last asynchronously resolved native frame; WebGL2 whole GL stream, WebGPU coordinated render passes (visibility compute and queue uploads excluded).',
    };
    installMeasurement(this, this._metrics, settings);
  }

  public override update(): void {
    const started = performance.now();

    if (__EXO_SPATIAL_CPU_PROFILE__) {
      this._metrics.updateStartedMs = started;
    }

    const frame = ++this._frame;
    const scenario = settings.scenario;

    if (scenario === 'camera' || scenario === 'multi-view' || scenario === 'multi-view-shadows' || scenario === 'culling') {
      for (const [index, view] of this._views.entries()) {
        view.camera.setOrbit(0.35 + index * 0.8 + Math.sin(frame * 0.013) * 0.12, 0.72, this._extent * 1.4);
      }
    } else if (scenario === 'sparse' || scenario === 'graph-sparse' || scenario === 'full-dynamic' || scenario === 'graph-full-dynamic') {
      const full = scenario === 'full-dynamic' || scenario === 'graph-full-dynamic';
      const count = full ? settings.count : Math.max(1, Math.floor(settings.count * 0.01));

      for (let index = 0; index < count; index++) {
        const slot = full ? index : (frame * 131 + index * 97) % settings.count;
        const item = this._items[slot];
        const y = item.y + Math.sin(frame * 0.041 + slot * 0.03) * 0.25;

        if (item.node !== null) {
          item.node.position.y = y;
        } else if (item.population !== null) {
          this._position.set(item.x, y, item.z);
          this._matrix.compose(this._position, this._rotation, this._scale);
          item.population.setMatrix(item.slot, this._matrix);
        }
      }
    } else if (scenario === 'hierarchy' || scenario === 'hierarchy-sparse' || scenario === 'hierarchy-deep') {
      updateHierarchyGroups(this._groups, frame, scenario === 'hierarchy-sparse');
    } else if (scenario === 'churn' || scenario === 'graph-churn') {
      const count = Math.max(1, Math.floor(settings.count * 0.01));

      for (let index = 0; index < count; index++) {
        const item = this._items[(frame * 131 + index * 97) % settings.count];

        if (item.node !== null && this._geometry !== null && this._material !== null) {
          item.node.destroy();
          item.node = new Mesh3D(this._geometry, this._material).setPosition(item.x, item.y, item.z);
          this._world.addChild(item.node);
        } else if (item.population !== null) {
          item.population.remove(item.slot);
          item.slot = item.population.add({ position: { x: item.x, y: item.y, z: item.z } });
        }
      }
    }

    this._hybrid?.update(frame);
    this._metrics.updateMs = performance.now() - started;
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();

    if (__EXO_SPATIAL_CPU_PROFILE__) {
      this._metrics.drawStartedMs = started;
    }

    this._hybrid?.draw(context);

    for (const view of this._views) {
      view.execute(context);
    }

    this._metrics.drawMs = performance.now() - started;

    if (this._hybrid !== null) {
      observation.metadata['hybrid'] = this._hybrid.metrics;
    }

    this._metrics.preparationCount = this._views[0].preparationCount;
    const first = this._views[0].metrics;

    if (first === null) {
      return;
    }

    if (this._metrics.spatial === null) {
      this._metrics.spatial = { ...first };
    } else {
      Object.assign(this._metrics.spatial, first);
    }

    for (let index = 1; index < this._views.length; index++) {
      const metrics = this._views[index].metrics;

      if (metrics === null) {
        continue;
      }

      for (const key of additiveMetricKeys) {
        if (typeof this._metrics.spatial[key] === 'number' && typeof metrics[key] === 'number') {
          this._metrics.spatial[key] += metrics[key];
        }
      }

      if (metrics.visibilityCounts === 'gpu-pending') {
        this._metrics.spatial.visibilityCounts = 'gpu-pending';
      }

      this._metrics.spatial.gpuMemoryBytes = Math.max(this._metrics.spatial.gpuMemoryBytes, metrics.gpuMemoryBytes);
    }
  }
}

const startupStarted = performance.now();
const app = new Application({
  canvas: { width: settings.width, height: settings.height, pixelRatio: 1, mount: document.body },
  backend: { type: settings.backend },
  hello: false,
  clearColor: new Color(0x101827),
  rendering: { color: { workingFormat: 'sdr', toneMapping: 'none' }, webglAttributes: { antialias: false } },
});
void startScene(app, SpatialBenchmarkScene, startupStarted).catch(fail);
