import {
  AnimationClip,
  type AnimationKey,
  Application,
  BlendModes,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Rectangle,
  ScaleModes,
  Scene,
  type Seconds,
  Text,
  Texture,
} from '@codexo/exojs';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting';
import { AlphaFadeOverLifetime, Curve, particlesExtension, ParticleSystem, ScaleOverLifetime } from '@codexo/exojs/particles';
import {
  type BoneSocket,
  type ChainConstraint,
  type RegionAttachmentDefinition,
  Skeleton,
  SkeletonData,
  type SkeletonDefinition,
  type SkeletonRegion,
} from '@codexo/exojs/skeleton';
import { startExample } from '@examples/runtime';

// A 28-segment mechanical serpent. One FABRIK chain with a free root makes the
// body trail behind its head, which steers toward the cursor; authored clips -
// generated in code, not loaded - flap the fins and snap the jaw on top of
// that. Two whiskers are short fixed-root chains reaching for their own
// targets. Click a segment to blow it off: its plates and fins go, the bones
// stay, and the rest of the body keeps swimming.

const SEGMENTS = 28;
const LINK = 26;

interface PaintedPart {
  readonly w: number;
  readonly h: number;
  paint(c: CanvasRenderingContext2D, w: number, h: number): void;
}

const plate = (c: CanvasRenderingContext2D, w: number, h: number, light: string, dark: string): void => {
  const gradient = c.createLinearGradient(0, 0, 0, h);

  gradient.addColorStop(0, light);
  gradient.addColorStop(1, dark);
  c.beginPath();
  c.moveTo(w * 0.15, 2);
  c.lineTo(w * 0.85, 2);
  c.lineTo(w - 2, h / 2);
  c.lineTo(w * 0.85, h - 2);
  c.lineTo(w * 0.15, h - 2);
  c.lineTo(2, h / 2);
  c.closePath();
  c.fillStyle = gradient;
  c.fill();
  c.lineWidth = 2.5;
  c.strokeStyle = '#151a20';
  c.stroke();
};

const orb = (c: CanvasRenderingContext2D, x: number, y: number, r: number, inner: string, outer: string): void => {
  const gradient = c.createRadialGradient(x, y, 0, x, y, r);

  gradient.addColorStop(0, inner);
  gradient.addColorStop(1, outer);
  c.fillStyle = gradient;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
};

const parts: Record<string, PaintedPart> = {
  segment: {
    w: 40,
    h: 46,
    paint: (c, w, h) => {
      plate(c, w, h, '#a4b0be', '#3a4550');
      c.fillStyle = '#1b2228';
      c.fillRect(w / 2 - 3, 6, 6, h - 12);
      orb(c, w / 2, h / 2, 6, 'rgba(190,255,250,1)', 'rgba(40,200,210,0)');
    },
  },
  tail: {
    w: 46,
    h: 30,
    paint: (c, w, h) => {
      c.beginPath();
      c.moveTo(2, h / 2);
      c.lineTo(w - 4, 2);
      c.lineTo(w - 4, h - 2);
      c.closePath();
      c.fillStyle = '#5d6b78';
      c.fill();
      c.strokeStyle = '#151a20';
      c.lineWidth = 2.5;
      c.stroke();
    },
  },
  head: {
    w: 70,
    h: 60,
    paint: (c, w, h) => {
      plate(c, w, h, '#c3ccd6', '#4a5662');
      c.fillStyle = '#e8862a';
      c.fillRect(8, h / 2 - 4, 22, 8);
      orb(c, w * 0.62, h * 0.3, 7, 'rgba(255,230,210,1)', 'rgba(255,50,40,0)');
      orb(c, w * 0.62, h * 0.7, 7, 'rgba(255,230,210,1)', 'rgba(255,50,40,0)');
    },
  },
  jaw: {
    w: 40,
    h: 16,
    paint: (c, w, h) => {
      c.beginPath();
      c.moveTo(2, 2);
      c.lineTo(w - 2, h / 2);
      c.lineTo(2, h - 2);
      c.closePath();
      c.fillStyle = '#d7dee6';
      c.fill();
      c.strokeStyle = '#151a20';
      c.lineWidth = 2;
      c.stroke();
    },
  },
  fin: {
    w: 34,
    h: 14,
    paint: (c, w, h) => {
      c.beginPath();
      c.moveTo(2, h / 2);
      c.quadraticCurveTo(w * 0.5, 0, w - 2, 2);
      c.lineTo(w - 6, h - 2);
      c.closePath();
      c.fillStyle = '#e8862a';
      c.fill();
      c.strokeStyle = '#2a1a0c';
      c.lineWidth = 1.5;
      c.stroke();
    },
  },
  whisker: {
    w: 30,
    h: 8,
    paint: (c, w, h) => {
      c.fillStyle = '#9aa7b6';
      c.fillRect(0, 1, w, h - 2);
      c.fillStyle = '#5ff2ff';
      c.fillRect(w - 6, 0, 6, h);
    },
  },
  dot: { w: 32, h: 32, paint: (c, w, h) => orb(c, w / 2, h / 2, w / 2, 'rgba(255,255,255,1)', 'rgba(255,255,255,0)') },
};

const buildAtlas = (): Record<string, SkeletonRegion> => {
  const canvas = document.createElement('canvas');
  const regions: Record<string, SkeletonRegion> = {};
  let x = 2;

  canvas.width = 512;
  canvas.height = 72;

  const context = canvas.getContext('2d')!;
  const texture = new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });

  for (const [name, part] of Object.entries(parts)) {
    context.save();
    context.translate(x, 2);
    part.paint(context, part.w, part.h);
    context.restore();
    regions[name] = { texture, frame: new Rectangle(x, 2, part.w, part.h) };
    x += part.w + 4;
  }

  return regions;
};

// The rig is generated: a chain of segments, a fin pair per segment, a head
// with a jaw and two whiskers, and the targets the procedural code moves.
const buildRig = (): SkeletonDefinition => {
  const bones: Array<SkeletonDefinition['bones'][number]> = [{ name: 'base' }, { name: 'goal', parent: 'base', x: SEGMENTS * LINK }];
  const slots: Array<NonNullable<SkeletonDefinition['slots']>[number]> = [];
  const skin: Record<string, Record<string, RegionAttachmentDefinition>> = {};

  for (let i = 0; i < SEGMENTS; i++) {
    const name = `s${i}`;

    bones.push({ name, parent: i === 0 ? 'base' : `s${i - 1}`, x: i === 0 ? 0 : LINK, length: LINK });
    bones.push({ name: `finA${i}`, parent: name, x: 10, y: -18, rotation: 120 });
    bones.push({ name: `finB${i}`, parent: name, x: 10, y: 18, rotation: -120 });
    slots.push({ name: `finA${i}`, bone: `finA${i}`, attachment: 'fin' }, { name: `finB${i}`, bone: `finB${i}`, attachment: 'fin' });
    skin[`finA${i}`] = { fin: { x: 15 } };
    skin[`finB${i}`] = { fin: { x: 15, scaleY: -1 } };
  }

  for (let i = 0; i < SEGMENTS; i++) {
    const scale = 0.55 + 0.45 * Math.sin((Math.PI * (i + 2)) / (SEGMENTS + 2));

    slots.push({ name: `s${i}`, bone: `s${i}`, attachment: i === 0 ? 'tail' : 'segment' });
    skin[`s${i}`] = i === 0 ? { tail: { x: 8 } } : { segment: { x: 4, scaleX: 0.9, scaleY: scale } };
  }

  const head = `s${SEGMENTS - 1}`;

  bones.push(
    { name: 'jawA', parent: head, x: 34, y: -12, rotation: 18 },
    { name: 'jawB', parent: head, x: 34, y: 12, rotation: -18 },
    { name: 'whiskerA0', parent: head, x: 20, y: -22, rotation: 60, length: 24 },
    { name: 'whiskerA1', parent: 'whiskerA0', x: 24, length: 24 },
    { name: 'whiskerA2', parent: 'whiskerA1', x: 24, length: 24 },
    { name: 'whiskerB0', parent: head, x: 20, y: 22, rotation: -60, length: 24 },
    { name: 'whiskerB1', parent: 'whiskerB0', x: 24, length: 24 },
    { name: 'whiskerB2', parent: 'whiskerB1', x: 24, length: 24 },
    { name: 'reachA', parent: 'base' },
    { name: 'reachB', parent: 'base' },
  );
  slots.push(
    { name: 'jawA', bone: 'jawA', attachment: 'jaw' },
    { name: 'jawB', bone: 'jawB', attachment: 'jaw' },
    { name: 'head', bone: head, attachment: 'head' },
  );
  skin.jawA = { jaw: { x: 14 } };
  skin.jawB = { jaw: { x: 14, scaleY: -1 } };
  skin.head = { head: { x: 18 } };

  for (const side of ['A', 'B']) {
    for (let i = 0; i < 3; i++) {
      slots.push({ name: `whisker${side}${i}`, bone: `whisker${side}${i}`, attachment: 'whisker' });
      skin[`whisker${side}${i}`] = { whisker: { x: 13 } };
    }
  }

  return {
    name: 'serpent',
    bones,
    slots,
    skins: { default: skin },
    constraints: [
      { type: 'chain', name: 'body', bones: Array.from({ length: SEGMENTS }, (_, i) => `s${i}`), target: 'goal', fixedRoot: false },
      { type: 'chain', name: 'whiskerA', bones: ['whiskerA0', 'whiskerA1', 'whiskerA2'], target: 'reachA', iterations: 6, mix: 0.8 },
      { type: 'chain', name: 'whiskerB', bones: ['whiskerB0', 'whiskerB1', 'whiskerB2'], target: 'reachB', iterations: 6, mix: 0.8 },
    ],
  };
};

/** A looping fin stroke: a travelling wave down the body, authored as ordinary keyframes. */
const finWave = (): AnimationClip => {
  const tracks: Record<string, AnimationKey[]> = {};
  const period = 0.9;

  for (let i = 0; i < SEGMENTS; i++) {
    const phase = (i / SEGMENTS) * period * 2;
    const keys = (rest: number, swing: number): AnimationKey[] =>
      [0, 0.25, 0.5, 0.75, 1].map((t): AnimationKey => [
        t * period,
        rest + Math.sin((t * period + phase) * ((Math.PI * 2) / period)) * swing,
        'sineInOut',
      ]);

    tracks[`finA${i}/rotation`] = keys(120, 22);
    tracks[`finB${i}/rotation`] = keys(-120, -22);
  }

  return new AnimationClip({ name: 'swim', loop: true, duration: period, tracks });
};

const bite = new AnimationClip({
  name: 'bite',
  duration: 0.5,
  tracks: {
    'jawA/rotation': [
      [0, 18, 'quadOut'],
      [0.18, 52, 'quadIn'],
      [0.26, 4, 'sineOut'],
      [0.5, 18],
    ],
    'jawB/rotation': [
      [0, -18, 'quadOut'],
      [0.18, -52, 'quadIn'],
      [0.26, -4, 'sineOut'],
      [0.5, -18],
    ],
  },
  events: [{ time: 0.26, name: 'snap' }],
});

class SerpentScene extends Scene {
  private serpent!: Skeleton;
  private regions!: Record<string, SkeletonRegion>;
  private sparks!: ParticleSystem;
  private smoke!: ParticleSystem;
  private exhaust!: BoneSocket;
  private readonly destroyed = new Set<number>();
  private readonly smokeSources: BoneSocket[] = [];
  private readonly status = new Text('', { fillColor: new Color(220, 228, 236), fontSize: 18 });
  private headX = 900;
  private headY = 360;
  private cursorX = 900;
  private cursorY = 360;
  private idleTime = 10;
  private time = 0;
  private biteTimer = 1.5;

  override init(): void {
    this.regions = buildAtlas();

    const rig = new SkeletonData(buildRig(), { regions: this.regions });
    const lighting = new LightmapLighting(this.app, { scene: this, ambient: new Color(132, 138, 158), lightResolution: 0.5 });
    const floor = new Graphics();

    this.systems.add(lighting);
    floor.fillColor = new Color(24, 30, 38);
    floor.drawRectangle(0, 0, 1280, 720);
    floor.lineColor = new Color(38, 46, 56);
    floor.lineWidth = 2;

    for (let x = 0; x <= 1280; x += 80) {
      floor.drawLine(x, 0, x, 720);
    }

    for (let y = 0; y <= 720; y += 80) {
      floor.drawLine(0, y, 1280, y);
    }

    this.serpent = new Skeleton(rig);
    this.serpent.setPosition(160, 360);
    this.serpent.setScale(1.3);

    const anim = this.serpent.animate({
      states: { swim: finWave() },
      layers: { jaw: { states: { bite }, mask: ['jawA', 'jawB'] } },
    });

    anim.onEvent.add(() => {
      const mouth = this.serpent.bone(`s${SEGMENTS - 1}`).toGlobal(60, 0, { x: 0, y: 0 });

      this.burst(this.sparks, mouth.x, mouth.y, 10, 260);
    });
    this.biteNow = () => anim.play('bite', { restart: true });

    // Procedural steering, every pose update: the head target and the whisker targets.
    this.serpent.onPose.add(skeleton => {
      skeleton.bone('goal').setGlobalPosition(this.headX, this.headY);

      const head = skeleton.bone(`s${SEGMENTS - 1}`);

      for (const [target, side] of [
        ['reachA', -1],
        ['reachB', 1],
      ] as const) {
        const sway = Math.sin(this.time * 3 + side) * 30;
        const point = head.toGlobal(110, side * (70 + sway), { x: 0, y: 0 });

        skeleton.bone(target).setGlobalPosition(point.x, point.y);
      }
    });

    for (let i = 3; i < SEGMENTS - 1; i += 6) {
      this.serpent.attach(`s${i}`, new PointLight({ radius: 150, intensity: 1.2, color: new Color(70, 220, 255) }), {
        inheritScale: false,
      });
    }

    this.serpent.attach(`s${SEGMENTS - 1}`, new PointLight({ radius: 220, intensity: 1.6, color: new Color(255, 80, 60) }), {
      x: 40,
      inheritScale: false,
    });
    this.exhaust = this.serpent.attach('s0', null, { x: -6 });

    this.sparks = this.particles(new Color(255, 190, 110), 600, BlendModes.Additive);
    this.smoke = this.particles(new Color(110, 112, 120), 900, BlendModes.Normal);
    this.root.addChild(floor, this.smoke, this.serpent, this.sparks);
    this.ui.addChild(this.status);
    this.status.setPosition(24, 20);
    this.systems.add(this.sparks);
    this.systems.add(this.smoke);
    this.app.input.onPointerMove.add(this.onPointerMove);
    this.app.input.onPointerDown.add(this.onPointerDown);
  }

  private biteNow: () => void = () => undefined;

  override update(delta: Seconds): void {
    const dt = delta;

    this.time += dt;
    this.idleTime += dt;

    // Autopilot until the cursor moves, then chase it.
    const targetX = this.idleTime > 3 ? 640 + Math.cos(this.time * 0.7) * 420 : this.cursorX;
    const targetY = this.idleTime > 3 ? 360 + Math.sin(this.time * 1.4) * 210 : this.cursorY;
    const ease = 1 - Math.exp(-dt * 2.2);

    this.headX += (targetX - this.headX) * ease + Math.sin(this.time * 5) * 0.6;
    this.headY += (targetY - this.headY) * ease + Math.cos(this.time * 5) * 0.6;
    this.biteTimer -= dt;

    if (this.biteTimer <= 0) {
      this.biteTimer = 1.4 + Math.random();
      this.biteNow();
    }

    const tail = this.serpent.skeletonToGlobal(this.exhaust.x, this.exhaust.y, { x: 0, y: 0 });

    if (Math.random() < dt * 40) {
      this.emit(this.sparks, tail.x, tail.y, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, 0.35, 0.4);
    }

    for (const source of this.smokeSources) {
      if (Math.random() < dt * 24) {
        const point = this.serpent.skeletonToGlobal(source.x, source.y, { x: 0, y: 0 });

        this.emit(this.smoke, point.x, point.y, (Math.random() - 0.5) * 30, -30 - Math.random() * 30, 1.4, 0.7);
      }
    }

    const body = this.serpent.constraint<ChainConstraint>('body')!;

    this.status.text = `Click segments to blow them off   |   ${SEGMENTS - this.destroyed.size}/${SEGMENTS} segments   |   chain: ${body.bones.length} bones, free root`;
  }

  override unload(): void {
    this.app.input.onPointerMove.remove(this.onPointerMove);
    this.app.input.onPointerDown.remove(this.onPointerDown);
  }

  private readonly onPointerMove = (_pointer: unknown, x: number, y: number): void => {
    this.cursorX = x;
    this.cursorY = y;
    this.idleTime = 0;
  };

  private readonly onPointerDown = (_pointer: unknown, x: number, y: number): void => {
    let best = -1;
    let bestDistance = 28;

    for (let i = 1; i < SEGMENTS - 1; i++) {
      if (this.destroyed.has(i)) {
        continue;
      }

      const point = this.serpent.bone(`s${i}`).toGlobal(4, 0, { x: 0, y: 0 });
      const distance = Math.hypot(point.x - x, point.y - y);

      if (distance < bestDistance) {
        best = i;
        bestDistance = distance;
      }
    }

    if (best > 0) {
      this.destroySegment(best, x, y);
    }
  };

  private destroySegment(index: number, x: number, y: number): void {
    this.destroyed.add(index);

    for (const slot of [`s${index}`, `finA${index}`, `finB${index}`]) {
      this.serpent.slot(slot).setAttachment(null);
    }

    // Lights on that segment go with it; sockets elsewhere keep following.
    for (const socket of this.serpent.sockets) {
      if (socket.bone.name === `s${index}`) {
        socket.destroy();
      }
    }

    this.smokeSources.push(this.serpent.attach(`s${index}`, null));
    this.burst(this.sparks, x, y, 40, 380);
  }

  private particles(tint: Color, capacity: number, blendMode: BlendModes): ParticleSystem {
    const system = new ParticleSystem(this.regions.dot!.texture, { capacity, simulation: 'cpu' });

    system.setTextureFrame(this.regions.dot!.frame!);
    system.tint = tint;
    system.blendMode = blendMode;
    system.addUpdateModule(new AlphaFadeOverLifetime());
    system.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 0.5 },
          { t: 1, v: 1.6 },
        ]),
      ),
    );

    return system;
  }

  private emit(system: ParticleSystem, x: number, y: number, vx: number, vy: number, lifetime: number, scale: number): void {
    const particle = system.emit();

    if (particle) {
      particle.position.set(x, y);
      particle.velocity.set(vx, vy);
      particle.lifetime = lifetime;
      particle.scale.set(scale, scale);
    }
  }

  private burst(system: ParticleSystem, x: number, y: number, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const velocity = speed * (0.3 + Math.random() * 0.7);

      this.emit(system, x, y, Math.cos(angle) * velocity, Math.sin(angle) * velocity, 0.3 + Math.random() * 0.4, 0.3);
    }
  }
}

const app = new Application({
  scenes: { SerpentScene },
  extensions: [particlesExtension],
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(14, 18, 24),
});

await startExample(app, () => app.start(SerpentScene));
