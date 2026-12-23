import { Application, Color, FixedResolutionCanvasSizing, Graphics, type Seconds } from '@codexo/exojs';
import { PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { PhysicsDebug3D } from '@codexo/exojs/physics/3d/debug';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  LitMaterial3D,
  type Material3D,
  Node3D,
  type SpatialPickResult,
  Vector3,
} from '@codexo/exojs/spatial';
import { createRagdoll } from '@examples/ragdoll';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class RagdollScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Ragdoll Lab';
  protected override readonly subtitle =
    'Flex drives the orange elbows and knees. Compare the passive teal mannequin and inspect joint limits.';
  protected override readonly instructions = 'Click to strike  ·  Right-drag orbit  ·  Scroll zoom';
  private readonly physics = new PhysicsWorld3D({ iterations: 24, profile: true });
  private readonly qualities = ['precision', 'balanced', 'performance'] as const;
  private qualityIndex = 0;
  private readonly dolls: Array<ReturnType<typeof createRagdoll>> = [];
  private readonly bindings: PhysicsBinding3D[] = [];
  private readonly lines = new Graphics();
  private readonly block = this.geometry(createBox3D());
  private readonly sphere = this.geometry(createSphere3D(1, 24, 16));
  private readonly barrel = this.geometry(createCylinder3D(1, 1, 1, 32));
  private readonly ink = this.material(new LitMaterial3D({ color: 0x17223b, specular: 0.6 }));
  private readonly shell = this.material(new LitMaterial3D({ color: 0xfff0d7, specular: 0.55 }));
  private readonly teams = [0x17dac4, 0xff7849].map(color => this.material(new LitMaterial3D({ color, specular: 0.7, emissive: 0.16 })));
  private debug!: PhysicsDebug3D;
  private live = false;
  private flex = false;

  protected override buildWorld(): void {
    this.distance = 4.35;
    this.minimumDistance = 2;
    this.maximumDistance = 12;
    this.targetY = 1.02;
    this.pitch = 0.25;
    this.yaw = 0.09;
    this.view.clear = new Color(0x10162b);
    this.atmosphere.sun.direction.set(-0.45, 0.86, 0.48);
    this.atmosphere.shadowExtent = 4;
    this.atmosphere.ambientIntensity = 0.84;
    this.atmosphere.fogStart = 6;
    this.atmosphere.fogEnd = 13;
    this.atmosphere.fogColor = [0.005, 0.009, 0.025];
    this.track(this.physics);
    const banner = new Graphics();
    banner.fillColor = new Color(0x10162b, 0.86);
    banner.drawRectangle(0, 0, 1280, 118);
    this.root.addChild(this.lines, banner);
    this.debug = new PhysicsDebug3D(this.physics, this.view, this.lines);
    this.debug.drawShapes = false;
    this.debug.drawNormals = false;
    this.debug.drawContacts = false;
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: { x: 6, y: 0.15, z: 5 } },
        position: { x: 0, y: -0.15, z: 0 },
      }),
    );
    const slate = this.material(new LitMaterial3D({ color: 0x354464, specular: 0.2 }));
    this.mesh(this.block, slate, 0, -0.15, 0).setScale(12, 0.3, 10);

    for (let i = -9; i <= 9; i++) {
      this.mesh(this.block, this.ink, 0, 0, i * 0.5).setScale(12, 0.001, 0.009);
      this.mesh(this.block, this.ink, i * 0.5, 0, 0).setScale(0.009, 0.001, 10);
    }

    this.teams.forEach((team, i) => {
      const x = i === 0 ? -0.85 : 0.85;
      this.mesh(this.barrel, team, x, 0, 0).setScale(0.65, 0.004, 0.65);
      this.mesh(this.barrel, this.ink, x, 0.002, 0).setScale(0.63, 0.002, 0.63);

      for (let j = 0; j < 24; j++) {
        const t = (j * Math.PI) / 12;
        this.mesh(this.block, team, x + 0.58 * Math.sin(t), 0.004, 0.58 * Math.cos(t))
          .setScale(0.012, 0.002, j % 3 ? 0.035 : 0.09)
          .setRotationEuler(t);
      }
    });
    this.reset();
    const quality = this.command('Quality', 1142, () => {
      this.qualityIndex = (this.qualityIndex + 1) % this.qualities.length;
      this.physics.setQuality(this.qualities[this.qualityIndex]!);
    });
    quality.setPosition(1142, 44);
    this.command('Flex', 414, () => {
      this.live = true;
      this.flex = !this.flex;
      this.dolls[1]!.setFlex(this.flex);
    });
    this.command('Release', 518, () => {
      if (!this.live) {
        this.live = true;

        for (const doll of this.dolls) {
          doll.torso.applyImpulse({ x: 0, y: 0, z: 6 });
        }
      }
    });
    this.command('Impact', 622, () => {
      this.live = true;
      this.dolls.forEach(({ torso, head }, i) => {
        const sign = i === 0 ? 1 : -1;
        torso.applyImpulse({ x: sign * 85, y: 54, z: sign * 9 });
        head.applyAngularImpulse({ x: 0, y: 0.65, z: -sign * 1.6 });
      });
    });
    this.command('Limits', 726, () => {
      this.debug.drawCones = !this.debug.drawCones;
      this.lines.clear();
    });
    this.command('Colliders', 830, () => {
      this.debug.drawShapes = !this.debug.drawShapes;
      this.lines.clear();
    });
    this.command('Reset', 934, () => this.reset());
  }

  private reset(): void {
    this.live = false;
    this.flex = false;

    for (const binding of this.bindings) {
      binding.destroy();
      binding.body.destroy();
      binding.node.destroy();
    }

    this.dolls.length = this.bindings.length = 0;
    this.teams.forEach((team, i) => {
      const doll = createRagdoll(this.physics, i === 0 ? -0.85 : 0.85);
      this.dolls.push(doll);

      for (const body of doll.bodies) {
        this.dress(body, team);
      }
    });
  }

  private dress(body: PhysicsBody3D, team: Material3D): void {
    const node = new Node3D();
    this.spatialRoot.addChild(node);
    const s = body.shape;

    if (s.type === 'box') {
      const { x, y, z } = s.halfExtents;
      this.mesh(this.block, team, 0, 0, 0, node).setScale(2 * x, 2 * y, 2 * z);
      this.mesh(this.block, this.ink, 0, -y * 0.65, 0, node).setScale(2 * x + 0.002, 0.044, 2 * z + 0.002);

      if (y > 0.15) {
        this.mesh(this.block, this.shell, 0, 0.063, z, node).setScale(0.21, 0.034, 0.004);
        this.mesh(this.block, this.shell, 0, 0.012, z, node).setScale(0.1, 0.02, 0.004);
      }
    } else if (s.type === 'sphere') {
      this.mesh(this.sphere, this.shell, 0, 0, 0, node).setScale(s.radius);
      this.mesh(this.sphere, this.ink, 0, 0.005, 0.055, node).setScale(0.119, 0.066, 0.095);
      this.mesh(this.sphere, team, 0, 0.005, 0.143, node).setScale(0.052, 0.01, 0.01);
    } else if (s.type === 'capsule') {
      const { radius: r, halfHeight: h } = s;
      this.mesh(this.barrel, this.shell, 0, 0, 0, node).setScale(r, h * 2, r);

      for (const y of [-h, h]) {
        this.mesh(this.sphere, this.ink, 0, y, 0, node).setScale(r);
      }

      this.mesh(this.barrel, team, 0, h * 0.47, 0, node).setScale(r + 0.001, h * 0.44, r + 0.001);
    }

    this.bindings.push(new PhysicsBinding3D(body, node).sync());
  }

  protected override onPick(pick: SpatialPickResult | null): void {
    const p = new Vector3();

    if (pick && this.playing && this.view.worldToScreen(pick.point, p)) {
      const ray = this.view.screenToRay(p.x, p.y);
      const hit = this.physics.raycast(ray.origin, ray.direction, 30);

      if (hit?.body.type === 'dynamic') {
        this.live = true;
        hit.body.applyImpulse({ x: ray.direction.x * 19, y: 12, z: ray.direction.z * 19 }, hit.point);
      }
    }
  }

  public override fixedUpdate(step: Seconds): void {
    if (this.live && this.playing) {
      this.physics.step(step);

      if (this.dolls.some(d => d.torso.position.y < -3)) {
        this.reset();
      }
    }
  }

  protected override stepWorld(): void {
    for (const binding of this.bindings) {
      binding.sync(!this.playing || this.debug.drawShapes || this.debug.drawCones ? 1 : this.app.frameAlpha);
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);

    if (this.debug.drawShapes || this.debug.drawCones) {
      this.debug.draw();
    }

    this.status.text = this.debug.drawCones
      ? 'Cyan swing    /    Amber twist    /    White axes'
      : `${this.live ? 'Simulating' : 'Standing'}  /  ${this.qualities[this.qualityIndex]}  /  solver ${this.physics.metrics.solver.toFixed(2)} ms  /  ${this.flex ? '4 driven hinges' : 'passive'}`;
  }

  public override destroy(): void {
    for (const binding of this.bindings) {
      binding.destroy();
    }

    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { RagdollScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(RagdollScene));
