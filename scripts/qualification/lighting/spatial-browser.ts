import { Application, Color, FixedResolutionCanvasSizing, type RenderingContext, TextureFormat } from '@codexo/exojs';
import {
  Camera3D,
  createSpatialShaderSources,
  Material3D,
  type Node3D,
  PointLight3D,
  SpatialShader,
  SpatialView,
} from '@codexo/exojs/spatial';
import { ScreenSpaceLighting } from '@codexo/exojs/spatial/lighting';

import { AdvancedLightingScene } from '../../../examples/shared/advanced-lighting.ts';
// Internal on purpose: the public environment keeps eight point lights, so the clustered opt-in has no package export.
import { enableClusteredSpatialLights } from '../../../packages/exojs-spatial/src/rendering/lightAssignment/ClusteredSpatialLightAssignment.ts';
import { fail, installMeasurement, observation, settings, start } from './browser-common.ts';
import type { LightingSettings } from './contracts.ts';
import { createFixedListShaderSources } from './fixedListShader.ts';

const manyLights = settings.scenario === 'interior-many-lights';
const lampColors: ReadonlyArray<[number, number, number]> = [
  [1, 0.14, 0.05],
  [0.03, 0.6, 1],
  [1, 0.6, 0.18],
];

/**
 * Deterministic point lights over the interior floor (x -6..6, z -4.7..4.7). uniform spreads them on a grid with
 * radii reaching about two neighbours; hotspot packs them into a 1.6 m cube near the room centre; overlap uses the
 * uniform grid with radii covering the whole visible room, the clustered-assignment worst case; mixed-N gives every
 * covering-share light the overlap radius; pulse starts uniform and is animated by {@link pulseRadius}.
 */
const createLights = (count: number, layout: LightingSettings['lightLayout']): PointLight3D[] => {
  let seed = 0x2f6b1d;

  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    return seed / 4294967296;
  };

  const columns = Math.ceil(Math.sqrt((count * 12) / 9.4));
  const rows = Math.ceil(count / columns);
  const spacing = Math.sqrt((12 * 9.4) / count);
  const share = layout.startsWith('mixed-') ? Number(layout.slice(6)) / 100 : layout === 'overlap' ? 1 : 0;
  const covering = (index: number): boolean => Math.floor((index + 1) * share) > Math.floor(index * share);

  return Array.from({ length: count }, (_, index) => {
    const color = lampColors[index % lampColors.length]!;

    if (layout === 'hotspot') {
      return new PointLight3D({
        position: { x: (next() - 0.5) * 1.6, y: 0.8 + next() * 1.6, z: (next() - 0.5) * 1.6 },
        color: [...color],
        radius: 3,
        intensity: Math.max(0.01, 5.4 / count),
      });
    }

    return new PointLight3D({
      position: {
        x: -6 + ((index % columns) + 0.5) * (12 / columns),
        y: 0.6 + (index % 4) * 0.9,
        z: -4.7 + (Math.floor(index / columns) + 0.5) * (9.4 / rows),
      },
      color: [...color],
      radius: covering(index) ? 40 : Math.min(6, Math.max(0.6, spacing * 1.5)),
      intensity: covering(index) ? Math.max(0.01, 5.4 / count) : 0.6,
    });
  });
};

/**
 * Pulse layout radius at a frame: uniform size when timing starts, every light covering the view halfway through and
 * uniform again at the end, so a run crosses the list-mode threshold in both directions.
 */
const pulseRadius = (uniform: number, frame: number): number =>
  uniform + (40 - uniform) * (0.5 - 0.5 * Math.cos(((frame - settings.warmup) / settings.frames) * 2 * Math.PI));

class SpatialLightingBenchmark extends AdvancedLightingScene {
  private readonly _views: SpatialView[] = [];
  private readonly _illuminationSystems: ScreenSpaceLighting[] = [];
  private readonly _passes = new Map<SpatialView, number>();
  private _second: SpatialView | null = null;
  private _pulseBase = 0;

  public constructor() {
    super(
      settings.scenario === 'outdoor-static'
        ? 'outdoor'
        : settings.scenario.startsWith('hd2d')
          ? 'hd2d'
          : settings.scenario.startsWith('vfx')
            ? 'vfx'
            : 'interior',
      false,
    );
    this.deterministic = true;
    // Camera motion rebins every frame, so interior-many-lights measures per-frame assignment cost.
    this.motion =
      manyLights || settings.scenario.endsWith('camera')
        ? 'camera'
        : settings.scenario.endsWith('lights')
          ? 'lights'
          : settings.scenario.endsWith('geometry')
            ? 'geometry'
            : settings.scenario.endsWith('combined')
              ? 'combined'
              : 'static';
  }

  public override init(): void {
    super.init();

    const apply = (light: ScreenSpaceLighting): void => {
      // The point-light arms compare direct shading only; screen-space GI stays out of that comparison.
      light.enabled = settings.arm !== 'direct' && !manyLights;
      light.quality = settings.quality;
      light.resolutionScale = settings.resolutionScale;
      light.technique = settings.arm === 'visibility-bitmask' ? 'visibility-bitmask' : 'ray-march';
      // All three arms have identical direct lighting, geometry and native shadows.
      // AO is enabled only with GI and included in its incremental cost.
      light.ambientOcclusion = 0.5;
      this._illuminationSystems.push(light);
    };

    if (manyLights) {
      // Internal hooks: the public environment stays limited to eight lights and assigns them without clusters.
      if (settings.arm === 'list-only') {
        (this.environment as unknown as { _pointLightLimit: number })._pointLightLimit = Math.max(8, settings.lights);
      } else {
        enableClusteredSpatialLights(this.environment, Math.max(8, settings.lights));
      }

      this.environment.pointLights.length = 0;
      this.environment.pointLights.push(...createLights(settings.lights, settings.lightLayout));
      this._pulseBase = this.environment.pointLights[0]?.radius ?? 0;

      const internal = this.environment as unknown as { _pointLightAssignment: 'auto' | 'clusters' | 'list' };

      if (settings.arm === 'fixed-list') {
        internal._pointLightAssignment = 'list';
        this._useFixedListShading();
      } else if (settings.arm === 'clustered') {
        internal._pointLightAssignment = 'clusters';
      }
    }

    apply(this.illumination);
    this._views.push(this.view);

    if (settings.scenario === 'multi-view') {
      const half = Math.floor(settings.width / 2);
      this.view.resize(half, settings.height);
      this.view.display.width = half;
      const camera = this.track(new Camera3D({ fovY: 0.65, near: 0.1, far: 80 }));
      camera.setOrbit(-0.65, 0.62, 21, 0, 1.2, 0);
      const light = this.track(new ScreenSpaceLighting({ radius: 4, thickness: 0.18 }));
      apply(light);
      this._second = this.track(
        new SpatialView(this.world, camera, {
          width: settings.width - half,
          height: settings.height,
          format: TextureFormat.Rgba16F,
          environment: this.environment,
          illumination: light,
          shadowMapSize: 1024,
          clear: new Color(0x121c2b),
          present: false,
        }),
      );
      this._second.display.setPosition(half, 0);
      this.root.addChild(this._second.display);
      this._views.push(this._second);
    }

    observation.metadata['workload'] = {
      source: 'examples/shared/advanced-lighting.ts',
      deterministicStepSeconds: 1 / 60,
      kind: settings.scenario,
      transportRadius: 4,
      thickness: 0.18,
      directPointLights: manyLights ? settings.lights : 3,
      lightLayout: manyLights ? settings.lightLayout : null,
      pointLightArmWork: !manyLights
        ? null
        : settings.arm === 'list-only'
          ? 'Direct shading only. Default assignment without the clustered module: CPU build packs the parameter texels and light records; every lit fragment evaluates every light record through the built-in shaders.'
          : settings.arm === 'fixed-list'
            ? 'Direct shading only. CPU build packs the parameter texels and light records without binning; upload covers those texels and record rows; every lit fragment evaluates every light record (benchmark-only reference).'
            : 'Direct shading only. CPU build bins lights into 16x9x24 view clusters and packs parameters, cluster headers, light records and index lists; upload covers every used row; each lit fragment evaluates its cluster list. In the auto arm a view falls back to list mode (records only, every light per fragment) when its candidate cluster-light pairs exceed 0.125 of lights x clusters while it rebins on consecutive frames, or 0.75 otherwise; lightAssignment.listViews counts those views.',
      shadowResolution: 1024,
      temporalHistory: false,
      visibility: 'current opaque and cutout camera-visible surfaces only',
      supplementary: 'ambient-only occlusion fused with gather; existing native distance fog in direct shading',
      vfx: settings.scenario.startsWith('vfx')
        ? '64x64 native planar FluidField, cutout emissive Sprite3D; no 3D particle simulation'
        : null,
      geometry:
        settings.scenario === 'outdoor-static'
          ? 'Open terrain, 18 flagstone and 12 shrub instances, six conifers, eight rocks, two low terraces, three finite emissive patches; no room walls'
          : '120 instances, room walls, columns, emissive panels, thin wall, mirrored/nonuniform props; same in direct and GI arms',
      ...(settings.scenario === 'outdoor-static'
        ? {
            minimumVisualRequirements: [
              'Open terrain and separated vegetation with no enclosing room walls or roof.',
              'Trees, rocks and low terraces remain grounded by native shadows and local ambient occlusion.',
              'Finite red, cyan and amber emissive patches retain their colors and add nearby diffuse color when GI is enabled.',
              'Direct, ray and bitmask arms share geometry, materials, camera, sun/sky and all three point lights.',
            ],
          }
        : {}),
    };
    installMeasurement(
      this,
      target => {
        for (let index = 0; index < this._views.length; index++) {
          const view = this._views[index];
          const light = this._illuminationSystems[index];

          if (target === view.texture) {
            const count = (this._passes.get(view) ?? 0) + 1;
            this._passes.set(view, count);

            if (count === 1) {
              return light.enabled ? 'direct-opaque-and-fog' : 'direct-opaque-transparent-and-fog';
            }

            return count === 2 && light.enabled ? 'gi-composition' : 'transparent';
          }

          if (light.metrics.capturePasses > 0 && target === light.target) {
            return 'gi-surface-capture';
          }

          if (target === light.indirectTexture && target !== null) {
            return 'gi-gather-and-ambient-occlusion';
          }
        }

        if (target?.depthTexture !== null && target?.depthTexture !== undefined) {
          return 'shadow-map';
        }

        return 'application-vfx-and-final-composition';
      },
      () => this._passes.clear(),
      () => ({
        lighting: this._illuminationSystems.map(light => ({ ...light.metrics })),
        spatial: this._views.map(view => ({ ...view.metrics })),
        viewPixels: this._views.map(view => [view.texture.width, view.texture.height]),
      }),
      () => {
        const metrics = this._views.flatMap(view => view.metrics ?? []);

        return {
          pointLights: this.environment.pointLights.length,
          assignedLights: metrics.reduce((sum, value) => sum + value.assignedLights, 0),
          clusterLightPairs: metrics.reduce((sum, value) => sum + value.clusterLightPairs, 0),
          maxLightsPerCluster: metrics.reduce((largest, value) => Math.max(largest, value.maxLightsPerCluster), 0),
          occupiedClusters: metrics.reduce((sum, value) => sum + value.occupiedClusters, 0),
          overflowPairs: metrics.reduce((sum, value) => sum + value.lightAssignmentOverflow, 0),
          overflowClusters: metrics.reduce((sum, value) => sum + value.lightAssignmentOverflowClusters, 0),
          cpuMs: metrics.reduce((sum, value) => sum + value.lightAssignmentCpuMs, 0),
          uploadedBytes: metrics.reduce((sum, value) => sum + value.lightAssignmentUploadedBytes, 0),
          listViews: metrics.reduce((sum, value) => sum + value.lightAssignmentListViews, 0),
        };
      },
    );
  }

  public override setFrame(frame: number): void {
    super.setFrame(frame);

    if (manyLights && settings.lightLayout === 'pulse') {
      const radius = pulseRadius(this._pulseBase, frame);

      for (const light of this.environment.pointLights) {
        light.radius = radius;
      }
    }
  }

  /** Every built-in lit material evaluates all point lights per fragment instead of its cluster list. */
  private _useFixedListShading(): void {
    const shader = this.track(
      new SpatialShader({
        ...createFixedListShaderSources(createSpatialShaderSources()),
        castShadow: true,
        weighted: true,
        label: 'qualification-fixed-list-lights',
      }),
    );

    const visit = (node: Node3D): void => {
      const material = (node as Partial<{ material: unknown }>).material;

      if (material instanceof Material3D && material.shader === null) {
        material.shader = shader;
      }

      for (const child of node.children) {
        visit(child);
      }
    };

    visit(this.world);
  }

  public override draw(context: RenderingContext): void {
    if (this._second === null) {
      super.draw(context);

      return;
    }

    const started = performance.now();
    this.view.render(context);
    this._second.render(context);
    context.render(this.root);
    this.drawSubmissionMs = performance.now() - started;
  }
}

const app = new Application({
  scenes: { SpatialLightingBenchmark },
  canvas: {
    width: settings.width,
    height: settings.height,
    pixelRatio: 1,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  backend: { type: settings.backend },
  hello: false,
  clearColor: Color.black,
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' }, webglAttributes: { antialias: false } },
});
void start(app, SpatialLightingBenchmark).catch(fail);
