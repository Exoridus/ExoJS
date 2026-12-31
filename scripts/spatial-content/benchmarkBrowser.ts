import { Application, Color, Scene } from '@codexo/exojs';
import { type AnimationController } from '@codexo/exojs/animation';
import { createModelAnimationController3D } from '@codexo/exojs/animation';
import { DeformedMesh3D, PoseAtlas3D } from '@codexo/exojs/rendering/3d';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Box3 } from '@codexo/exojs/math';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { DataTexture, type RenderingContext, Texture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, createSphere3D, Material3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { PbrEnvironment, PbrMaterial3D } from '@codexo/exojs/rendering/3d';

import { wayfarerUpperBody } from '../../examples/shared/wayfarer-animation.ts';
import { finishMeasuredFrames } from '../qualification/spatial/completion.ts';
import type { ContentResult, ContentWindow } from './benchmarkTypes.ts';

const host = window as unknown as ContentWindow;
const settings = host.__CONTENT_SETTINGS__;
const result: ContentResult = (host.__CONTENT_RESULT__ = {
  status: 'starting',
  error: null,
  adapter: null,
  gpuTiming: false,
  modelReadyMs: null,
  instantiateMs: null,
  queueDrainWallMs: null,
  metadata: {},
  samples: [],
  initialFrames: [],
});

const fail = (error: unknown): void => {
  result.status = 'failed';
  result.error ??= error instanceof Error ? error.message : String(error);
};

const characterScenario = ['characters', 'layers', 'morph', 'hidden', 'shadows', 'multi-view'].includes(settings.scenario);

class ContentScene extends Scene {
  private readonly _world = this.track(new Node3D());
  private readonly _instances: GltfInstance[] = [];
  private readonly _controllers: Array<AnimationController | null> = [];
  private readonly _views: SpatialView[] = [];
  private _model: GltfModel | null = null;
  private _frame = 0;
  private _animationMs = 0;
  private _submissionMs = 0;
  private _skeletonMs = 0;
  private _paletteMs = 0;
  private _poseBytes = 0;
  private _changedTextures = 0;
  private readonly _poseMeshes: DeformedMesh3D[] = [];
  private readonly _poseVersions = new Map<DataTexture, number>();

  public override async load(): Promise<void> {
    if (characterScenario || settings.scenario === 'assets') {
      const started = performance.now();
      this._model = await this.assets.load({ type: GltfAssetType, source: settings.asset });
      result.modelReadyMs = performance.now() - started;
    }
  }

  public override init(): void {
    const started = performance.now();
    const columns = Math.ceil(Math.sqrt(settings.count));
    const extent = Math.max(3, columns * 1.65);
    const atmosphere = new SpatialEnvironment();
    atmosphere.shadowEnabled = settings.scenario === 'shadows';
    atmosphere.shadowExtent = extent;
    atmosphere.ambientIntensity = 0.3;
    atmosphere.sunIntensity = 1.6;
    atmosphere.sunDirection.set(-0.4, 0.85, 0.45);

    if (this._model !== null) {
      this._createModels(columns);
    } else {
      this._createMaterials(columns);
    }

    const floorGeometry = this.track(createBox3D(extent * 1.2, 0.12, extent * 1.2));
    const floorMaterial = this.track(new Material3D({ color: 0x263542, specular: 0.05 }));
    this._world.addChild(new Mesh3D(floorGeometry, floorMaterial).setPosition(0, -0.15, 0));
    const viewCount = settings.scenario === 'multi-view' ? 2 : 1;

    for (let index = 0; index < viewCount; index++) {
      const camera = this.track(new Camera3D({ near: 0.1, far: extent * 8 }));
      camera.setOrbit(0.55 + index * 0.9, 0.45, extent * 1.65);
      const view = this.track(
        new SpatialView(this._world, camera, {
          width: Math.floor(settings.width / viewCount),
          height: settings.height,
          format: TextureFormat.Rgba16F,
          environment: atmosphere,
          shadowMapSize: 1024,
          clear: new Color(0x101923),
        }),
      );
      view.display.x = (index * settings.width) / viewCount;
      this._views.push(view);
    }

    result.instantiateMs = performance.now() - started;
    result.metadata['scenario'] = settings.scenario;
    result.metadata['population'] = settings.count;
    result.metadata['viewCount'] = viewCount;
    result.metadata['shadowMapSize'] = atmosphere.shadowEnabled ? 1024 : 0;
    result.metadata['frameClock'] =
      settings.scenario === 'assets'
        ? 'Native scene frames with the imported pose; no controller updates or attached AnimationSystem'
        : 'Native AnimationController.update(1/60), manual deterministic qualification clock; no attached AnimationSystem';
    result.metadata['output'] = 'Native Spatial HDR RenderTexture, native 2D composite, Core reinhard output transform';
    result.metadata['modelReadyBoundary'] =
      'Loader total: request, dependency resolution, decoding, validation and native CPU resources; GPU preparation is the first rendered frame';
    result.metadata['gpuTimingBoundary'] =
      'Last asynchronously available native query; may repeat or belong to warmup; no query identity or synchronous GPU completion inside measured frames';
    result.metadata['animationLoop'] = characterScenario;
    this._installMeasurements();
  }

  private _createModels(columns: number): void {
    const model = this._model!;
    const clip = model.animations.find(value => /walk/i.test(value.name))?.name ?? 0;
    const locomotion = characterScenario ? model.animations[model.animationIndex(clip)]! : null;
    const upperBody = settings.scenario === 'layers' ? wayfarerUpperBody(model) : null;
    let assetPlacement = { scale: 1, x: 0, y: 0, z: 0 };

    for (let index = 0; index < settings.count; index++) {
      const instance = model.instantiate({ loop: characterScenario });
      this._world.addChild(instance);

      if (settings.scenario === 'assets' && index === 0) {
        const bounds = new Box3();
        const scratch = new Box3();
        instance.traverse(node => bounds.union(node.getWorldBounds(scratch)));

        if (bounds.empty) {
          throw new Error('The assets workload requires renderable content in the selected scene.');
        }

        const span = Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z);
        const scale = span > 0 ? 1.5 / span : 1;
        assetPlacement = {
          scale,
          x: -(bounds.min.x * 0.5 + bounds.max.x * 0.5) * scale,
          y: -bounds.min.y * scale,
          z: -(bounds.min.z * 0.5 + bounds.max.z * 0.5) * scale,
        };
        result.metadata['assetPlacement'] = {
          ...assetPlacement,
          sourceBounds: { min: [bounds.min.x, bounds.min.y, bounds.min.z], max: [bounds.max.x, bounds.max.y, bounds.max.z] },
          purpose: 'Frame imported content at a 1.5-unit maximum span without editing geometry or its authored hierarchy',
        };
      }

      instance
        .setScale(assetPlacement.scale)
        .setPosition(
          ((index % columns) - (columns - 1) / 2) * 1.65 + assetPlacement.x,
          assetPlacement.y,
          (Math.floor(index / columns) - (columns - 1) / 2) * 1.65 + assetPlacement.z,
        );

      if (settings.scenario === 'hidden' && index % 2 !== 0) {
        instance.visible = false;
      }

      let controller: AnimationController | null = null;

      if (locomotion !== null) {
        controller = instance.animator!;

        if (upperBody === null) {
          instance.playAnimation(clip);
        } else {
          instance.removeComponent(controller);
          controller = instance.addComponent(
            createModelAnimationController3D({
              target: instance.animationTarget,
              states: { locomotion: { clip: locomotion, loop: true } },
              initial: 'locomotion',
              layers: {
                upper: {
                  states: { upperAction: { clip: upperBody.clip, loop: true } },
                  initial: 'upperAction',
                  mask: upperBody.mask,
                },
              },
            }),
          );
          controller.evaluate();
          controller.seek((index * 0.38196601125) % Math.max(upperBody.clip.duration, 0.01), 'upper');
        }

        controller.seek((index * 0.61803398875) % Math.max(locomotion.duration, 0.01));
      }

      this._instances.push(instance);
      this._controllers.push(controller);
    }

    if (settings.poseMode !== 'off') {
      const atlases: PoseAtlas3D[] = [];

      for (const actor of this._instances) {
        for (const [index, mesh] of actor.meshes.entries()) {
          if (!(mesh instanceof DeformedMesh3D) || mesh.deformation.skin === null) {
            continue;
          }

          if (settings.poseMode === 'atlas') {
            const atlas = (atlases[index] ??= this.track(new PoseAtlas3D(settings.count)));

            if (!atlas.tryAdd(mesh)) {
              throw new Error(`Unsupported atlas primitive: ${index}`);
            }
          }

          this._poseMeshes.push(mesh);
        }
      }

      if (!this._poseMeshes.length) {
        throw new Error('Pose measurement requires skinned primitives.');
      }

      result.metadata['poseProbe'] = {
        mode: settings.poseMode,
        primitives: this._poseMeshes.length,
        skeletonMs: 'SkeletonPose3D.update after controller evaluation',
        paletteMs: 'Render material lookup, version check, palette generation, packing and dirty publication before normal preparation',
        submissionMs: 'Spatial preparation (including second cached lookup), rendering and composite',
        changedPoseTextures: 'Distinct changed pose textures before visibility, an upper bound on single-view uploads',
        poseBytes: 'Allocated pose texture bytes, excluding shared skin and morph definitions and CPU backing',
      };
    }

    result.metadata['animationLayers'] = {
      activeLayers: locomotion === null ? 0 : upperBody === null ? 1 : 2,
      baseClip: locomotion?.name ?? null,
      upperClip: upperBody?.clip.name ?? null,
      upperJointNames: upperBody?.jointNames ?? [],
      upperMask: upperBody?.mask ?? [],
      upperWeight: upperBody === null ? 0 : 1,
      blending: locomotion === null ? null : 'native normalized quaternion override',
    };

    const primitives = model.meshes.flatMap(mesh => mesh.primitives);
    result.metadata['model'] = {
      generator: model.generator,
      meshes: model.meshes.length,
      primitives: primitives.length,
      vertices: primitives.reduce((sum, primitive) => sum + primitive.geometry.vertexCount, 0),
      triangles: primitives.reduce((sum, primitive) => sum + primitive.geometry.indexCount / 3, 0),
      joints: model.skins.map(skin => skin.jointCount),
      clips: model.animations.map(clip => ({ name: clip.name, duration: clip.duration })),
      morphTargets: model.meshes.map(mesh => mesh.targetNames),
      influenceSets: primitives.map(primitive => [...primitive.skinWeights.values()].map(skin => skin.influences)),
      sharedGeometryCount: new Set(this._instances.flatMap(instance => instance.meshes.map(mesh => mesh.geometry))).size,
      sharedMaterialCount: new Set(this._instances.flatMap(instance => instance.meshes.map(mesh => mesh.material))).size,
    };
  }

  private _createMaterials(columns: number): void {
    const scenario = settings.scenario;
    const geometry = this.track(createSphere3D(0.55, 24, 16));
    let material: Material3D;

    if (scenario === 'unlit' || scenario === 'lit') {
      material = this.track(new Material3D({ color: 0x62b7a5, unlit: scenario === 'unlit' }));
    } else {
      const pbr = this.track(new PbrMaterial3D({ baseColorFactor: [0.2, 0.65, 0.48, 1], metallicFactor: 0.45, roughnessFactor: 0.3 }));
      material = pbr;

      if (scenario === 'environment') {
        const data = new Float32Array(64 * 32 * 3);

        for (let index = 0; index < data.length; index += 3) {
          data.set(index % 192 < 18 ? [5, 3.5, 2] : [0.3, 0.5, 0.8], index);
        }

        pbr.environment = this.track(
          new PbrEnvironment(
            { width: 64, height: 32, data, channels: 3 },
            { specularSize: 32, irradianceSize: 8, brdfSize: 32, sampleCount: 128 },
          ),
        );
      }

      if (['textured', 'normal', 'cutout', 'blend'].includes(scenario)) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const paint = canvas.getContext('2d')!;
        paint.fillStyle = '#d4a857';
        paint.fillRect(0, 0, 64, 64);
        paint.fillStyle = '#457e83';
        paint.fillRect(0, 0, 32, 32);
        paint.fillRect(32, 32, 32, 32);

        if (scenario === 'cutout') {
          paint.clearRect(16, 16, 20, 20);
        }

        pbr.baseColorTexture = {
          texture: this.track(new Texture(canvas, { colorSpace: 'srgb', premultiplyAlpha: false, alphaMode: 'straight', flipY: false })),
        };
      }

      if (scenario === 'normal') {
        pbr.normalTexture = {
          texture: this.track(
            new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8, data: new Uint8Array([180, 128, 230, 255]) }),
          ),
        };
      }

      if (scenario === 'emissive') {
        pbr.emissiveFactor = [2, 0.3, 0.05];
      }

      if (scenario === 'cutout') {
        pbr.alphaMode = 'MASK';
      }

      if (scenario === 'blend') {
        pbr.alphaMode = 'BLEND';
        pbr.baseColorFactor = [0.2, 0.65, 0.48, 0.45];
      }
    }

    for (let index = 0; index < settings.count; index++) {
      this._world.addChild(
        new Mesh3D(geometry, material).setPosition(
          ((index % columns) - (columns - 1) / 2) * 1.65,
          0.6,
          (Math.floor(index / columns) - (columns - 1) / 2) * 1.65,
        ),
      );
    }

    result.metadata['geometry'] = { vertices: geometry.vertexCount, triangles: geometry.indexCount / 3, sharedResources: true };
  }

  public override update(): void {
    const started = performance.now();
    this._frame++;

    for (const [index, instance] of this._instances.entries()) {
      const controller = this._controllers[index]!;

      if (controller !== null) {
        controller.update(1 / 60);
      }

      if (settings.scenario === 'morph') {
        for (const weights of instance.morphWeights.values()) {
          weights.set(0, (Math.sin(this._frame * 0.08 + index) + 1) * 0.5);
        }
      }
    }

    this._animationMs = performance.now() - started;

    if (settings.poseMode !== 'off') {
      const skeleton = performance.now();

      for (const actor of this._instances) {
        for (const pose of actor.skeletons) {
          pose.update();
        }
      }

      const palette = performance.now();
      this._skeletonMs = palette - skeleton;

      for (const mesh of this._poseMeshes) {
        const material = mesh.renderMaterial;

        if (this._frame === 1) {
          const table = material.textureBindings;
          const texture = table?.deformationTextures?.[2] ?? table?.textures[11];

          if (!(texture instanceof DataTexture)) {
            throw new Error('Expected native pose texture.');
          }

          if (!this._poseVersions.has(texture)) {
            this._poseBytes += texture.buffer.byteLength;
            this._poseVersions.set(texture, -1);
          }
        }
      }

      this._paletteMs = performance.now() - palette;
      this._changedTextures = 0;
      this._poseVersions.forEach((version, texture) => {
        if (texture.version !== version) {
          this._changedTextures++;
        }

        this._poseVersions.set(texture, texture.version);
      });
    }
  }

  public override draw(context: RenderingContext): void {
    const started = performance.now();

    for (const view of this._views) {
      view.execute(context);
    }

    this._submissionMs = performance.now() - started;
  }

  // Count actual native writes by CPU backing buffer for the second warmup
  // frame only. Remove instrumentation before collecting any timing samples.
  private _observePoseUploads(): () => void {
    const buffers = new Set([...this._poseVersions.keys()].map(texture => texture.buffer.buffer));
    const uploads = { frame: 2, calls: 0, bytes: 0, allocatedTextures: buffers.size };
    result.metadata['poseWarmupUploads'] = uploads;
    const backend = this.app.backend;

    if (backend.backendType === 'webgpu') {
      const queue = (backend as WebGpuBackend).device.queue;
      const write = queue.writeTexture;

      queue.writeTexture = (destination, data, layout, size) => {
        if (ArrayBuffer.isView(data) && buffers.has(data.buffer)) {
          uploads.calls++;
          uploads.bytes += data.byteLength;
        }

        Reflect.apply(write, queue, [destination, data, layout, size]);
      };

      return () => {
        queue.writeTexture = write;
      };
    }

    const gl = (backend as WebGl2Backend).context;
    const full = gl.texImage2D;
    const partial = gl.texSubImage2D;

    const observe = (args: unknown[], width: number): void => {
      const data = args[8];

      if (ArrayBuffer.isView(data) && buffers.has(data.buffer)) {
        uploads.calls++;
        uploads.bytes += Number(args[width]) * Number(args[width + 1]) * 16;
      }
    };

    gl.texImage2D = new Proxy(full, {
      apply(target, receiver, args: unknown[]) {
        observe(args, 3);
        Reflect.apply(target, receiver, args);
      },
    });
    gl.texSubImage2D = new Proxy(partial, {
      apply(target, receiver, args: unknown[]) {
        observe(args, 4);
        Reflect.apply(target, receiver, args);
      },
    });

    return () => {
      gl.texImage2D = full;
      gl.texSubImage2D = partial;
    };
  }

  private _installMeasurements(): void {
    const backend = this.app.backend;

    if (backend.backendType === 'webgl2') {
      const gl = (backend as WebGl2Backend).context;
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      result.adapter = {
        backend: 'webgl2',
        source: debug === null ? 'unavailable' : 'webgl-debug-renderer-info',
        vendor: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)),
        renderer: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
        architecture: '',
        device: '',
        fallback: null,
      };
    } else {
      const device = (backend as WebGpuBackend).device;
      const info = device.adapterInfo;
      result.adapter = {
        backend: 'webgpu',
        source: 'webgpu-device-adapter-info',
        vendor: info.vendor,
        renderer: info.description,
        architecture: info.architecture,
        device: info.device,
        fallback: (info as GPUAdapterInfo & { isFallbackAdapter?: boolean }).isFallbackAdapter ?? null,
      };
      device.addEventListener('uncapturederror', event => fail(event.error));
    }

    result.gpuTiming = backend.setGpuTimingEnabled(true);
    result.status = 'running';
    let restore: (() => void) | undefined;
    this.systems.add({
      postFrame: (): void => {
        if (result.status !== 'running') {
          return;
        }

        if (settings.poseMode !== 'off' && settings.warmup >= 2) {
          if (this._frame === 1) {
            restore = this._observePoseUploads();
          }

          if (this._frame === 2) {
            restore?.();
          }
        }

        const stats = backend.stats;
        const sample = {
          frame: this._frame,
          cpuFrameMs: stats.frameTimeMs,
          animationMs: this._animationMs,
          submissionMs: this._submissionMs,
          skeletonMs: this._skeletonMs,
          paletteMs: this._paletteMs,
          changedPoseTextures: this._changedTextures,
          poseBytes: this._poseBytes,
          latestAvailableNativeGpuMs: stats.gpuFrameTimeMs,
          drawCalls: stats.drawCalls,
          bufferUploadBytes: stats.bufferUploadBytes,
          textureUploadBytes: stats.textureUploadBytes,
          downloadBytes: stats.downloadBytes,
          gpuMemoryBytes: stats.gpuMemoryBytes,
          jsHeapBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
        };

        if (this._frame <= Math.min(settings.warmup, 8)) {
          result.initialFrames.push(sample);
        }

        if (this._frame > settings.warmup) {
          result.samples.push(sample);
        }

        if (this._frame === settings.warmup + settings.frames) {
          void finishMeasuredFrames(backend, () => this.app.stop(), result, fail);
        }
      },
    });
  }
}

const app = new Application({
  canvas: { width: settings.width, height: settings.height, pixelRatio: 1, mount: document.body },
  backend: { type: settings.backend },
  hello: false,
  clearColor: new Color(0x101923),
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' }, webglAttributes: { antialias: false } },
});
app.onError.add(fail);
app.onBackendLost.add(() => fail(new Error('Native backend lost during measurement.')));

host.__CONTENT_DESTROY__ = async () => {
  await app.destroy();
  const outcome = app.destroyOutcome;
  result.metadata['destroyOutcome'] = {
    status: outcome?.status ?? 'unavailable',
    errors: outcome?.errors.map(error => error.message) ?? [],
  };

  if (outcome?.status !== 'completed') {
    fail(new Error(`Application teardown outcome: ${outcome?.status ?? 'unavailable'}.`));
  }
};

void app.start(ContentScene).catch(fail);
