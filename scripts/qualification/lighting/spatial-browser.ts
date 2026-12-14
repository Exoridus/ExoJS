import { Application, Color, FixedResolutionCanvasSizing, type RenderingContext, TextureFormat } from '@codexo/exojs';
import { Camera3D, SpatialView } from '@codexo/exojs/spatial';
import { ScreenSpaceLighting } from '@codexo/exojs/spatial/lighting';

import { AdvancedLightingScene } from '../../../examples/shared/advanced-lighting.ts';
import { fail, installMeasurement, observation, settings, start } from './browser-common.ts';

class SpatialLightingBenchmark extends AdvancedLightingScene {
  private readonly _views: SpatialView[] = [];
  private readonly _illuminationSystems: ScreenSpaceLighting[] = [];
  private readonly _passes = new Map<SpatialView, number>();
  private _second: SpatialView | null = null;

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
    this.motion = settings.scenario.endsWith('camera')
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
      light.enabled = settings.arm !== 'direct';
      light.quality = settings.quality;
      light.resolutionScale = settings.resolutionScale;
      light.technique = settings.arm === 'visibility-bitmask' ? 'visibility-bitmask' : 'ray-march';
      // All three arms have identical direct lighting, geometry and native shadows.
      // AO is enabled only with GI and included in its incremental cost.
      light.ambientOcclusion = 0.5;
      this._illuminationSystems.push(light);
    };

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
      directPointLights: 3,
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
    );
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
