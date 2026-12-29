import { Color } from '@codexo/exojs';
import { AssetPack } from '@codexo/exojs/exopack';
import { GltfAssetType, type GltfInstance } from '@codexo/exojs/gltf';
import { Box3, Rectangle, Vector3 } from '@codexo/exojs/math';
import { Sprite, type Texture } from '@codexo/exojs/rendering';
import { createSphere3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/spatial';
import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { ParticleShape3D, ParticleSystem3D, VisualEffect, VisualEffectInstance } from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { choice, slider, toggle } from '@examples/runtime';

import type { Preview, PreviewContext } from '../../debug-layer/asset-browser.js';
import { GateFilter, gateFragment, gateWgsl } from './GateFilter.js';

const palette = { Glacier: 0x64ecff, Ember: 0xff9a42, Orchid: 0xd291ff };
const colors = Object.keys(palette) as Array<keyof typeof palette>;
const packFacts = (pack: AssetPack): Preview['facts'] => [
  ['Fetched', formatSize(pack.stats.sourceBytes)],
  ['Blocks', String(pack.stats.fetchedBlocks)],
  ['Contents', pack.entries.map(entry => entry.key.split('/').pop()).join(', ')],
];
// Fresh particle instances have a 3,600-step seek limit. Avoid replaying an
// unbounded continuous effect in copied examples.
const stillTime = (elapsed: number): number => (elapsed > 59 ? 1.55 : elapsed);
const formatSize = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

export const openEffect = async ({ item, scope, source, scene, area, program }: PreviewContext): Promise<Preview> => {
  // These small previews use CPU simulation so seeking and playback have the
  // same behavior on both backends. Leave the authored files unchanged.
  const raw = await scope.load({ type: 'json', source, parse: (data: unknown) => VisualEffect.fromJSON(data).document });
  const textures = new Map<string, Texture>();
  await Promise.all(
    Object.entries(raw.resources).map(async ([name, resource]) => {
      if (resource.type === 'texture') {
        textures.set(name, await scope.load({ type: 'texture', source: new URL(resource.source, source).href }));
      }
    }),
  );
  const effect = VisualEffect.fromJSON(
    {
      ...raw,
      timeline: raw.timeline.map(entry =>
        entry.layer.type === 'particles' ? { ...entry, layer: { ...entry.layer, simulation: 'cpu' } } : entry,
      ),
    },
    { textures },
  );
  const defaults = effect.document.parameters;
  let intensity = Number(defaults.intensity?.default ?? 1);
  let color = Number.parseInt(String(defaults.color?.default ?? '#64ecff').slice(1), 16);
  const instance = new VisualEffectInstance(effect, { seed: 42 });
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const span = effect.id === 'map-campfire' ? 350 : effect.id === 'ion-drift' ? 490 : 560;
  const anchor = effect.id === 'map-campfire' ? 0.78 : effect.id === 'ion-drift' ? 0.66 : 0.5;

  const layout = () => {
    const scale = Math.min(area.width / span, area.height / span);
    instance.setScale(scale).setPosition(area.x + area.width / 2, area.height * anchor);
  };

  layout();
  const still = () => instance.seek(Number.isFinite(effect.duration) ? Math.min(effect.duration * 0.25, 0.42) : 1.55);

  if (!playing) {
    still();
  }

  const document = () => ({
    ...effect.document,
    parameters: {
      ...defaults,
      intensity: { ...defaults.intensity, default: intensity },
      color: { ...defaults.color, default: `#${color.toString(16).padStart(6, '0')}` },
    },
  });

  return {
    world: [],
    overlay: [instance],
    bounds: null,
    resize: layout,
    facts: [
      ['Layers', String(effect.document.timeline.length)],
      ['Duration', Number.isFinite(effect.duration) ? `${effect.duration.toFixed(2)} s` : 'Continuous'],
    ],
    update(delta) {
      if (playing) {
        if (instance.state === 'completed') {
          instance.replay();
        }

        instance.update(delta);
      }
    },
    mount(host) {
      host({
        title: 'Playback',
        controls: {
          intensity: slider('Intensity', { min: 0, max: 3, step: 0.05, value: intensity }),
          tint: choice('Tint', ['Original', ...colors] as const, 'Original'),
          motion: toggle('Motion', playing),
        },
        actions: {
          Replay: () => {
            instance.replay();

            if (!playing) {
              still();
            }
          },
          Data: () => void scene.showData(),
          Code: () => scene.showCode(),
        },
        onChange: (_key, _value, values) => {
          playing = values.motion;
          intensity = values.intensity;
          color = values.tint === 'Original' ? Number.parseInt(String(defaults.color!.default).slice(1), 16) : palette[values.tint];
          instance.setParameters({ intensity, color: new Color(color) });

          if (!playing && _key !== 'motion') {
            instance.replay();
            still();
          }
        },
      });
    },
    snippet: () =>
      program(
        [
          "import { Application, Color, Scene, type Seconds } from '@codexo/exojs';",
          "import type { Texture } from '@codexo/exojs/rendering';",
          "import { ParticleShape3D, ParticleSystem3D, VisualEffect, VisualEffectInstance } from '@codexo/exojs/vfx';",
        ],
        `  private fx!: VisualEffectInstance;
  override async load(): Promise<void> {
    const source = assets.${item.key}.source;
    const raw = await this.loader.load({ type: 'json', source, parse: (data: unknown) => VisualEffect.fromJSON(data).document });
    const textures = new Map<string, Texture>();
    for (const [name, resource] of Object.entries(raw.resources)) {
      if (resource.type === 'texture') textures.set(name, await this.loader.load({ type: 'texture', source: new URL(resource.source, source).href }));
    }
    const effect = VisualEffect.fromJSON({ ...raw, timeline: raw.timeline.map(entry => entry.layer.type === 'particles'
      ? { ...entry, layer: { ...entry.layer, simulation: 'cpu' } } : entry) }, { textures });
    this.fx = new VisualEffectInstance(effect, { seed: 42, position: { x: 640, y: ${720 * anchor} }, scale: 720 / ${span},
      parameters: { intensity: ${intensity}, color: new Color(0x${color.toString(16)}) } });
    this.root.addChild(this.fx);
    ${playing ? '' : `this.fx.seek(${stillTime(instance.elapsed)});`}
  }
  override update(delta: Seconds): void { ${playing ? "if (this.fx.state === 'completed') this.fx.replay(); this.fx.update(delta);" : 'void delta;'} }`,
      ),
    data: () => Promise.resolve(document()),
    dispose: () => instance.destroy(),
  };
};

// The two projections are decoded through the selection's normal texture
// loader. No global pack mount survives rapid changes of the selected asset.
const packLimit = (context: PreviewContext): number => context.manifest?.bytes ?? 2_200_000;

const packed = async (context: PreviewContext, keys: readonly string[]): Promise<{ textures: Texture[]; facts: Preview['facts'] }> => {
  const pack = new AssetPack(context.source, { source: { immutable: true, maxFallbackBytes: packLimit(context) } });

  try {
    const { signal } = context;
    await pack.open({ signal });
    const textures = await Promise.all(
      keys.map(async key => {
        const bytes = await pack.read(key, { signal });
        signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }));

        try {
          return await context.scope.load({
            type: 'texture',
            source: url,
            textureOptions: {
              premultiplyAlpha: context.item.kind !== 'material',
              colorSpace: key.endsWith('orm.webp') || key.endsWith('normal.webp') ? 'none' : 'srgb',
            },
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      }),
    );

    return { textures, facts: packFacts(pack) };
  } finally {
    await pack.close();
  }
};

// Scope-owned textures outlive the mount. Release it even if scene loading
// fails before unload can run, including failure during the mount itself.
const packedSnippet = (context: PreviewContext, keys: string[]): string => `private async loadMaps() {
    const loader = this.app.loader;
    const pack = new AssetPack(assets.${context.item.key}.source, { source: { immutable: true, maxFallbackBytes: ${packLimit(context)} } });
    try {
      await loader.mount(pack);
      return await Promise.all(${JSON.stringify(keys)}.map(source =>
        this.loader.load({ type:'texture', source, textureOptions:{
          premultiplyAlpha:${context.item.kind !== 'material'},
          colorSpace:source.endsWith('normal.webp') || source.endsWith('orm.webp') ? 'none' : 'srgb'
        } })));
    } finally {
      loader.unmount(pack);
      await pack.close();
    }
  }`;

export const openGate = async (context: PreviewContext): Promise<Preview> => {
  const { area, scene, program } = context;
  const [{ textures, facts }, definition] = await Promise.all([
    packed(context, ['gate/court.webp', 'gate/horizon.webp']),
    context.scope.load({ type: VisualEffect, source: assets.effects.ionDrift.source }),
  ]);
  context.signal.throwIfAborted();
  const gate = new GateFilter(textures[1]!);
  const image = new Sprite(textures[0]!);
  const sparks = new VisualEffectInstance(definition, { seed: 42 });
  image.filters = [gate];
  let elapsed = 0,
    age = 1;
  const settings = { radius: 0.264, energy: 1, scanlines: 0.4, tint: [0.02, 0.65, 1] as readonly [number, number, number] };
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let enabled = true;
  let sparkColor: number = palette.Glacier;
  const configure = () => gate.configure(settings, area.width / area.height, elapsed, age);

  const layout = () => {
    const texture = textures[0]!;
    const cover = Math.max(area.width / texture.width, area.height / texture.height);
    const w = area.width / cover,
      h = area.height / cover;
    image.setTextureFrame(new Rectangle((texture.width - w) / 2, (texture.height - h) * 0.54, w, h));
    image.setPosition(area.x, 0);
    image.width = area.width;
    image.height = area.height;
    sparks.setPosition(area.x + area.width / 2, area.height * 0.68).setScale(Math.min(area.width, area.height) / 520);
    configure();
  };

  layout();

  const pulse = () => {
    age = 0;
    configure();
    sparks.replay();
  };

  return {
    world: [],
    overlay: [image, sparks],
    bounds: null,
    facts: [['Projection', '1600 × 1100'], ...facts],
    resize: layout,
    tap: pulse,
    update(delta) {
      if (playing) {
        elapsed += delta;
        sparks.update(delta);
      }

      if (age < 1) {
        age = Math.min(1, age + delta);
      }

      configure();
    },
    mount(host) {
      host({
        title: 'Gate field',
        controls: {
          enabled: toggle('Effect', enabled),
          size: slider('Radius', { min: 0.12, max: 0.32, step: 0.002, value: settings.radius }),
          energy: slider('Glow', { min: 0, max: 2, step: 0.02, value: settings.energy }),
          veil: slider('Scanlines', { min: 0, max: 2, step: 0.02, value: settings.scanlines }),
          tint: choice('Spectrum', colors, 'Glacier'),
          motion: toggle('Motion', playing),
        },
        actions: {
          Pulse: pulse,
          Code: () => scene.showCode(),
          GLSL: () => scene.openSource('GLSL', gateFragment),
          WGSL: () => scene.openSource('WGSL', gateWgsl),
        },
        onChange: (_key, _value, values) => {
          playing = values.motion;
          settings.radius = values.size;
          settings.energy = values.energy;
          settings.scanlines = values.veil;
          settings.tint = values.tint === 'Glacier' ? [0.02, 0.65, 1] : values.tint === 'Ember' ? [1, 0.21, 0.021] : [0.56, 0.11, 1];

          if (enabled !== values.enabled) {
            enabled = values.enabled;
            image.filters = enabled ? [gate] : [];
          }

          sparks.visible = enabled && values.energy > 0;
          sparkColor = palette[values.tint];
          sparks.setParameters({ color: new Color(sparkColor), intensity: values.energy });
          configure();
        },
      });
    },
    snippet: () =>
      program(
        [
          "import { Application, Scene, type Seconds } from '@codexo/exojs';",
          "import { AssetPack } from '@codexo/exojs/exopack';",
          "import { Rectangle } from '@codexo/exojs/math';",
          "import { ShaderFilter, Sprite } from '@codexo/exojs/rendering';",
          "import { Color } from '@codexo/exojs';",
          "import { ParticleShape3D, ParticleSystem3D, VisualEffect, VisualEffectInstance } from '@codexo/exojs/vfx';",
        ],
        `  ${packedSnippet(context, ['gate/court.webp', 'gate/horizon.webp'])}
  private filter!: ShaderFilter;
  private time = ${elapsed};
  private sparks!: VisualEffectInstance;
  override async load(): Promise<void> {
    const [court, lake] = await this.loadMaps();
    this.filter = this.track(new ShaderFilter({
      glsl: { fragment: \`${gateFragment}\` },
      wgsl: \`${gateWgsl}\`,
      uniforms: { uField: [0,${settings.radius},${settings.energy},1280/720], uTint: [${settings.tint.join(',')},${settings.scanlines}], uTiming:[1,0,0,0], uHorizon: lake! }
    }));
    const scene = new Sprite(court!);
    scene.setTextureFrame(new Rectangle(0, (1100 - 900) * 0.54, 1600, 900));
    scene.width = 1280;
    scene.height = 720;
    scene.filters = ${enabled ? '[this.filter]' : '[]'};
    const spray=await this.loader.load({type:VisualEffect,source:assets.effects.ionDrift.source});
    this.sparks=new VisualEffectInstance(spray,{seed:42,position:{x:640,y:490},scale:720/520,
      parameters:{intensity:${settings.energy},color:new Color(0x${sparkColor.toString(16)})}});
    this.sparks.visible=${enabled && settings.energy > 0};
    this.root.addChild(scene,this.sparks);
    ${!playing && sparks.elapsed > 0 ? `this.sparks.seek(${stillTime(sparks.elapsed)});` : ''}
  }
  override update(delta: Seconds): void {
    if (${playing}) this.sparks.update(delta);
    this.time += delta * ${playing ? 1 : 0};
    this.filter.setUniform('uField',[this.time,${settings.radius},${settings.energy},1280/720]);
  }`,
      ),
    dispose() {
      sparks.destroy();
      image.destroy();
      gate.destroy();
    },
  };
};

// A native, local-space particle preset. Its shape, depth test and camera
// all live in the same scene as the material. No extra texture payload.
const orbitalOptions = {
  capacity: 768,
  execution: 'cpu',
  simulationSpace: 'local',
  lifetime: 2.4,
  seed: 932,
  transparency: 'additive',
  emissive: 1.6,
  size: 0.014,
  fadeOut: 0.7,
} as const;

export const createIonOrbit = (): ParticleSystem3D => {
  const ring: number[] = [];

  for (let i = 0; i < 96; i++) {
    const a = (2 * Math.PI * i) / 96;
    ring.push(1.23 * Math.cos(a), 0.08 * Math.sin(3 * a), 1.23 * Math.sin(a));
  }

  const shape = ParticleShape3D.fromPath(ring, { count: 384, closed: true, color: 0xffffcf59 });
  const particles = new ParticleSystem3D({ ...orbitalOptions, shape });
  particles.emit(480, { radius: 0.018, spread: 0.035 });
  particles.update(1 / 60);
  particles.setRotationEuler(0, 0.12, -0.36);

  return particles;
};

export const openSpatial = async (context: PreviewContext): Promise<Preview> => {
  const { area, item, scope, scene, source, program } = context;
  const root = new Node3D();
  const box = new Box3();
  const view = new SpatialView(root, undefined, { width: area.width, height: area.height, present: false, clear: new Color(0x171c24) });
  const environment = view.environment;
  environment.sun.direction.set(-0.45, 0.68, 0.76);
  environment.sun.intensity = 2.2;
  environment.ambientIntensity = 0.85;
  environment.shadowEnabled = false;
  const facts: Array<readonly [string, string]> = [];
  let material: PbrMaterial3D | undefined;
  let geometry: ReturnType<typeof createSphere3D> | undefined;
  let halo: ParticleSystem3D | undefined;
  let orbitAge = 0;
  let fractional = 0;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let model: GltfInstance | undefined;
  let clips: string[] = [];
  let animation = 0;

  const dispose = () => {
    view.destroy();
    root.destroy();
    material?.destroy();
    geometry?.destroy();
  };

  try {
    if (item.kind === 'material') {
      const { textures, facts: stats } = await packed(context, ['alloy/color.webp', 'alloy/normal.webp', 'alloy/orm.webp']);
      context.signal.throwIfAborted();
      material = new PbrMaterial3D({
        baseColorTexture: { texture: textures[0]! },
        normalTexture: { texture: textures[1]! },
        metallicRoughnessTexture: { texture: textures[2]! },
        occlusionTexture: { texture: textures[2]! },
        roughnessFactor: 0.85,
        metallicFactor: 0.65,
      });
      geometry = createSphere3D(1, 96, 64);
      const orb = new Mesh3D(geometry, material);
      root.addChild(orb);
      orb.getWorldBounds(box);
      facts.push(['Maps', 'Color / Normal GL / ORM'], ['Pixels', '512 × 512'], ...stats);
    } else {
      const resource = await scope.load({ type: GltfAssetType, source });
      context.signal.throwIfAborted();
      model = resource.instantiate({ loop: true });
      root.addChild(model);
      clips = resource.animations.map((clip, i) => `${i + 1} · ${clip.name || 'Clip'}`);

      if (clips.length) {
        model.playAnimation(0);
      }

      root.updateWorldTransforms();
      const part = new Box3();

      for (const mesh of [...model.meshes, ...model.instancedMeshes]) {
        box.union(mesh.getWorldBounds(part));
      }

      facts.push(
        ['Meshes', String(resource.meshes.length)],
        ['Animations', String(clips.length)],
        ['Materials', String(resource.materials.length)],
      );
    }

    if (box.empty) {
      throw new Error('No visible mesh bounds in this asset.');
    }

    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const radius = material ? 1 : Math.max(0.001, Math.hypot(size.x, size.y, size.z) * 0.5);
    let yaw = 0.28,
      pitch = 0.13,
      distance = 1,
      spin = false,
      motion = true;

    const pose = () => {
      const aspect = Math.min(1, area.width / area.height);
      const range = (radius * distance * (halo ? 3.15 : 2.35)) / aspect;
      view.camera.near = radius * 0.01;
      view.camera.far = range + radius * 8;
      view.camera.setOrbit(yaw, pitch, range, center.x, center.y, center.z);
    };

    const layout = () => {
      view.resize(area.width, area.height);
      view.display.setPosition(area.x, 0);
      pose();
    };

    layout();
    const orbit = () => Math.round(Math.atan2(Math.sin(yaw), Math.cos(yaw)) * 100) / 100;
    let syncOrbit: (() => void) | undefined;

    return {
      preset: () => ({ orbit: orbit() }),
      world: [],
      overlay: [view.display],
      bounds: null,
      facts,
      resize: layout,
      prepare: renderer => {
        view.render(renderer);
      },
      update(delta) {
        if (halo && !reduced) {
          orbitAge += delta;
          fractional += delta * 240;
          const count = Math.floor(fractional);
          fractional -= count;

          if (count) {
            halo.emit(count, { radius: 0.018, spread: 0.035 });
          }

          halo.update(delta);
          halo.setRotationEuler(orbitAge * 0.36, 0.12, -0.36);
        }

        if (spin) {
          yaw += delta * 0.25;
          pose();
        }

        if (motion) {
          model?.animator?.update(delta);
        }
      },
      mount(host) {
        const panel = host({
          title: material ? 'Surface' : 'Turntable',
          controls: {
            orbit: slider('Orbit', { min: -3.14, max: 3.14, value: yaw, step: 0.01 }),
            tilt: slider('Tilt', { min: -1.45, max: 1.45, value: pitch, step: 0.01 }),
            distance: slider('Distance', { min: 0.55, max: 2, value: 1, step: 0.01 }),
            spin: toggle('Auto rotate', false),
            ...(material
              ? {
                  halo: toggle('Ion orbit', false),
                  rough: slider('Roughness', { min: 0.05, max: 1, step: 0.01, value: 0.85 }),
                  metal: slider('Metallic', { min: 0, max: 1, step: 0.01, value: 0.65 }),
                }
              : {}),
            ...(clips.length ? { clip: choice('Clip', clips, clips[0]!), motion: toggle('Animate', true) } : {}),
          },
          actions: { Code: () => scene.showCode() },
          onChange: (key, value) => {
            if (key === 'orbit') {
              yaw = Number(value);
            }

            if (key === 'tilt') {
              pitch = Number(value);
            }

            if (key === 'distance') {
              distance = Number(value);
            }

            if (key === 'spin') {
              const stopped = spin && !value;
              spin = Boolean(value);

              if (stopped) {
                syncOrbit?.();
              }
            }

            if (key === 'motion') {
              motion = Boolean(value);
            }

            if (key === 'clip') {
              animation = clips.indexOf(String(value));
              model?.playAnimation(animation);
            }

            if (material && key === 'halo') {
              if (value && !halo) {
                halo = createIonOrbit();
                orbitAge = fractional = 0;
                root.addChild(halo);
              } else if (!value && halo) {
                halo.destroy();
                halo = undefined;
              }
            }

            if (material && key === 'rough') {
              material.roughnessFactor = Number(value);
            }

            if (material && key === 'metal') {
              material.metallicFactor = Number(value);
            }

            pose();
          },
        });
        syncOrbit = () => panel.set('orbit', orbit());
      },
      snippet: () =>
        program(
          [
            "import { Application, Scene, type Seconds } from '@codexo/exojs';",
            ...(halo ? ["import { ParticleShape3D, ParticleSystem3D } from '@codexo/exojs/vfx';"] : []),
            "import { type RenderingContext } from '@codexo/exojs/rendering';",
            ...(material
              ? [
                  "import { AssetPack } from '@codexo/exojs/exopack';",
                  "import { createSphere3D, Mesh3D, SpatialView } from '@codexo/exojs/spatial';",
                  "import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';",
                ]
              : [
                  "import { GltfAssetType, type GltfInstance } from '@codexo/exojs/gltf';",
                  "import { SpatialView } from '@codexo/exojs/spatial';",
                ]),
          ],
          `  private view!: SpatialView;
  ${halo ? 'private halo!: ParticleSystem3D; private age=0; private fractional=0;' : ''}
  ${spin ? `private orbit = ${yaw};` : ''}
  ${material ? packedSnippet(context, ['alloy/color.webp', 'alloy/normal.webp', 'alloy/orm.webp']) : 'private instance!: GltfInstance;'}
  override async load(): Promise<void> {
    ${
      material
        ? `const [color, normal, orm] = await this.loadMaps();
    const paint = this.track(new PbrMaterial3D({
      baseColorTexture:{texture:color!}, normalTexture:{texture:normal!},
      metallicRoughnessTexture:{texture:orm!}, occlusionTexture:{texture:orm!},
      roughnessFactor:${material.roughnessFactor},metallicFactor:${material.metallicFactor}
    }));
    const object = this.track(new Mesh3D(this.track(createSphere3D(1,96,64)),paint));`
        : `const model = await this.loader.load({type:GltfAssetType,source:assets.${item.key}.source});
    const object = this.instance = this.track(model.instantiate({loop:true}));
    ${clips.length ? `object.playAnimation(${animation});` : ''}`
    }
    ${
      halo
        ? `const path:number[]=[];
    for(let i=0;i<96;i++){
      const a=i*Math.PI*2/96;
      path.push(1.23*Math.cos(a),0.08*Math.sin(3*a),1.23*Math.sin(a));
    }
    const shape=ParticleShape3D.fromPath(path,{count:384,closed:true,color:0xffffcf59});
    this.halo = new ParticleSystem3D({ ...${JSON.stringify(orbitalOptions)}, shape });
    this.halo.emit(480,{radius:0.018,spread:0.035});
    this.halo.update(1/60);
    this.halo.setRotationEuler(0,0.12,-0.36);
    object.addChild(this.halo);`
        : ''
    }
    this.view = this.track(new SpatialView(object, undefined, { width:1280, height:720, present:false }));
    this.view.environment.sun.direction.set(-0.45,0.68,0.76);
    this.view.environment.sun.intensity=2.2;
    this.view.environment.ambientIntensity=0.85;
    this.view.camera.near=${radius * 0.01};
    this.view.camera.far=${radius * (distance * (halo ? 3.15 : 2.35) + 8)};
    this.view.camera.setOrbit(${yaw},${pitch},${radius * distance * (halo ? 3.15 : 2.35)},${center.x},${center.y},${center.z});
    this.root.addChild(this.view.display);
  }
  override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
  override update(delta:Seconds):void {
    ${
      halo && !reduced
        ? `this.age+=delta;
    this.fractional+=delta*240;
    const count=Math.floor(this.fractional);
    this.fractional-=count;
    if(count)this.halo.emit(count,{radius:0.018,spread:0.035});
    this.halo.update(delta);
    this.halo.setRotationEuler(this.age*0.36,0.12,-0.36);`
        : ''
    }
    ${!material && motion ? 'this.instance.animator?.update(delta);' : ''}
    ${spin ? `this.view.camera.setOrbit(this.orbit += delta*0.25,${[pitch, radius * distance * (halo ? 3.15 : 2.35), center.x, center.y, center.z].join(',')});` : ''}
  }`,
        ),
      dispose,
    };
  } catch (error) {
    dispose();

    throw error;
  }
};
