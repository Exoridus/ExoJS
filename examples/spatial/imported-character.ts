import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { type AnimationController } from '@codexo/exojs/animation';
import { createSpatialAnimationController, SpatialAnimationClip } from '@codexo/exojs/animation/3d';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { Graphics } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  Mesh3D,
  Node3D,
  type SpatialPickOptions,
  type SpatialPickResult,
} from '@codexo/exojs/spatial';
import { PbrEnvironment, PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { type Button, Label } from '@codexo/exojs/ui';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';
import { wayfarerUpperBody } from '@examples/wayfarer-animation';

/** An authored studio sky, convolved once and shared by every imported material. */
const courierEnvironment = (): PbrEnvironment => {
  const width = 64;
  const height = 32;
  const data = new Float32Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    const latitude = ((y + 0.5) / height) * Math.PI;
    const sky = Math.max(0, Math.cos(latitude));

    for (let x = 0; x < width; x++) {
      const longitude = ((x + 0.5) / width) * Math.PI * 2;
      const window = Math.max(0, Math.sin(latitude) * Math.cos(longitude - 1.2)) ** 24;
      const offset = (y * width + x) * 3;
      data[offset] = 0.13 + sky * 0.21 + window * 1.6;
      data[offset + 1] = 0.18 + sky * 0.3 + window * 1.25;
      data[offset + 2] = 0.2 + sky * 0.4 + window * 0.8;
    }
  }

  return new PbrEnvironment({ width, height, data }, { irradianceSize: 8, specularSize: 32, sampleCount: 64, brdfSize: 32 });
};

const faceClip = (nodeIndex: number, smile: number, blink: number): SpatialAnimationClip =>
  new SpatialAnimationClip({
    duration: 3.8,
    loop: true,
    channels: [
      {
        nodeIndex,
        path: 'weights',
        itemSize: 2,
        times: [0, 2.4, 2.5, 2.62, 3.8],
        values: [smile, blink, smile, blink, smile, 1, smile, blink, smile, blink],
      },
    ],
  });

class WayfarerWorkshopScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Wayfarer workshop';
  protected override readonly subtitle = 'A courier, a small company, and a shared set of performances.';
  protected override readonly instructions =
    '1-4 motion  ·  U upper body  ·  S smile  ·  B blink  ·  C crowd  ·  Right-drag orbit  ·  Scroll zoom';
  protected override readonly pickOptions: SpatialPickOptions = { mode: 'bounds' };
  private model!: GltfModel;
  private hero!: GltfInstance;
  private parcel!: Mesh3D;
  private heroAnimation!: AnimationController;
  private readonly crowdRoot = new Node3D('Independent crowd');
  private readonly crowd: GltfInstance[] = [];
  private crowdMode = 0;
  private smile = false;
  private blink = false;
  private upperBody = false;
  private motion = 'Idle';
  private crowdButton!: Button;
  private smileButton!: Button;
  private blinkButton!: Button;
  private upperBodyButton!: Button;
  private readonly selected = new Label('Idle', { fontFamily: 'Georgia', fontSize: 24, fillColor: new Color(0xffefd0) });
  private readonly company = new Label('', { fontSize: 12, fillColor: new Color(0xc8d7cb) });

  public override async load(): Promise<void> {
    this.model = await this.loader.load({ type: GltfAssetType, source: assets.models.wayfarer.source });
  }

  protected override buildWorld(): void {
    this.distance = 20;
    this.yaw = 0.3;
    this.pitch = 0.4;
    this.targetY = 1.6;
    this.atmosphere.sun.direction.set(-0.4, 0.8, 0.55);
    this.atmosphere.sun.intensity = 2.5;
    this.atmosphere.ambientIntensity = 0.12;
    this.atmosphere.shadowExtent = 15;
    this.atmosphere.fogStart = 32;
    this.atmosphere.fogEnd = 90;
    const environment = this.track(courierEnvironment());

    for (const material of this.model.materials) {
      material.environment = environment;
    }

    this.createStage(environment);
    this.createHero();
    this.spatialRoot.addChild(this.crowdRoot);
    this.createCrowd();
    this.createControls();
    this.inputs.onTrigger(Keyboard.One, () => this.playMotion('Idle'));
    this.inputs.onTrigger(Keyboard.Two, () => this.playMotion('Walk'));
    this.inputs.onTrigger(Keyboard.Three, () => this.playMotion('Run'));
    this.inputs.onTrigger(Keyboard.Four, () => this.playMotion('Action'));
    this.inputs.onTrigger(Keyboard.U, () => this.toggleUpperBody());
    this.inputs.onTrigger(Keyboard.S, () => this.toggleFace('smile'));
    this.inputs.onTrigger(Keyboard.B, () => this.toggleFace('blink'));
    this.inputs.onTrigger(Keyboard.C, () => this.changeCrowd());
  }

  private createStage(environment: PbrEnvironment): void {
    const floor = this.material(new PbrMaterial3D({ baseColorFactor: [0.12, 0.19, 0.19, 1], roughnessFactor: 0.88, environment }));
    const stone = this.material(new PbrMaterial3D({ baseColorFactor: [0.46, 0.48, 0.37, 1], roughnessFactor: 0.72, environment }));
    const brass = this.material(
      new PbrMaterial3D({ baseColorFactor: [0.62, 0.35, 0.1, 1], metallicFactor: 0.78, roughnessFactor: 0.3, environment }),
    );
    const dark = this.material(
      new PbrMaterial3D({ baseColorFactor: [0.026, 0.049, 0.048, 1], metallicFactor: 0.2, roughnessFactor: 0.65, environment }),
    );
    const glow = this.material(
      new PbrMaterial3D({ baseColorFactor: [1, 0.61, 0.18, 1], emissiveFactor: [1.5, 0.7, 0.13], roughnessFactor: 0.5 }),
    );
    this.mesh(this.geometry(createBox3D(24, 0.6, 19)), dark, 0, -0.5, 0).name = 'Workshop foundation';
    this.mesh(this.geometry(createBox3D(23.8, 0.12, 18.8)), floor, 0, -0.13, 0).name = 'Workshop floor';
    this.mesh(this.geometry(createCylinder3D(2.18, 2.2, 0.22, 64)), brass, -3.8, 0.02, 1.3).name = 'Brass turntable rim';
    this.mesh(this.geometry(createCylinder3D(2.1, 2.1, 0.12, 64)), stone, -3.8, 0.17, 1.3).name = 'Character turntable';
    const tile = this.geometry(createBox3D(1.75, 0.035, 1.75));

    for (let row = 0; row < 5; row++) {
      for (let column = 0; column < 4; column++) {
        this.mesh(tile, stone, 0.1 + column * 1.86, -0.048, -4.6 + row * 1.86).name = 'Company courtyard';
      }
    }

    const post = this.geometry(createCylinder3D(0.055, 0.075, 2.4, 10));
    const lantern = this.geometry(createSphere3D(0.16, 12, 8));
    const cap = this.geometry(createCylinder3D(0.22, 0.16, 0.12, 12));

    for (const x of [-7.2, 7.4]) {
      const stand = this.mesh(post, dark, x, 1.17, -5.7);
      this.mesh(lantern, glow, 0, 1.28, 0, stand);
      this.mesh(cap, brass, 0, 1.47, 0, stand);
      this.atmosphere.pointLights.push(
        new PointLight3D({ position: { x, y: 2.42, z: -5.7 }, color: [1, 0.66, 0.26], intensity: 1.7, radius: 7 }),
      );
    }

    this.parcel = new Mesh3D(this.geometry(createBox3D(0.13, 0.2, 0.11)), brass);
    this.parcel.name = 'Hand socket parcel';
    this.parcel.setPosition(0, 0.07, 0);
  }

  private createHero(): void {
    this.hero = this.model.instantiate({ name: 'Wayfarer / lead performer' });
    this.hero.setPosition(-3.8, 0.23, 1.3).setScale(2).setRotationEuler(0.15);
    this.spatialRoot.addChild(this.hero);
    const states = Object.fromEntries(this.model.animations.map(clip => [clip.name, { clip, loop: true }]));
    const upperBody = wayfarerUpperBody(this.model);
    const meshNode = this.model.nodes.findIndex(node => node.mesh !== undefined);

    if (this.hero.animator !== undefined) {
      this.hero.removeComponent(this.hero.animator);
    }

    this.heroAnimation = this.hero.addComponent(
      createSpatialAnimationController({
        target: this.hero.animationTarget,
        states,
        initial: 'Idle',
        fade: 0.25,
        mask: path => (path.includes('/weights/') ? 0 : 1),
        layers: {
          upper: {
            states: { upperAction: { clip: upperBody.clip, loop: true } },
            mask: upperBody.mask,
          },
          face: {
            states: {
              faceNeutral: faceClip(meshNode, 0, 0),
              faceSmile: faceClip(meshNode, 0.9, 0),
              faceBlink: faceClip(meshNode, 0, 1),
              faceSmileBlink: faceClip(meshNode, 0.9, 1),
            },
            initial: 'faceNeutral',
            mask: [`nodes/${meshNode}/weights`],
          },
        },
      }),
    );
    this.heroAnimation.evaluate();
    this.hero.attach('RightHandSocket', this.parcel);
  }

  private createCrowd(): void {
    for (const actor of this.crowd) {
      actor.destroy();
    }

    this.crowd.length = 0;
    const count = [12, 48, 96][this.crowdMode] ?? 12;
    const columns = this.crowdMode === 0 ? 4 : this.crowdMode === 1 ? 8 : 12;
    const rows = count / columns;
    const scale = this.crowdMode === 0 ? 0.92 : this.crowdMode === 1 ? 0.58 : 0.42;
    const clips = ['Idle', 'Walk', 'Run', 'Action'];

    for (let index = 0; index < count; index++) {
      const actor = this.model.instantiate({ name: `Courier ${index + 1}`, loop: true });
      actor.setPosition(
        -0.65 + (((index % columns) + 0.5) * 7.3) / columns,
        -0.02,
        -5.35 + ((Math.floor(index / columns) + 0.5) * 9.2) / rows,
      );
      actor.setScale(scale).setRotationEuler(-0.08 + (index % 3) * 0.12);
      this.crowdRoot.addChild(actor);
      actor.playAnimation(clips[index % clips.length] ?? 'Idle');

      if (actor.animator !== undefined) {
        actor.animator.speed = 0.85 + (index % 7) * 0.06;
        actor.animator.seek(index * 0.173).evaluate();
      }

      this.crowd.push(actor);
    }

    this.company.text = `${count + 1} independent poses\nOne shared model and clip set\n24 joints per character`;
  }

  private createControls(): void {
    const panel = new Graphics();
    panel.fillColor = new Color(0x10292c, 0.94);
    panel.drawRoundedRectangle(1022, 149, 234, 460, 10);
    this.ui.addChild(panel);
    const title = new Label('LEAD PERFORMER', { fontSize: 11, fontWeight: '700', fillColor: new Color(0xe4c891) });
    title.setPosition(1040, 168);
    this.selected.setPosition(1040, 190);
    this.company.setPosition(1040, 502);
    const face = new Label('Facial layer', { fontSize: 12, fillColor: new Color(0xc8d7cb) });
    face.setPosition(1040, 371);
    const shared = new Label('THE COMPANY', { fontSize: 11, fontWeight: '700', fillColor: new Color(0xe4c891) });
    shared.setPosition(1040, 446);
    const provenance = new Label('Blender 4.3  /  MIT artwork', { fontSize: 11, fillColor: new Color(0x94b0ab) });
    provenance.setPosition(1040, 580);
    this.ui.addChild(title, this.selected, face, shared, this.company, provenance);
    this.command('1  Idle', 1040, () => this.playMotion('Idle')).setPosition(1040, 237);
    this.command('2  Walk', 1144, () => this.playMotion('Walk')).setPosition(1144, 237);
    this.command('3  Run', 1040, () => this.playMotion('Run')).setPosition(1040, 278);
    this.command('4  Wave', 1144, () => this.playMotion('Action')).setPosition(1144, 278);
    this.upperBodyButton = this.command('Upper body: off', 1040, () => this.toggleUpperBody()).setPosition(1040, 323);
    this.upperBodyButton.setSize(198, 32);
    this.smileButton = this.command('Smile: off', 1040, () => this.toggleFace('smile')).setPosition(1040, 395);
    this.blinkButton = this.command('Blink: off', 1144, () => this.toggleFace('blink')).setPosition(1144, 395);
    this.crowdButton = this.command('Crowd: 13', 1040, () => this.changeCrowd()).setPosition(1040, 467);
    this.command('Turntable', 1144, () => {
      this.hero.setRotationEuler(this.hero.rotation.y > 0.5 ? 0.15 : Math.PI + 0.15);
    }).setPosition(1144, 467);
  }

  private playMotion(name: string): void {
    this.motion = name;
    this.heroAnimation.play(name, { fade: 0.25 });
    this.selected.text = name === 'Action' ? 'A friendly wave' : name;
  }

  private toggleFace(property: 'smile' | 'blink'): void {
    this[property] = !this[property];
    const state = this.smile ? (this.blink ? 'faceSmileBlink' : 'faceSmile') : this.blink ? 'faceBlink' : 'faceNeutral';
    this.heroAnimation.play(state, { fade: 0.12 });
    this.smileButton.label = this.smile ? 'Smile: on' : 'Smile: off';
    this.blinkButton.label = this.blink ? 'Blink: on' : 'Blink: off';
  }

  private toggleUpperBody(): void {
    this.upperBody = !this.upperBody;

    if (this.upperBody) {
      this.heroAnimation.play('upperAction', { fade: 0.25, restart: true });
    } else {
      this.heroAnimation.stop('upper', 0.25);
    }

    this.upperBodyButton.label = this.upperBody ? 'Upper body: on' : 'Upper body: off';
  }

  private changeCrowd(): void {
    this.crowdMode = (this.crowdMode + 1) % 3;
    this.createCrowd();
    this.crowdButton.label = `Crowd: ${this.crowd.length + 1}`;
  }

  public override update(delta: Seconds): void {
    // The existing AnimationSystem evaluates every attached controller. Scene update only changes pause policy and presentation.
    this.heroAnimation.paused = !this.playing;

    for (const actor of this.crowd) {
      if (actor.animator !== undefined) {
        actor.animator.paused = !this.playing;
      }
    }

    super.update(delta);
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    if (hit !== null) {
      this.selected.text = `${this.motion} / bounds`;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { WayfarerWorkshopScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(WayfarerWorkshopScene));
