import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { type LoaderScope } from '@codexo/exojs/assets';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { Vector3 } from '@codexo/exojs/math';
import { Graphics, type RenderingContext, TextureFormat } from '@codexo/exojs/rendering';
import { createBox3D, createCylinder3D, type SpatialPickResult } from '@codexo/exojs/spatial';
import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { Button, Label, Slider } from '@codexo/exojs/ui';
import { assets } from '@codexo/exojs-assets';
import { siteUITheme, startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

interface GalleryAsset {
  readonly title: string;
  readonly source: string;
  readonly summary: string;
  readonly x: number;
  readonly z: number;
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly color: readonly [number, number, number, number];
  model: GltfModel | undefined;
  scope: LoaderScope | undefined;
  readonly instances: GltfInstance[];
  busy: boolean;
}

/** Real glTF files, ordinary Loader scopes, and native scene/animation ownership throughout. */
class AssetGalleryScene extends SpatialShowcaseScene {
  protected readonly heading = 'Native Asset Gallery';
  protected readonly subtitle = 'Three Khronos originals and one Blender character. Real files, shared resources, independent motion.';
  protected readonly instructions = 'Select an exhibit  ·  Duplicate or unload it  ·  Right-drag orbit  ·  Scroll zoom';
  protected override readonly spatialFormat = TextureFormat.Rgba16F;
  private readonly exhibits: GalleryAsset[] = [
    {
      title: 'BoxTextured.gltf',
      source: assets.models.boxTextured.source,
      summary: 'An external PNG, UVs and native samplers.',
      x: -3.4,
      z: 2.5,
      scale: 2.5,
      centerX: 0,
      centerY: -0.5,
      color: [1, 1, 1, 1],
      model: undefined,
      scope: undefined,
      instances: [],
      busy: false,
    },
    {
      title: 'SimpleSkin.gltf',
      source: assets.models.simpleSkin.source,
      summary: 'Two joints, one animated ribbon.',
      x: -3.4,
      z: -3,
      scale: 1.65,
      centerX: 0,
      centerY: 0,
      color: [0.72, 0.4, 0.12, 1],
      model: undefined,
      scope: undefined,
      instances: [],
      busy: false,
    },
    {
      title: 'SimpleMorph.gltf',
      source: assets.models.simpleMorph.source,
      summary: 'Two shape targets, animated weights.',
      x: 3.4,
      z: -3,
      scale: 2.2,
      centerX: 0.5,
      centerY: 0,
      color: [0.68, 0.19, 0.1, 1],
      model: undefined,
      scope: undefined,
      instances: [],
      busy: false,
    },
    {
      title: 'Wayfarer.glb',
      source: assets.models.wayfarer.source,
      summary: 'A complete Blender-exported character.',
      x: 3.4,
      z: 2.5,
      scale: 1.35,
      centerX: 0,
      centerY: 0,
      color: [1, 1, 1, 1],
      model: undefined,
      scope: undefined,
      instances: [],
      busy: false,
    },
  ];
  private selected = 3;
  private materialIndex = 0;
  private worldReady = false;
  private closing = false;
  private readonly selectionButtons: Button[] = [];
  private readonly captions: Array<{ label: Label; position: Vector3 }> = [];
  private readonly projected = new Vector3();
  private readonly details = new Label('', { fontSize: 13, fillColor: new Color(0xdce9e3) });
  private readonly materialLabel = new Label('', { fontSize: 12, fillColor: new Color(0xe4c891) });
  private readonly roughnessValue = new Label('', { fontSize: 12, fillColor: new Color(0xe4c891) });
  private roughness!: Slider;
  private duplicate!: Button;
  private residency!: Button;

  public override async load(): Promise<void> {
    await Promise.all(this.exhibits.map((_, index) => this.loadExhibit(index)));
  }

  private async loadExhibit(index: number): Promise<void> {
    const exhibit = this.exhibits[index]!;

    if (exhibit.busy || exhibit.model !== undefined) {
      return;
    }

    exhibit.busy = true;
    const scope = this.loader.createScope({ name: `gallery/${exhibit.title}` });
    exhibit.scope = scope;

    try {
      exhibit.model = await scope.load({ type: GltfAssetType, source: exhibit.source });

      if (this.closing) {
        scope.destroy();
        exhibit.scope = undefined;
        exhibit.model = undefined;

        return;
      }

      // The two animated Khronos samples have the glTF default material. Give
      // each shared resource one gallery finish; every duplicate sees it.
      if (index === 1 || index === 2) {
        exhibit.model.defaultMaterial.baseColorFactor = exhibit.color;
        exhibit.model.defaultMaterial.metallicFactor = 0.05;
        exhibit.model.defaultMaterial.roughnessFactor = 0.55;
        exhibit.model.defaultMaterial.doubleSided = true;
      }

      if (this.worldReady) {
        this.spawn(exhibit);
      }
    } catch (error) {
      scope.destroy();
      exhibit.scope = undefined;
      exhibit.model = undefined;

      if (!this.closing) {
        throw error;
      }
    } finally {
      exhibit.busy = false;

      if (this.worldReady && !this.closing) {
        this.inspect();
      }
    }
  }

  protected override buildWorld(): void {
    const support = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!support.renderable || !support.filterable) {
      throw new Error('The asset gallery requires native renderable/filterable RGBA16F textures.');
    }

    this.ui.theme = siteUITheme();
    this.distance = 21;
    this.pitch = 0.43;
    this.yaw = 0.12;
    this.targetY = 1.6;
    this.view.viewport.width = 0.75;
    this.view.clear = new Color(0x12212a);
    this.atmosphere.fogDensity = 0;
    this.atmosphere.sun.direction.set(-0.3, 0.65, 0.85);
    this.atmosphere.sun.intensity = 2.1;
    this.atmosphere.ambientIntensity = 0.75;
    this.atmosphere.shadowExtent = 12;
    const floor = this.material(new PbrMaterial3D({ baseColorFactor: [0.055, 0.085, 0.11, 1], metallicFactor: 0, roughnessFactor: 0.85 }));
    const plinth = this.material(new PbrMaterial3D({ baseColorFactor: [0.16, 0.21, 0.24, 1], metallicFactor: 0.3, roughnessFactor: 0.38 }));
    this.mesh(this.geometry(createBox3D(15, 0.45, 13)), floor, 0, -0.3, 0).name = 'Gallery floor';
    const pedestal = this.geometry(createCylinder3D(2.05, 2.15, 0.55, 64));

    for (const [index, exhibit] of this.exhibits.entries()) {
      this.mesh(pedestal, plinth, exhibit.x, 0.25, exhibit.z).name = `${exhibit.title} pedestal`;
      const label = new Label(`${String(index + 1).padStart(2, '0')}  ${exhibit.title}`, {
        fontSize: 12,
        fontWeight: '700',
        fillColor: new Color(0xf3dfba),
      });
      this.ui.addChild(label);
      this.captions.push({ label, position: new Vector3(exhibit.x, 0.65, exhibit.z + 2.1) });
      this.selectionButtons.push(
        this.button(exhibit.title.replace(/\.(?:gltf|glb)$/u, ''), 30 + index * 205, 127, 188, () => {
          this.selected = index;
          this.materialIndex = 0;
          this.inspect();
        }),
      );
      this.spawn(exhibit);
    }

    this.worldReady = true;
    this.buildInspector();
    this.inspect();
  }

  private spawn(exhibit: GalleryAsset): void {
    const model = exhibit.model;

    if (model === undefined || this.closing) {
      return;
    }

    const instance = model.instantiate({ name: `${exhibit.title} / ${exhibit.instances.length + 1}`, loop: true });
    exhibit.instances.push(instance);
    this.spatialRoot.addChild(instance);

    if (model.animations.length > 0) {
      instance.playAnimation(model.animations.some(clip => clip.name === 'Walk') ? 'Walk' : 0);
      instance.animator!.seek(exhibit.instances.length > 1 ? 0.7 : 0).evaluate();
    }

    this.place(exhibit);
  }

  private place(exhibit: GalleryAsset): void {
    const paired = exhibit.instances.length > 1;
    const scale = exhibit.scale * (paired ? 0.65 : 1);

    for (const [index, instance] of exhibit.instances.entries()) {
      instance
        .setScale(scale)
        .setPosition(
          exhibit.x + (paired ? (index === 0 ? -0.95 : 0.95) : 0) - exhibit.centerX * scale,
          0.55 - exhibit.centerY * scale,
          exhibit.z,
        );
    }
  }

  private buildInspector(): void {
    const panel = new Graphics();
    panel.fillColor = new Color(0x10232b, 0.98);
    panel.drawRectangle(974, 138, 276, 488);
    panel.fillColor = new Color(0xe4c891);
    panel.drawRectangle(994, 159, 32, 2);
    this.ui.addChild(panel);
    this.ui.addChild(
      new Label('ASSET INSPECTOR', { fontSize: 16, fontWeight: '700', fillColor: new Color(0xfff0d4) }).setPosition(994, 175),
    );
    this.details.setPosition(994, 210);
    this.materialLabel.setPosition(994, 389);
    this.roughnessValue.setPosition(1196, 431);
    this.ui.addChild(this.details, this.materialLabel, this.roughnessValue);
    this.ui.addChild(new Label('Shared roughness', { fontSize: 12, fillColor: new Color(0xdce9e3) }).setPosition(994, 431));
    this.roughness = new Slider({ width: 232, height: 22, thumbSize: 14, min: 0.05, max: 1, value: 0.5, step: 0.01 }).setPosition(994, 454);
    this.roughness.onChange.add(value => {
      const material = this.inspectedMaterial();

      if (material !== undefined) {
        material.roughnessFactor = value;
      }

      this.roughnessValue.text = value.toFixed(2);
    });
    this.ui.addChild(this.roughness);
    this.button('Next material', 994, 491, 232, () => {
      this.materialIndex++;
      this.inspect();
    });
    this.duplicate = this.button('Duplicate', 994, 536, 110, () => {
      const exhibit = this.exhibits[this.selected]!;

      if (exhibit.instances.length < 2) {
        this.spawn(exhibit);
      } else {
        exhibit.instances.pop()!.destroy();
        this.place(exhibit);
      }

      this.inspect();
    });
    this.residency = this.button('Unload', 1116, 536, 110, () => {
      const exhibit = this.exhibits[this.selected]!;

      if (exhibit.model !== undefined) {
        this.release(exhibit);
        this.inspect();
      } else {
        void this.loadExhibit(this.selected).catch(error => {
          if (!this.closing) {
            this.details.text = `Load failed\n\n${error instanceof Error ? error.message : String(error)}`;
          }
        });
        this.inspect();
      }
    });
    this.ui.addChild(
      new Label('A duplicate shares geometry and finish.\nIts transforms and animation stay independent.', {
        fontSize: 10,
        fillColor: new Color(0xb7cbcb),
      }).setPosition(994, 585),
    );
  }

  private inspectedMaterial(): PbrMaterial3D | undefined {
    const model = this.exhibits[this.selected]!.model;

    if (model === undefined) {
      return undefined;
    }

    return model.materials.length === 0 ? model.defaultMaterial : model.materials[this.materialIndex % model.materials.length]!;
  }

  private inspect(): void {
    if (!this.worldReady || this.roughness === undefined) {
      return;
    }

    const exhibit = this.exhibits[this.selected]!;
    const model = exhibit.model;
    const material = this.inspectedMaterial();
    const primitives = model?.meshes.reduce((count, mesh) => count + mesh.primitives.length, 0) ?? 0;
    const joints = model?.skins.reduce((count, skin) => count + skin.jointCount, 0) ?? 0;
    const morphs = model?.meshes.reduce((count, mesh) => count + mesh.weights.length, 0) ?? 0;
    this.details.text = `${exhibit.title}\n${exhibit.summary}\n\n${
      model === undefined
        ? exhibit.busy
          ? 'Loading through the native Loader…'
          : 'Unloaded.\nInstances and their resource scope released.\nThe other exhibits remain resident.'
        : `${primitives} primitives  ·  ${joints} joints\n${model.animations.length} clips  ·  ${morphs} morph targets\n\n${
            exhibit.instances.length
          } independent instance${exhibit.instances.length === 1 ? '' : 's'}\n${model.materials.length || 1} shared material${
            model.materials.length > 1 ? 's' : ''
          }`
    }`;
    const label =
      model === undefined
        ? 'No resident material'
        : model.materials.length === 0
          ? 'Default glTF material'
          : model.materialDefinitions[this.materialIndex % model.materials.length]!.name;
    this.materialLabel.text =
      label + (material === undefined ? '' : `\nMetallic ${material.metallicFactor.toFixed(2)}  ·  ${material.alphaMode}`);

    if (material !== undefined) {
      this.roughness.value = material.roughnessFactor;
      this.roughnessValue.text = material.roughnessFactor.toFixed(2);
    }

    this.duplicate.label = exhibit.instances.length > 1 ? 'Remove copy' : 'Duplicate';
    this.residency.label = exhibit.busy ? 'Loading…' : model === undefined ? 'Reload' : 'Unload';

    for (const [index, button] of this.selectionButtons.entries()) {
      button.label = (index === this.selected ? '● ' : '') + this.exhibits[index]!.title.replace(/\.(?:gltf|glb)$/u, '');
    }
  }

  private button(label: string, x: number, y: number, width: number, action: () => void): Button {
    const button = new Button({
      label,
      width,
      height: 32,
      color: new Color(0x2d464b),
      hoverColor: new Color(0x46656b),
      textColor: new Color(0xf5ebd7),
      fontSize: 12,
      cornerRadius: 4,
    }).setPosition(x, y);
    button.onClick.add(action);
    this.ui.addChild(button);

    return button;
  }

  protected override stepWorld(_delta: number): void {
    for (const exhibit of this.exhibits) {
      for (const instance of exhibit.instances) {
        if (instance.animator !== undefined) {
          instance.animator.paused = !this.playing;
        }
      }
    }
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    if (hit === null) {
      return;
    }

    for (const [index, exhibit] of this.exhibits.entries()) {
      if (exhibit.instances.some(instance => instance.meshes.some(mesh => mesh === hit.node))) {
        this.selected = index;
        this.materialIndex = 0;
        this.inspect();

        return;
      }
    }
  }

  protected override beforeSpatial(_context: RenderingContext): void {
    this.camera.sync(this.app.backend.backendType === 'webgpu' ? 'webgpu' : 'webgl2', 960 / 720);

    for (const caption of this.captions) {
      caption.label.visible =
        this.camera.worldToScreen(caption.position, 960, 720, this.projected) && this.projected.y > 170 && this.projected.y < 634;
      caption.label.setPosition(this.projected.x - caption.label.width * 0.5, this.projected.y + 9);
    }
  }

  private release(exhibit: GalleryAsset): void {
    for (const instance of exhibit.instances) {
      instance.destroy();
    }

    exhibit.instances.length = 0;
    exhibit.scope?.destroy();
    exhibit.scope = undefined;
    exhibit.model = undefined;
  }

  public override destroy(): void {
    this.closing = true;

    for (const exhibit of this.exhibits) {
      this.release(exhibit);
    }

    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { AssetGalleryScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
  clearColor: Color.black,
});
await startExample(app, () => app.start(AssetGalleryScene));
