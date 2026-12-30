import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import type { RadianceLighting } from '@codexo/exojs/lighting/2d';
import type { RenderPassDescriptor } from '@codexo/exojs/renderer-sdk';
import { type RenderTexture } from '@codexo/exojs/rendering';
import type { FluidField } from '@codexo/exojs/vfx';

import {
  RadianceRoomsNextScene,
  type RadianceShowcaseMotion,
  type RadianceShowcaseOptions,
} from '../../../examples/shared/radiance-showcase.ts';
import type { RadianceBackend } from '../../../packages/exojs-lighting/src/backends/RadianceBackend.ts';
import { fail, installMeasurement, type MeasuredLightingScene, observation, settings, start } from './browser-common.ts';
import { RadianceTransportFixture } from './radiance-fixture.ts';

const probeSpacing = settings.quality === 'low' ? 4 : settings.quality === 'high' ? 1 : 2;
const motion: RadianceShowcaseMotion =
  settings.scenario === 'radiance-camera'
    ? 'camera'
    : settings.scenario === 'radiance-geometry'
      ? 'geometry'
      : settings.scenario === 'radiance-lights'
        ? 'lights'
        : 'static';
const raster: RadianceShowcaseOptions['raster'] =
  settings.scenario === 'radiance-raster-sparse'
    ? 'sparse'
    : settings.scenario === 'radiance-raster-dense'
      ? 'dense'
      : settings.scenario === 'radiance-mixed'
        ? 'mixed'
        : 'none';
const normals = settings.scenario === 'radiance-normals';
const bounce = settings.scenario === 'radiance-bounce' || normals;
const fields = settings.scenario === 'radiance-field';
const medium = settings.scenario === 'radiance-medium';

interface MeasuredRadianceScene extends MeasuredLightingScene {
  readonly lighting: RadianceLighting;
}

/**
 * Diagnostic-only identities of the two reused cascade targets. Shader work
 * and pass scheduling are unchanged; these reads add no production API.
 */
interface CascadeTargetInspection {
  readonly _radiance: {
    readonly _chain: readonly [RenderTexture, RenderTexture];
    readonly _bounceHistory: RenderTexture | null;
  };
}

const measureRadiance = (scene: MeasuredRadianceScene, field: FluidField | null, workload: Record<string, unknown>): void => {
  const backend = scene.lighting.backend as RadianceBackend;
  const cascade = (backend as unknown as CascadeTargetInspection)._radiance;
  const transport = backend.transport as typeof backend.transport & {
    readonly bytesCommitted?: number;
    readonly tablesCommitted?: number;
    readonly indexRebuilt?: boolean;
  };

  if (!Array.isArray(cascade?._chain) || cascade._chain.length !== 2) {
    throw new Error('Radiance diagnostic target contract changed; stage attribution must be updated.');
  }

  const fieldTargets = new Set<RenderPassDescriptor['target']>();

  if (field !== null) {
    for (const resource of [field.velocity, field.scalars, field.dye, field.diagnosticsField, field.obstacleField, field.pressure]) {
      fieldTargets.add(resource.texture);
      fieldTargets.add(resource.writeTexture);
    }
  }

  let transportPasses = 0;

  const classify = (target: RenderPassDescriptor['target']): string => {
    if (target === backend.maskTexture) {
      return 'raster-occluder-mask';
    }

    if (target === backend.maskBlocks.texture) {
      return 'raster-coarse-reduction';
    }

    if (target === backend.maskBlocks.superTexture) {
      return 'raster-super-reduction';
    }

    if (target === backend.normalTexture) {
      return 'normal-surface-prepass';
    }

    if (target === cascade._chain[0]) {
      // Every level renders into the same target, top level first; numbering them separates the per-level cost.
      return `cascade-transport-and-merge-${transportPasses++}`;
    }

    if (target === cascade._chain[1]) {
      return 'angular-average';
    }

    if (target !== null && target === cascade._bounceHistory) {
      return 'unweighted-bounce-reconstruction';
    }

    if (target === backend.lightTexture) {
      return 'receiver-reconstruction';
    }

    if (target !== null && fieldTargets.has(target)) {
      return 'field-simulation';
    }

    return 'scene-field-display-and-final-composition';
  };

  observation.metadata['workload'] = {
    ...workload,
    outputResolution: [settings.width, settings.height],
    lightResolution: settings.resolutionScale,
    quality: settings.quality,
    probeSpacing,
    deterministicStepSeconds: 1 / 60,
    timerScope: 'Complete application frame including scene draw, all lighting passes, field simulation/display and final HDR composition',
    transportCost:
      'Visibility traversal and cascade merging are fused in the cascade shader; they are not reported as independently timed operations',
    gpuStageAvailability: 'WebGPU stage render-pass timestamps when supported; WebGL2 reports a full-frame TIME_ELAPSED query',
    diagnosticContract: 'Reads internal cascade target identities solely to label native passes',
  };

  installMeasurement(
    scene,
    classify,
    () => {
      transportPasses = 0;
    },
    () => ({
      lightFieldPixels: [backend.lightTexture.width, backend.lightTexture.height],
      maskPixels: [backend.maskTexture.width, backend.maskTexture.height],
      cascadeTargetPixels: cascade._chain.map(target => [target.width, target.height]),
      transport: {
        grid: backend.transport.grid,
        counts: backend.transport.counts,
        bytesCommittedLastBuild: transport.bytesCommitted,
        tablesCommittedLastBuild: transport.tablesCommitted,
        indexRebuiltLastBuild: transport.indexRebuilt,
        tableStorageBytes:
          backend.transport.segments.buffer.byteLength +
          backend.transport.emitters.buffer.byteLength +
          backend.transport.cells.buffer.byteLength +
          backend.transport.indices.buffer.byteLength,
        diagnosticNote:
          'Committed means marked dirty, not an independently measured GPU transfer. Undefined fields on the baseline predate retention diagnostics.',
      },
      activeNormalSurfaces: scene.lighting.activeSurfaceCount,
      activeLights: scene.lighting.activeLightCount,
      fieldStats: field === null ? null : { ...field.stats },
    }),
  );
};

class RadianceRoomsBenchmark extends RadianceRoomsNextScene {
  public constructor() {
    super({
      hud: false,
      lights: settings.lights,
      occluders: settings.occluders,
      sprites: settings.sprites,
      raster,
      normals,
      bounce,
      fields,
      medium,
      motion,
      lightResolution: settings.resolutionScale,
      probeSpacing,
    });
    this.deterministic = true;
  }

  public override init(): void {
    super.init();
    measureRadiance(this, this.field, {
      source: 'examples/shared/radiance-showcase.ts',
      kind: settings.scenario,
      motion,
      lights: settings.lights,
      casterSprites: settings.occluders,
      decorativeSprites: settings.sprites,
      additionalVectorWalls: 8,
      raster,
      normals,
      bounce: bounce ? 0.7 : 0,
      fieldEmission: fields,
      participatingMedium: medium,
      producer: fields || medium ? '48x48 native FluidField; one fixed simulation step per frame with static lights and geometry' : null,
      worldScale: settings.width / 1280,
      provenance: 'New matched Radiance Rooms fixture; not a historical benchmark reproduction',
      stationaryHistory: 'Bounce remains enabled when selected; warmup frames are not measured',
    });
  }
}

class HistoricalRadianceBenchmark extends RadianceTransportFixture {
  declare public lighting: RadianceLighting;

  public constructor() {
    super({
      lights: settings.lights,
      occluders: settings.occluders,
      sprites: settings.sprites,
      resolution: settings.resolutionScale,
      probeSpacing,
      motion: 'combined',
    });
  }

  public override init(): void {
    super.init();
    measureRadiance(this, null, this.provenance);
  }
}

/** The historical 2D geometry under a direct renderer: light count scaling for Lightmap and Forward. */
class DirectLightingBenchmark extends RadianceTransportFixture {
  public constructor() {
    super({
      lights: settings.lights,
      occluders: settings.occluders,
      sprites: settings.sprites,
      resolution: settings.resolutionScale,
      probeSpacing,
      motion:
        settings.scenario === 'direct-lightmap-static'
          ? 'static'
          : settings.scenario === 'direct-lightmap-geometry'
            ? 'geometry'
            : 'lights',
      renderer: settings.scenario === 'direct-forward' ? 'forward' : 'lightmap',
      transmission: settings.scenario === 'direct-transmission',
    });
  }

  public override init(): void {
    super.init();

    if (settings.shadowFiller === 'gpu') {
      // Internal switch of the lightmap backend; the GPU march is opt-in until its picture is accepted.
      (this.lighting.backend as unknown as { shadowFiller: 'cpu' | 'gpu' }).shadowFiller = 'gpu';
    }

    observation.metadata['workload'] = {
      ...this.provenance,
      shadowFiller: settings.shadowFiller,
      outputResolution: [settings.width, settings.height],
      timerScope: 'Complete application frame including scene draw, all lighting passes and final HDR composition',
      gpuStageAvailability: 'WebGPU render-pass timestamps attribute passes by target; WebGL2 reports a full-frame TIME_ELAPSED query',
    };
    const backend = this.lighting.backend as { shadowRowsRebuilt?: number; shadowBytesUploaded?: number };

    installMeasurement(this, undefined, undefined, () => ({
      activeLights: this.lighting.activeLightCount,
      finalShadowRowsRebuilt: backend.shadowRowsRebuilt,
      finalShadowBytesCommitted: backend.shadowBytesUploaded,
    }));
  }
}

if (settings.arm !== 'baseline' && settings.arm !== 'candidate') {
  fail(new Error('Radiance qualification expects the baseline or candidate source arm.'));
} else {
  const app = new Application({
    scenes: { DirectLightingBenchmark, HistoricalRadianceBenchmark, RadianceRoomsBenchmark },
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
  const scene = settings.scenario.startsWith('direct-')
    ? DirectLightingBenchmark
    : settings.scenario === 'radiance-historical'
      ? HistoricalRadianceBenchmark
      : RadianceRoomsBenchmark;
  void start(app, scene).catch(fail);
}
