import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { PhysicsDebug3D } from '@codexo/exojs/debug/physics';
import { Keyboard, type Pointer } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { Vector3 } from '@codexo/exojs/math';
import { PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D, SphericalJoint3D, WeldJoint3D } from '@codexo/exojs/physics/3d';
import { Graphics, Text } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  LitMaterial3D,
  type Material3D,
  Node3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { createRagdoll } from '@examples/ragdoll';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const caption = { fontSize: 32, fontWeight: '700' as const, fillColor: Color.white, outlineColor: new Color(0x171831), outlineWidth: 3 };
type Mannequin = ReturnType<typeof createRagdoll> & { clamp: WeldJoint3D; powered: boolean };

class RagdollScene extends SpatialShowcaseScene {
  private readonly physics = new PhysicsWorld3D({ iterations: 24 });
  private readonly dolls: Mannequin[] = [];
  private readonly bindings: PhysicsBinding3D[] = [];
  private readonly lines = new Graphics();
  private readonly block = this.geometry(createBox3D());
  private readonly sphere = this.geometry(createSphere3D(1, 24, 16));
  private readonly barrel = this.geometry(createCylinder3D(1, 1, 1, 32));
  private readonly ink = this.material(new LitMaterial3D({ color: 0x17223b, specular: 0.6 }));
  private readonly shell = this.material(new LitMaterial3D({ color: 0xfff0d7, specular: 0.55 }));
  private readonly teams = [0x12e9ce, 0xff6435].map(color => this.material(new LitMaterial3D({ color, specular: 0.7, emissive: 0.16 })));
  private debug!: PhysicsDebug3D;
  private readonly aim = Array.from({ length: 16 }, (_, i) => {
    const dot = new Graphics();
    dot.fillColor = Color.white;
    dot.visible = false;

    return dot.drawCircle(0, 0, 6.8 - i * 0.24);
  });
  private readonly hint = new Text('Drag either robot to throw', caption).setAnchor(0.5).setPosition(640, 671);
  private readonly labels = ['PASSIVE', 'POWERED'].map((name, i) =>
    new Text(name, { ...caption, fontSize: 29, fillColor: new Color(i === 0 ? 0x86fff2 : 0xffae88) }).setAnchor(0.5),
  );
  private readonly screen = new Vector3();
  private deck!: PhysicsBody3D;
  private hold: {
    id: number;
    x: number;
    y: number;
    doll: Mannequin;
    body: PhysicsBody3D;
    hand: PhysicsBody3D;
    target: Vector3;
    depth: number;
  } | null = null;
  private readonly launch = new Vector3();
  private pullback = 0;
  private live = false;

  protected override buildWorld(): void {
    this.minimumDistance = 3;
    this.maximumDistance = 12;
    this.view.clear = new Color(0x181935);
    this.atmosphere.sun.direction.set(-0.45, 0.9, 0.38);
    this.atmosphere.shadowExtent = 6;
    this.atmosphere.ambientIntensity = 0.63;
    this.atmosphere.groundAmbient = [0.29, 0.27, 0.49];
    this.atmosphere.fogStart = 6;
    this.atmosphere.fogEnd = 15;
    this.atmosphere.sun.intensity = 1.1;
    this.atmosphere.fogColor = [0.035, 0.05, 0.16];
    this.track(this.physics);
    this.buildBay();
    this.root.addChild(this.lines, ...this.aim, ...this.labels, this.hint);
    this.debug = new PhysicsDebug3D(this.physics, this.view, this.lines);
    this.debug.drawShapes = false;
    this.debug.drawNormals = false;
    this.debug.drawContacts = false;

    const reset = new Text('↺ Reset', caption).setAnchor(1, 0).setPosition(1246, 24);
    this.root.addChild(reset);
    this.app.input.onPointerDown.add(this.grab);
    this.app.input.onPointerMove.add(this.drag);
    this.app.input.onPointerUp.add(this.release);
    this.app.input.onPointerCancel.add(this.cancel);
    window.addEventListener('blur', this.cancel);
    this.onSuspend.add(this.cancel);
    this.inputs.onTrigger(Keyboard.L, () => {
      this.debug.drawCones = !this.debug.drawCones;
      this.lines.clear();
    });
    this.inputs.onTrigger(Keyboard.I, () => {
      this.cancel();

      for (const doll of this.dolls) {
        this.unclamp(doll);
        this.throwDoll(doll, this.launch.set(-doll.torso.position.x * 0.68, 3.2, -6.8));
      }
    });
    this.inputs.onTrigger(Keyboard.R, () => this.reset());
    this.reset();
  }

  private buildBay(): void {
    const steel = this.material(new LitMaterial3D({ color: 0x454576 }));
    const trim = this.material(new LitMaterial3D({ color: 0x7d87b9 }));
    const gold = this.material(new LitMaterial3D({ color: 0xffaa26 }));
    const lamp = this.material(new UnlitMaterial3D({ color: 0xffedb5 }));
    const box = (material: Material3D, x: number, y: number, z: number, w: number, h: number, d: number) =>
      this.mesh(this.block, material, x, y, z).setScale(w, h, d);

    const solid = (material: Material3D, x: number, y: number, z: number, w: number, h: number, d: number) => {
      box(material, x, y, z, w, h, d);

      return this.physics.add(
        new PhysicsBody3D({ type: 'static', position: { x, y, z }, shape: { type: 'box', halfExtents: { x: w / 2, y: h / 2, z: d / 2 } } }),
      );
    };

    solid(steel, 0, -1.15, -3, 11, 0.4, 10);
    this.deck = solid(steel, 0, -0.48, 0.45, 5.2, 0.96, 2.65);
    solid(this.ink, 0, 1.1, -7.3, 12, 4.2, 0.6);

    for (let i = -3; i <= 3; i++) {
      const x = i * 1.65;
      box(steel, x, 1.1, -6.98, 1.54, 4, 0.13);
      box(this.ink, x, 1, -6.87, 1.28, 1.6, 0.16);

      for (let j = 0; j < 5; j++) {
        box(steel, x, 0.44 + j * 0.27, -6.74, 1.08, 0.12, 0.16);
      }

      box(lamp, x, 2.3, -6.88, 1.26, 0.1, 0.14);
    }

    for (const side of [-1, 1]) {
      solid(steel, side * 5.2, 0.4, -3.6, 0.4, 2.7, 7.2);

      for (const z of [-5.7, -2.8, -0.6]) {
        const x = side * 4.48;
        solid(this.ink, x, 0.36, z, 1.02, 2.6, 1.02);
        this.mesh(this.barrel, trim, x, 1.72, z).setScale(0.59, 0.2, 0.59);
        this.mesh(this.barrel, steel, x, 2.55, z).setScale(0.46, 1.55, 0.46);
        this.mesh(this.barrel, this.ink, x, 3.3, z).setScale(0.49, 0.15, 0.49);
        this.mesh(this.barrel, lamp, x, 3.38, z).setScale(0.35, 0.02, 0.35);
        this.mesh(this.barrel, gold, x, 2.04, z).setScale(0.47, 0.21, 0.47);
        box(gold, x, 0.54, z + 0.52, 0.93, 0.26, 0.04);
        box(lamp, x, 1.22, z + 0.52, 0.58, 0.18, 0.04);
      }

      this.atmosphere.pointLights.push(
        new PointLight3D({ position: { x: side * 2.2, y: 2.3, z: -6.38 }, color: [1, 0.52, 0.18], intensity: 5, radius: 3.2 }),
      );
      this.atmosphere.pointLights.push(
        new PointLight3D({ position: { x: side * 2.7, y: 1, z: -2.2 }, color: [0.42, 0.58, 1], intensity: 2.4, radius: 5 }),
      );

      solid(steel, side * 4.34, 0.12, -4.7, 1.3, 2.14, 4.6);

      for (let i = 0; i < 3; i++) {
        const x = side * (3.25 - i * 0.87);
        const h = 2.1 - i * 0.52;
        // Continue each landing to the rear wall so a high throw cannot disappear behind the steps.
        solid(steel, x, h / 2 - 0.92, -4.7, 0.86, h + 0.06, 4.6);
        box(trim, x, h - 0.92, -4.7, 0.868, 0.064, 4.604);
        box(gold, x, h - 1.09, -2.39, 0.85, 0.16, 0.04);
        box(this.ink, x, h - 1.45, -2.39, 0.58, 0.27, 0.04);
      }

      for (const x of [side * 3.1, side * 0.54]) {
        const z = Math.abs(x) > 2 ? -1.35 : -5.47;
        solid(gold, x, -0.34, z, 1.02, 1.22, 1.02);

        for (const y of [-0.76, 0.09]) {
          box(this.ink, x, y, z, 1.06, 0.12, 1.06);
        }

        box(this.ink, x, -0.35, z + 0.52, 0.45, 0.45, 0.02).setRotationEuler(0, 0, Math.PI / 4);
        box(lamp, x, -0.35, z + 0.54, 0.28, 0.28, 0.02).setRotationEuler(0, 0, Math.PI / 4);
      }

      const x = side * 2.45;
      box(this.ink, x, 0, 0.45, 0.24, 0.018, 2.65);

      for (let j = 0; j < 10; j++) {
        box(gold, x, 0.012, -0.72 + j * 0.26, 0.25, 0.01, 0.12).setRotationEuler(side * 0.45);
      }
    }

    for (let i = 0; i < 10; i++) {
      const z = -2 - i * 0.249;
      this.mesh(this.barrel, i % 3 === 0 ? gold : trim, 0, -0.55, z)
        .setScale(0.118, 1.94, 0.118)
        .setRotationEuler(0, 0, Math.PI / 2);
    }

    // Use one continuous contact surface at the roller crowns.
    box(this.ink, 0, -0.8, -3.14, 2, 0.44, 2.6);
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        position: { x: 0, y: -0.69, z: -3.14 },
        shape: { type: 'box', halfExtents: { x: 1.09, y: 0.26, z: 1.3 } },
      }),
    );

    for (const x of [-1.04, 1.04]) {
      box(gold, x, -0.55, -3.14, 0.1, 0.23, 2.6);
    }

    this.teams.forEach((team, i) => {
      const x = i === 0 ? -0.95 : 0.95;
      this.mesh(this.barrel, this.ink, x, 0, 0).setScale(0.72, 0.012, 0.72);
      this.mesh(this.barrel, team, x, 0.008, 0).setScale(0.65, 0.008, 0.65);
      this.mesh(this.barrel, this.ink, x, 0.014, 0).setScale(0.59, 0.008, 0.59);
      this.atmosphere.pointLights.push(
        new PointLight3D({
          position: { x, y: 0.36, z: 0.25 },
          color: i === 0 ? [0.1, 1, 0.8] : [1, 0.22, 0.1],
          intensity: 2,
          radius: 1.55,
        }),
      );
    });
  }

  private reset(): void {
    this.cancel();
    this.debug.drawCones = false;
    this.pullback = 0;
    this.live = false;
    this.lines.clear();
    this.distance = 5;
    this.pitch = 0.4;
    this.yaw = 0.15;
    this.targetY = 0.8;

    for (const binding of this.bindings) {
      binding.destroy();
      binding.body.destroy();
      binding.node.destroy();
    }

    this.dolls.length = this.bindings.length = 0;
    this.teams.forEach((team, i) => {
      const doll = createRagdoll(this.physics, i === 0 ? -0.95 : 0.95);
      const anchorA = new Vector3().copy(doll.torso.position).subtract(this.deck.position);
      const clamp = this.physics.addJoint(new WeldJoint3D({ a: this.deck, b: doll.torso, anchorA }));
      this.dolls.push({ ...doll, clamp, powered: i === 1 });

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

  protected override onPick(): void {
    // The grab uses the rigid colliders, including the spaces between limbs.
  }

  private unclamp(doll: Mannequin): void {
    this.live = true;

    if (doll.clamp.attached) {
      doll.clamp.destroy();
      doll.setFlex(doll.powered);
    }
  }

  private readonly grab = (pointer: Pointer, x: number, y: number, button = 0): void => {
    if (button !== 0 || this.hold) {
      return;
    }

    if (x > 1080 && y < 106) {
      this.reset();

      return;
    }

    const ray = this.view.screenToRay(x, y);
    const hit = this.physics.raycast(ray.origin, ray.direction, 30);
    let body = hit?.body;

    if (body?.type !== 'dynamic') {
      let nearest = 46;

      for (const binding of this.bindings) {
        if (this.view.worldToScreen(binding.body.position, this.screen)) {
          const d = Math.hypot(this.screen.x - x, this.screen.y - y);

          if (d < nearest) {
            nearest = d;
            body = binding.body;
          }
        }
      }
    }

    if (!body || body.type !== 'dynamic') {
      return;
    }

    const doll = this.dolls.find(d => d.bodies.includes(body));

    if (!doll) {
      return;
    }

    this.unclamp(doll);
    // The hand is a collision-free kinematic anchor. The ragdoll stays fully simulated.
    const hand = this.physics.add(
      new PhysicsBody3D({ type: 'kinematic', shape: { type: 'sphere', radius: 0.01 }, position: body.position, mask: 0 }),
    );
    this.physics.addJoint(new SphericalJoint3D({ a: hand, b: body }));
    this.hold = {
      id: pointer.id,
      x,
      y,
      doll,
      body,
      hand,
      target: new Vector3().copy(body.position),
      depth: ray.origin.distanceTo(body.position),
    };
    this.drag(pointer, x, y);
  };

  private readonly drag = (pointer: Pointer, x: number, y: number): void => {
    const hold = this.hold;

    if (!hold || hold.id !== pointer.id) {
      return;
    }

    const dx = Math.max(-1, Math.min(1, (x - hold.x) / 350));
    const dy = Math.max(-1, Math.min(1, (hold.y - y) / 220));
    const ray = this.view.screenToRay(x, y);
    hold.target.copy(ray.origin).addScaledVector(ray.direction, hold.depth);
    hold.target.y = Math.min(3, Math.max(0.22, hold.target.y));
    // Leave room to tumble in front of the rear machinery even on a long diagonal drag.
    const forward = 4.7 + dy * 1.6;
    const c = Math.cos(this.yaw),
      s = Math.sin(this.yaw);
    this.launch.set(3.5 * dx * c - forward * s, 2.2 + dy * 1.9, -forward * c - 3.5 * dx * s);
  };

  private readonly release = (pointer: Pointer, x: number, y: number): void => {
    if (this.hold?.id === pointer.id) {
      this.drag(pointer, x, y);
      const { doll, body } = this.hold;
      this.cancel();
      this.throwDoll(doll, this.launch, body);
    }
  };

  private readonly cancel = (): void => {
    this.hold?.hand.destroy();
    this.hold = null;

    for (const dot of this.aim) {
      dot.visible = false;
    }
  };

  private throwDoll(doll: Mannequin, velocity: Vector3, pivot = doll.torso): void {
    // Start the whole skeleton with one tumble around the grip point. The two sides of each joint then agree on its initial velocity.
    const spin = new Vector3(-2.5 * Math.cos(this.yaw), 0, 2.5 * Math.sin(this.yaw));
    const offset = new Vector3();
    const speed = new Vector3();

    for (const body of doll.bodies) {
      offset.copy(body.position).subtract(pivot.position);
      body.setVelocity(speed.crossVectors(spin, offset).add(velocity), spin);
    }
  }

  public override fixedUpdate(step: Seconds): void {
    if (this.hold) {
      const { target, hand } = this.hold;
      const delta = this.screen.copy(target).subtract(hand.position);

      if (delta.length > 9 * step) {
        delta.normalize().multiplyScalar(9 * step);
      }

      hand.setTarget(delta.add(hand.position));
    }

    if (this.live) {
      this.physics.step(step);

      if (this.dolls.some(d => d.torso.position.y < -3)) {
        this.reset();
      }
    }
  }

  protected override stepWorld(delta: number): void {
    for (const binding of this.bindings) {
      binding.sync(this.debug.drawCones ? 1 : this.app.frameAlpha);
    }

    if (this.live && !this.hold) {
      const next = Math.min(1, this.pullback + delta * 1.55);
      const change = next - this.pullback;
      this.distance = Math.min(this.maximumDistance, this.distance + change * 3.85);
      this.pitch = Math.min(1.25, this.pitch + change * 0.32);
      this.pullback = next;
    }
  }

  public override update(delta: Seconds): void {
    super.update(delta);
    this.camera.setOrbit(this.yaw, this.pitch, this.distance, 0, this.targetY, -2.1 * this.pullback);
    this.labels.forEach((label, i) => {
      const doll = this.dolls[i]!;
      label.visible = doll.clamp.attached && this.view.worldToScreen(doll.head.position, this.screen);
      label.setPosition(this.screen.x, this.screen.y - 64);
    });
    this.hint.visible = !this.live || !!this.hold;
    this.hint.text = this.hold
      ? `${this.hold.doll.powered ? 'Powered elbows & knees' : 'Passive joints'}   ·   Release to throw`
      : 'Drag either robot to throw';

    if (this.hold) {
      const { position } = this.hold.body;

      for (let i = 0; i < this.aim.length; i++) {
        const dot = this.aim[i]!;
        const t = (i + 1) * 0.056;
        this.screen.copy(position).addScaledVector(this.launch, t);
        this.screen.y -= 4.905 * t * t;

        dot.visible = this.screen.y >= -0.9 && this.view.worldToScreen(this.screen, this.screen);
        dot.setPosition(this.screen.x, this.screen.y);
      }
    }

    if (this.debug.drawCones) {
      this.debug.draw();
    }
  }

  public override destroy(): void {
    this.app.input.onPointerDown.remove(this.grab);
    this.app.input.onPointerMove.remove(this.drag);
    this.app.input.onPointerUp.remove(this.release);
    this.app.input.onPointerCancel.remove(this.cancel);
    window.removeEventListener('blur', this.cancel);
    this.cancel();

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
