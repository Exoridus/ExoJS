import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { createModelAnimationController3D, MultiLimbIk3D, PoseModifierStack3D, type PosePass3D } from '@codexo/exojs/animation';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { Quaternion, Vector3 } from '@codexo/exojs/math';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  createTorus3D,
  LitMaterial3D,
  Node3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { wayfarer } from '@codexo/exojs-assets/models';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const restRotation = (tip: Node3D): Quaternion => {
  const q = new Quaternion();

  for (let node: Node3D | null = tip; node; node = node.parent) {
    q.premultiply(node.rotation);
  }

  return q.normalize();
};

class SignalStep extends SpatialShowcaseScene {
  protected override readonly viewOptions = { clear: new Color(0x263552) };
  private model!: GltfModel;
  private actor!: GltfInstance;
  private stack!: PoseModifierStack3D;
  private solver!: MultiLimbIk3D;
  private pass!: PosePass3D;
  private readonly lift = new Node3D();
  private readonly beacon = new Node3D();
  private readonly light = new PointLight3D({ color: [1, 0.44, 0.09], radius: 1.2, intensity: 2 });
  private readonly ankle = new Vector3();
  private readonly boot = new Vector3(0, 0.12, -0.05);
  private readonly gripOffset = new Vector3(0.19, 0.035, 0.05);
  private readonly hand = new Vector3();
  private readonly markers = new Node3D();
  private readonly updateMarkers: Array<() => void> = [];
  private readonly caption = new Label('', { fontSize: 32, fontWeight: '700', fillColor: new Color(0xffe6b2) });
  private readonly legend = new Label('', { fontSize: 25, fillColor: new Color(0xc8fff5) });
  private inspect = false;
  private far = false;
  private moving = true;
  private influence = 1;
  private sample!: () => void;

  public override async load(): Promise<void> {
    this.model = await this.loader.load({ type: GltfAssetType, source: wayfarer.source });
  }

  protected override buildWorld(): void {
    this.distance = 4.28;
    this.minimumDistance = 2.7;
    this.maximumDistance = 6;
    this.yaw = 0.32;
    this.pitch = 0.21;
    this.targetY = 1.06;
    this.atmosphere.sun.direction.set(0.55, 0.87, 0.7);
    this.atmosphere.sun.intensity = 2.4;
    this.atmosphere.ambientIntensity = 0.68;
    this.atmosphere.shadowExtent = 3;
    this.atmosphere.fogStart = 4;
    this.atmosphere.fogEnd = 13;
    this.atmosphere.fogColor = [0.1, 0.2, 0.34];
    this.atmosphere.pointLights.push(this.light);
    this.spatialRoot.addChild(this.lift, this.beacon, this.markers);
    this.stage();
    this.actor = this.model.instantiate({ loop: true });
    this.spatialRoot.addChild(this.actor);
    this.actor.removeComponent(this.actor.animator!);
    // Idle compresses the chest. Sample the same rigid variant for both FK and IK.
    const chestScale = `nodes/${this.actor.nodes.indexOf(this.actor.getNode('Chest'))}/scale/`;
    const animator = this.track(
      createModelAnimationController3D({
        target: this.actor.animationTarget,
        states: { idle: { clip: this.model.animations[this.model.animationIndex('Idle')]!, loop: true } },
        mask: path => !path.startsWith(chestScale),
      }),
    );
    animator.play('idle');
    this.sample = () => animator.seek(this.elapsed).evaluate();
    this.sample();
    const get = (name: string) => this.actor.getNode(name);
    const foot = (side: string, target: Vector3) => ({
      root: get(`${side}Thigh`),
      middle: get(`${side}Shin`),
      end: get(`${side}Foot`),
      target,
      pole: new Vector3(target.x, 0.45, 1),
      worldRotation: restRotation(get(`${side}Foot`)),
      minBend: 0.14,
      maxBend: 2.35,
    });
    this.ankle.set(-0.255, 0.12, -0.05);
    const right = foot('Right', this.ankle);
    const left = foot('Left', new Vector3(0.245, 0.36, -0.05));
    const arm = {
      root: get('LeftUpperArm'),
      middle: get('LeftForearm'),
      end: get('LeftHand'),
      target: this.hand,
      pole: new Vector3(0.55, 0.4, -0.55),
      minBend: 0.1,
      maxBend: 2.5,
    };
    this.solver = new MultiLimbIk3D(get('Hips'), [left, right, arm], { maxShift: 0.22, iterations: 24 });
    this.pass = { stage: 'pose', modifier: this.solver, weight: 1 };
    this.stack = new PoseModifierStack3D(this.solver.joints, [this.pass]);
    const dot = this.geometry(createSphere3D(0.034, 12, 8));
    const mint = this.material(new UnlitMaterial3D({ color: 0x62ffe0, castShadow: false }));
    const gold = this.material(new UnlitMaterial3D({ color: 0xff9d36, castShadow: false }));

    for (const goal of [left, right, arm]) {
      const target = this.mesh(dot, mint, 0, 0, 0, this.markers);
      const joint = this.mesh(dot, gold, 0, 0, 0, this.markers);
      const origin = new Vector3();
      joint.setScale(1.75);
      this.updateMarkers.push(() => {
        target.position.copy(goal.target);
        goal.middle.transform.toWorld(origin, joint.position);
      });
    }

    this.caption.setPosition(30, 26);
    this.legend.setPosition(30, 72);
    this.root.addChild(this.caption, this.legend);

    const compare = () => {
      this.influence = this.influence === 1 ? 0 : this.influence === 0 ? 0.5 : 1;
    };

    const reach = () => {
      this.far = !this.far;
    };

    const platform = () => {
      this.moving = !this.moving;
    };

    const debug = () => {
      this.inspect = !this.inspect;
    };

    const reset = () => {
      this.elapsed = 0;
      this.stack.reset();
      this.influence = 1;
      this.inspect = this.far = false;
      this.playing = this.moving = true;
      this.yaw = 0.32;
      this.pitch = 0.21;
      this.distance = 4.28;
    };

    this.view.display.onPointerTap.add(event => {
      if (event.button !== 0) {
        return;
      }

      if (event.y < 135) {
        debug();
      } else if (event.y > 580) {
        reset();
      } else if (event.x > 840) {
        reach();
      } else if (event.x < 440) {
        platform();
      } else {
        compare();
      }
    });
    this.inputs.onStart(Keyboard.I, compare);
    this.inputs.onStart(Keyboard.T, debug);
    this.inputs.onStart(Keyboard.P, platform);
    this.inputs.onStart(Keyboard.F, reach);
    this.inputs.onStart(Keyboard.R, reset);
    this.inputs.onStart(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.stepWorld(0);
  }

  private stage(): void {
    const box = this.geometry(createBox3D());
    const stone = this.material(new LitMaterial3D({ color: 0x344961 }));
    const brass = this.material(new LitMaterial3D({ color: 0xb6773b }));
    const slate = this.material(new LitMaterial3D({ color: 0x172b3a }));
    const line = this.material(new UnlitMaterial3D({ color: 0x5fffe3, castShadow: false }));
    const ember = this.material(new UnlitMaterial3D({ color: 0xffae41, castShadow: false }));
    const white = this.material(new UnlitMaterial3D({ color: 0xfff2c5, castShadow: false }));
    const ledge = new Node3D().setPosition(0.245, 0.24, 0);
    this.spatialRoot.addChild(ledge);

    for (const base of [ledge, this.lift]) {
      this.mesh(box, slate, 0, -0.54, 0, base).setScale(0.405, 0.94, 0.67);
      this.mesh(box, brass, 0, -0.114, 0, base).setScale(0.44, 0.036, 0.72);
      this.mesh(box, stone, 0, -0.04, 0, base).setScale(0.47, 0.08, 0.78);
      this.mesh(box, line, 0, -0.087, 0, base).setScale(0.43, 0.011, 0.72);

      for (const x of [-0.185, 0.185]) {
        this.mesh(box, brass, x, 0.002, 0, base).setScale(0.012, 0.005, 0.72);
        this.mesh(box, line, x, 0.003, 0.305, base).setScale(0.036, 0.006, 0.066);
      }
    }

    const column = this.geometry(createCylinder3D(0.42, 0.52, 1, 6));

    for (let i = 0; i < 45; i++) {
      const a = i * 2.4;
      const r = 2.4 + (i % 7);
      const z = Math.cos(a) * r;
      const top = z > 0 ? -0.8 : 0.14 + Math.sin(i * 2.7) * 0.65;
      const x = Math.sin(a) * r;
      this.mesh(column, i % 3 ? slate : stone, x, top - 2.5, z).setScale(1.3, 5, 1.3);

      if (i % 4 === 0) {
        this.mesh(column, brass, x, top - 0.1, z).setScale(1.32, 0.07, 1.32);
      }
    }

    const star = this.geometry(createSphere3D(1, 10, 6));

    for (let i = 0; i < 72; i++) {
      this.mesh(star, i % 3 ? line : ember, Math.sin(i * 71) * 5, ((i * 37) % 71) / 17 - 0.7, -2 - (i % 4)).setScale(
        0.004 + (i % 5) * 0.002,
      );
    }

    const moon = this.geometry(createSphere3D(0.58, 48, 24));
    const orbit = this.geometry(createTorus3D(0.78, 0.007, 80, 6));
    const dusk = this.material(new UnlitMaterial3D({ color: 0xff9563, castShadow: false }));
    this.mesh(moon, dusk, -4.1, 1.12, -3.2);
    this.mesh(orbit, ember, -4.1, 1.12, -3.2).setRotationEuler(0.32, 1.37);
    this.mesh(orbit, dusk, -4.1, 1.12, -3.2).setRotationEuler(0.32, 1.37).setScale(1.09);

    const ring = this.geometry(createTorus3D(0.15, 0.006));
    this.mesh(star, white, 0, 0, 0, this.beacon).setScale(0.078);
    this.mesh(ring, ember, 0, 0, 0, this.beacon).setRotationEuler(0, 1.25, 0.25);
    this.mesh(ring, ember, 0, 0, 0, this.beacon).setScale(0.78).setRotationEuler(0, 0.2, 0.78);
  }

  protected override stepWorld(delta: number): void {
    const t = this.elapsed;
    this.lift.setPosition(-0.255, this.moving ? 0.08 + 0.135 * Math.sin(t * 1.6) : 0, 0);
    this.lift.transform.toWorld(this.boot, this.ankle);
    this.hand.set(this.far ? 1.44 : 0.87, 1.44 + 0.14 * Math.sin(t), 0.34);
    this.beacon.position.copy(this.hand).add(this.gripOffset);
    this.beacon.setRotationEuler(t * 1.4);
    this.light.position.copy(this.beacon.position);
    this.pass.weight = this.influence;
    this.stack.evaluate(t, delta, this.sample);
    this.markers.visible = this.inspect;
    this.caption.visible = this.inspect || this.influence !== 1;
    this.caption.text = this.influence ? `IK  ${this.influence * 100}%` : 'FK / rigid chest';
    this.legend.visible = this.inspect;

    if (this.inspect) {
      for (const update of this.updateMarkers) {
        update();
      }

      this.legend.text = `Mint goals / Amber joints\n${
        this.influence ? `${this.solver.steps} steps / ${(this.solver.residual * 100).toFixed(1)} cm max error` : 'Solver off'
      }`;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { SignalStep },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(SignalStep));
