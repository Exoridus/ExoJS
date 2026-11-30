import {
  type AnimationController,
  type AnimationParameters,
  Application,
  BlendModes,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  Rectangle,
  ScaleModes,
  Scene,
  type Seconds,
  Sprite,
  Text,
  Texture,
  Time,
} from '@codexo/exojs';
import { LightmapLighting, PointLight } from '@codexo/exojs/lighting';
import { AlphaFadeOverLifetime, Curve, particlesExtension, ParticleSystem, ScaleOverLifetime } from '@codexo/exojs/particles';
import { type BoneSocket, Skeleton, SkeletonData, type SkeletonDefinition, type SkeletonRegion } from '@codexo/exojs/skeleton';
import { startExample } from '@examples/runtime';

// A cutout boss built from separately painted parts on one native skeleton.
// The left claw slams on an override layer, the right cannon follows the
// cursor through two-bone IK and kicks on an additive recoil layer, and every
// effect - lights, sparks, smoke, the muzzle and the hit boxes - hangs off a
// bone socket, so it moves with the pose that is rendered. Click a part to
// damage it: the head cracks, an arm breaks off, and the core brings it down.

// ---------------------------------------------------------------------------
// Synthetic parts, painted once into one atlas.

interface PaintedPart {
  readonly w: number;
  readonly h: number;
  paint(c: CanvasRenderingContext2D, w: number, h: number): void;
}

const steel = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, light: string, dark: string): void => {
  const gradient = c.createLinearGradient(x, y, x, y + h);

  gradient.addColorStop(0, light);
  gradient.addColorStop(1, dark);
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = gradient;
  c.fill();
  c.lineWidth = 3;
  c.strokeStyle = '#1b2128';
  c.stroke();
  c.beginPath();
  c.roundRect(x + 4, y + 4, w - 8, h * 0.35, Math.max(1, r - 3));
  c.fillStyle = 'rgba(255,255,255,0.12)';
  c.fill();
};

const rivets = (c: CanvasRenderingContext2D, points: ReadonlyArray<readonly [number, number]>): void => {
  for (const [x, y] of points) {
    c.beginPath();
    c.arc(x, y, 3.2, 0, Math.PI * 2);
    c.fillStyle = '#c9d2db';
    c.fill();
    c.strokeStyle = '#263039';
    c.lineWidth = 1.5;
    c.stroke();
  }
};

const glow = (c: CanvasRenderingContext2D, x: number, y: number, radius: number, inner: string, outer: string): void => {
  const gradient = c.createRadialGradient(x, y, 0, x, y, radius);

  gradient.addColorStop(0, inner);
  gradient.addColorStop(1, outer);
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fillStyle = gradient;
  c.fill();
};

const hazard = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void => {
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.fillStyle = '#e8862a';
  c.fillRect(x, y, w, h);
  c.fillStyle = '#20262c';

  for (let i = -h; i < w; i += 14) {
    c.beginPath();
    c.moveTo(x + i, y + h);
    c.lineTo(x + i + 7, y + h);
    c.lineTo(x + i + 7 + h, y);
    c.lineTo(x + i + h, y);
    c.fill();
  }

  c.restore();
};

const limb =
  (accent: boolean): PaintedPart['paint'] =>
  (c, w, h) => {
    steel(c, 2, 4, w - 4, h - 8, h / 2 - 4, '#8e9bab', '#3d4955');
    c.fillStyle = '#2a333c';
    c.fillRect(w * 0.2, h / 2 - 3, w * 0.6, 6);

    if (accent) {
      hazard(c, w * 0.62, 8, w * 0.16, h - 16);
    }

    rivets(c, [
      [h / 2, h / 2],
      [w - h / 2, h / 2],
    ]);
  };

const parts: Record<string, PaintedPart> = {
  pelvis: {
    w: 140,
    h: 64,
    paint: (c, w, h) => {
      steel(c, 4, 4, w - 8, h - 8, 14, '#7d8a99', '#333d47');
      hazard(c, 20, h - 22, w - 40, 10);
      rivets(c, [
        [18, 18],
        [w - 18, 18],
      ]);
    },
  },
  torso: {
    w: 220,
    h: 184,
    paint: (c, w, h) => {
      c.beginPath();
      c.moveTo(20, 10);
      c.lineTo(w - 20, 10);
      c.lineTo(w - 4, 70);
      c.lineTo(w - 40, h - 6);
      c.lineTo(40, h - 6);
      c.lineTo(4, 70);
      c.closePath();
      const gradient = c.createLinearGradient(0, 0, 0, h);

      gradient.addColorStop(0, '#9aa7b6');
      gradient.addColorStop(1, '#36414c');
      c.fillStyle = gradient;
      c.fill();
      c.lineWidth = 4;
      c.strokeStyle = '#1b2128';
      c.stroke();
      c.fillStyle = '#1d242b';
      c.beginPath();
      c.arc(w / 2, 92, 40, 0, Math.PI * 2);
      c.fill();
      hazard(c, 36, 24, 46, 12);
      hazard(c, w - 82, 24, 46, 12);
      rivets(c, [
        [30, 60],
        [w - 30, 60],
        [60, h - 22],
        [w - 60, h - 22],
      ]);
    },
  },
  core: { w: 76, h: 76, paint: (c, w, h) => glow(c, w / 2, h / 2, w / 2, 'rgba(210,255,255,1)', 'rgba(40,220,255,0)') },
  head: {
    w: 124,
    h: 90,
    paint: (c, w, h) => {
      steel(c, 6, 6, w - 12, h - 12, 22, '#a3afbd', '#45505c');
      c.fillStyle = '#1b2128';
      c.fillRect(22, 34, w - 44, 18);
      glow(c, w / 2, 43, 20, 'rgba(255,240,220,1)', 'rgba(255,40,40,0)');
      rivets(c, [
        [20, 20],
        [w - 20, 20],
      ]);
    },
  },
  headCracked: {
    w: 124,
    h: 90,
    paint: (c, w, h) => {
      parts.head!.paint(c, w, h);
      c.strokeStyle = '#11161b';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(30, 8);
      c.lineTo(48, 30);
      c.lineTo(40, 48);
      c.lineTo(62, 70);
      c.moveTo(48, 30);
      c.lineTo(70, 24);
      c.stroke();
    },
  },
  pad: {
    w: 100,
    h: 76,
    paint: (c, w, h) => {
      steel(c, 4, 4, w - 8, h - 8, 26, '#b3bdc9', '#4a5561');
      hazard(c, 18, h - 26, w - 36, 10);
      rivets(c, [[w / 2, 20]]);
    },
  },
  upperArm: { w: 150, h: 54, paint: limb(false) },
  foreArm: { w: 140, h: 60, paint: limb(true) },
  thigh: { w: 124, h: 64, paint: limb(false) },
  shin: { w: 132, h: 60, paint: limb(true) },
  foot: {
    w: 120,
    h: 46,
    paint: (c, w, h) => {
      steel(c, 4, 6, w - 8, h - 10, 10, '#7d8a99', '#2c353e');
      hazard(c, 12, h - 16, w - 24, 8);
    },
  },
  claw: {
    w: 116,
    h: 100,
    paint: (c, w, h) => {
      c.fillStyle = '#2b333b';

      for (const [y0, dir] of [
        [18, -1],
        [h - 18, 1],
      ] as const) {
        c.beginPath();
        c.moveTo(30, y0);
        c.quadraticCurveTo(w - 10, y0 + dir * 26, w - 4, h / 2 + dir * 6);
        c.lineTo(w - 30, h / 2 + dir * 4);
        c.quadraticCurveTo(w - 40, y0 + dir * 14, 30, y0 + dir * -12);
        c.closePath();
        c.fill();
        c.strokeStyle = '#d7dee6';
        c.lineWidth = 2;
        c.stroke();
      }

      steel(c, 0, h / 2 - 26, 54, 52, 16, '#a3afbd', '#3d4955');
    },
  },
  cannon: {
    w: 176,
    h: 66,
    paint: (c, w, h) => {
      steel(c, 0, 6, 92, h - 12, 18, '#8e9bab', '#36414c');
      steel(c, 80, h / 2 - 16, w - 82, 32, 8, '#c4ccd6', '#4f5a66');
      c.fillStyle = '#12171c';
      c.fillRect(w - 14, h / 2 - 10, 12, 20);
      hazard(c, 30, 12, 34, 10);
    },
  },
  debris: { w: 26, h: 18, paint: (c, w, h) => steel(c, 1, 1, w - 2, h - 2, 4, '#7d8a99', '#2c353e') },
  dot: { w: 32, h: 32, paint: (c, w, h) => glow(c, w / 2, h / 2, w / 2, 'rgba(255,255,255,1)', 'rgba(255,255,255,0)') },
};

const buildAtlas = (): { texture: Texture; regions: Record<string, SkeletonRegion> } => {
  const canvas = document.createElement('canvas');
  const placed: Array<[string, number, number]> = [];
  let x = 2;
  let y = 2;
  let row = 0;

  canvas.width = 1024;

  for (const [name, part] of Object.entries(parts)) {
    if (x + part.w > canvas.width) {
      x = 2;
      y += row + 4;
      row = 0;
    }

    placed.push([name, x, y]);
    x += part.w + 4;
    row = Math.max(row, part.h);
  }

  canvas.height = y + row + 2;
  const context = canvas.getContext('2d')!;
  const texture = new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });
  const regions: Record<string, SkeletonRegion> = {};

  for (const [name, px, py] of placed) {
    const part = parts[name]!;

    context.save();
    context.translate(px, py);
    part.paint(context, part.w, part.h);
    context.restore();
    regions[name] = { texture, frame: new Rectangle(px, py, part.w, part.h) };
  }

  return { texture, regions };
};

// ---------------------------------------------------------------------------
// The rig: plain data, shareable between any number of titans.

const box = (w: number, h: number, x = 0, y = 0): { type: 'box'; vertices: number[] } => ({
  type: 'box',
  vertices: [x - w / 2, y - h / 2, x + w / 2, y - h / 2, x + w / 2, y + h / 2, x - w / 2, y + h / 2],
});

const titanDefinition: SkeletonDefinition = {
  name: 'titan',
  bones: [
    { name: 'root' },
    { name: 'torso', parent: 'root', y: -48 },
    { name: 'head', parent: 'torso', y: -172 },
    { name: 'upperArmL', parent: 'torso', x: -112, y: -138, rotation: -125, length: 130 },
    { name: 'foreArmL', parent: 'upperArmL', x: 130, rotation: 25, length: 120 },
    { name: 'handL', parent: 'foreArmL', x: 120 },
    { name: 'upperArmR', parent: 'torso', x: 112, y: -138, rotation: -55, length: 130 },
    { name: 'foreArmR', parent: 'upperArmR', x: 130, rotation: -25, length: 120 },
    { name: 'handR', parent: 'foreArmR', x: 120 },
    { name: 'thighL', parent: 'root', x: -48, y: 14, rotation: -100, length: 110 },
    { name: 'shinL', parent: 'thighL', x: 110, rotation: 14, length: 120 },
    { name: 'footL', parent: 'shinL', x: 120, rotation: 86 },
    { name: 'thighR', parent: 'root', x: 48, y: 14, rotation: -80, length: 110 },
    { name: 'shinR', parent: 'thighR', x: 110, rotation: -14, length: 120 },
    { name: 'footR', parent: 'shinR', x: 120, rotation: -86 },
    { name: 'aim', parent: 'root', x: 360, y: -60 },
  ],
  slots: [
    { name: 'upperArmL', bone: 'upperArmL', attachment: 'upperArm' },
    { name: 'foreArmL', bone: 'foreArmL', attachment: 'foreArm' },
    { name: 'claw', bone: 'handL', attachment: 'claw' },
    { name: 'thighL', bone: 'thighL', attachment: 'thigh' },
    { name: 'thighR', bone: 'thighR', attachment: 'thigh' },
    { name: 'shinL', bone: 'shinL', attachment: 'shin' },
    { name: 'shinR', bone: 'shinR', attachment: 'shin' },
    { name: 'footL', bone: 'footL', attachment: 'foot' },
    { name: 'footR', bone: 'footR', attachment: 'foot' },
    { name: 'pelvis', bone: 'root', attachment: 'pelvis' },
    { name: 'torso', bone: 'torso', attachment: 'torso' },
    { name: 'core', bone: 'torso', attachment: 'core' },
    { name: 'head', bone: 'head', attachment: 'head' },
    { name: 'padL', bone: 'torso', attachment: 'pad' },
    { name: 'upperArmR', bone: 'upperArmR', attachment: 'upperArm' },
    { name: 'foreArmR', bone: 'foreArmR', attachment: 'foreArm' },
    { name: 'cannon', bone: 'handR', attachment: 'cannon' },
    { name: 'padR', bone: 'torso', attachment: 'pad' },
    { name: 'headHit', bone: 'head', attachment: 'hit' },
    { name: 'coreHit', bone: 'torso', attachment: 'hit' },
    { name: 'armLHit', bone: 'foreArmL', attachment: 'hit' },
    { name: 'armRHit', bone: 'foreArmR', attachment: 'hit' },
  ],
  skins: {
    default: {
      upperArmL: { upperArm: { x: 62 } },
      foreArmL: { foreArm: { x: 60 } },
      claw: { claw: { x: 40 } },
      thighL: { thigh: { x: 55 } },
      thighR: { thigh: { x: 55, scaleY: -1 } },
      shinL: { shin: { x: 60 } },
      shinR: { shin: { x: 60, scaleY: -1 } },
      footL: { foot: { x: 6, y: 12, rotation: 0 } },
      footR: { foot: { x: 6, y: -12, rotation: 0, scaleY: -1 } },
      pelvis: { pelvis: { y: 6 } },
      torso: { torso: { y: -84 } },
      core: { core: { y: -96 } },
      head: { head: { y: -34 }, headCracked: { y: -34 } },
      padL: { pad: { x: -112, y: -146, rotation: 12 } },
      // Mirrored by scale: one painted pad serves both shoulders.
      padR: { pad: { x: 112, y: -146, rotation: -12, scaleX: -1 } },
      upperArmR: { upperArm: { x: 62, scaleY: -1 } },
      foreArmR: { foreArm: { x: 60, scaleY: -1 } },
      cannon: { cannon: { x: 70 } },
      headHit: { hit: box(110, 80, 0, -34) },
      coreHit: { hit: box(90, 90, 0, -96) },
      armLHit: { hit: box(150, 64, 70) },
      armRHit: { hit: box(150, 64, 70) },
    },
  },
  constraints: [{ type: 'ik', name: 'cannonIk', bones: ['upperArmR', 'foreArmR'], target: 'aim', bend: -1, mix: 0 }],
  animations: {
    idle: {
      loop: true,
      duration: 2.4,
      tracks: {
        'torso/y': [
          [0, -48, 'sineInOut'],
          [1.2, -42, 'sineInOut'],
          [2.4, -48],
        ],
        'torso/rotation': [
          [0, -1.5, 'sineInOut'],
          [1.2, 1.5, 'sineInOut'],
          [2.4, -1.5],
        ],
        'head/rotation': [
          [0, 2, 'sineInOut'],
          [1.2, -3, 'sineInOut'],
          [2.4, 2],
        ],
        'upperArmL/rotation': [
          [0, -125, 'sineInOut'],
          [1.2, -119, 'sineInOut'],
          [2.4, -125],
        ],
        'core/alpha': [
          [0, 0.75, 'sineInOut'],
          [0.6, 1, 'sineInOut'],
          [1.2, 0.75, 'sineInOut'],
          [1.8, 1, 'sineInOut'],
          [2.4, 0.75],
        ],
      },
    },
    slam: {
      duration: 1.6,
      tracks: {
        'upperArmL/rotation': [
          [0, -125, 'sineOut'],
          [0.55, -215, 'quadIn'],
          [0.75, -96, 'stepped'],
          [0.95, -96, 'sineInOut'],
          [1.6, -125],
        ],
        'foreArmL/rotation': [
          [0, 25, 'sineOut'],
          [0.55, 75, 'quadIn'],
          [0.75, 4, 'stepped'],
          [0.95, 4, 'sineInOut'],
          [1.6, 25],
        ],
        'root/y': [
          [0, 0, 'sineOut'],
          [0.55, -8, 'quadIn'],
          [0.75, 24, 'stepped'],
          [0.95, 24, 'sineInOut'],
          [1.6, 0],
        ],
        'torso/rotation': [
          [0, 0, 'sineOut'],
          [0.55, -7, 'quadIn'],
          [0.75, 9, 'stepped'],
          [0.95, 9, 'sineInOut'],
          [1.6, 0],
        ],
      },
      events: [
        { time: 0.1, name: 'windup' },
        { time: 0.75, name: 'impact' },
      ],
    },
    recoil: {
      duration: 0.3,
      tracks: {
        'handR/x': [
          [0, -22, 'quadOut'],
          [0.3, 0],
        ],
        'handR/rotation': [
          [0, 9, 'quadOut'],
          [0.3, 0],
        ],
      },
      events: [{ time: 0, name: 'fire' }],
    },
    stagger: {
      duration: 0.6,
      tracks: {
        'torso/rotation': [
          [0, 0],
          [0.12, -8],
          [0.3, 5],
          [0.6, 0],
        ],
        'head/rotation': [
          [0, 0],
          [0.15, 12],
          [0.35, -6],
          [0.6, 0],
        ],
        'torso/y': [
          [0, -48],
          [0.15, -38],
          [0.6, -48],
        ],
      },
    },
    collapse: {
      duration: 1.8,
      tracks: {
        'root/y': [
          [0, 0, 'quadIn'],
          [1.4, 70],
        ],
        'torso/rotation': [
          [0, 0, 'quadIn'],
          [1.4, -16],
        ],
        'head/rotation': [
          [0, 0, 'quadIn'],
          [1.6, -28],
        ],
        'upperArmL/rotation': [
          [0, -125, 'quadIn'],
          [1.4, -92],
        ],
        'core/alpha': [
          [0, 1],
          [0.2, 0.2],
          [0.3, 1],
          [1.8, 0],
        ],
      },
      events: [{ time: 1.4, name: 'thud' }],
    },
  },
};

// ---------------------------------------------------------------------------

type BodyPart = 'head' | 'core' | 'armL' | 'armR';
type TitanState = 'idle' | 'stagger' | 'collapse' | 'slam' | 'recoil';

interface Debris {
  readonly node: Sprite;
  vx: number;
  vy: number;
  spin: number;
}

interface Bolt {
  readonly node: Sprite;
  readonly vx: number;
  readonly vy: number;
  life: number;
}

class TitanScene extends Scene {
  private skeleton!: Skeleton;
  private anim!: AnimationController<AnimationParameters, TitanState>;
  private regions!: Record<string, SkeletonRegion>;
  private lighting!: LightmapLighting;
  private dust!: ParticleSystem;
  private smoke!: ParticleSystem;
  private muzzleSparks!: ParticleSystem;
  private muzzle!: BoneSocket;
  private muzzleLight!: PointLight;
  private coreLight!: PointLight;
  private eyeLight!: PointLight;
  private readonly health: Record<BodyPart, number> = { head: 6, core: 10, armL: 5, armR: 5 };
  private readonly flashes: Record<string, number> = {};
  private readonly debris: Debris[] = [];
  private readonly bolts: Bolt[] = [];
  private readonly smokeSources: BoneSocket[] = [];
  private readonly shockwaves: Array<{ node: Graphics; age: number }> = [];
  private readonly status = new Text('', { fillColor: new Color(220, 228, 236), fontSize: 18 });
  private readonly ground = new Graphics();
  private cursorX = 1100;
  private cursorY = 300;
  private attackTimer = 2.2;
  private fireTimer = 1;
  private defeated = false;
  private time = 0;

  override init(): void {
    const { regions } = buildAtlas();
    const rig = new SkeletonData(titanDefinition, { regions });

    this.regions = regions;
    this.lighting = new LightmapLighting(this.app, { scene: this, ambient: new Color(112, 118, 136), lightResolution: 0.5 });
    this.systems.add(this.lighting);

    this.ground.fillColor = new Color(32, 37, 46);
    this.ground.drawRectangle(0, 610, 1280, 110);
    this.ground.fillColor = new Color(54, 61, 72);
    this.ground.drawRectangle(0, 606, 1280, 6);

    this.skeleton = new Skeleton(rig);
    this.skeleton.setPosition(560, 372);

    // Hit boxes are data on the rig; they never render.
    for (const name of ['headHit', 'coreHit', 'armLHit', 'armRHit']) {
      this.skeleton.slot(name).order = -1;
    }

    this.anim = this.skeleton.animate({
      states: {
        idle: rig.animation('idle'),
        stagger: { clip: rig.animation('stagger'), next: 'idle', priority: 1 },
        collapse: { clip: rig.animation('collapse'), priority: 10, interruptible: false },
      },
      layers: {
        attack: {
          states: { slam: { clip: rig.animation('slam'), priority: 1 } },
          mask: ['upperArmL', 'foreArmL', 'handL', 'root', 'torso'],
        },
        recoil: { states: { recoil: rig.animation('recoil') }, blend: 'additive', mask: ['handR'] },
      },
      fade: 0.15,
    });
    this.anim.onEvent.add(event => this.onAnimationEvent(event.name));
    this.anim.onStateComplete.add(state => {
      if (state === 'slam') {
        this.anim.stop('attack', 0.25);
      }
    });

    // Procedural aiming: the IK target bone follows the cursor every pose update.
    this.skeleton.onPose.add(skeleton => {
      const ik = skeleton.constraint('cannonIk')!;

      // Kept to the cannon's side so the arm never folds through the hull.
      skeleton.bone('aim').setGlobalPosition(Math.max(this.cursorX, this.skeleton.x + 260), this.cursorY);
      ik.mix = this.health.armR > 0 && !this.defeated ? Math.min(1, ik.mix + 0.08) : 0;
    });

    this.eyeLight = new PointLight({ radius: 220, intensity: 1.6, color: new Color(255, 70, 60) });
    this.coreLight = new PointLight({ radius: 340, intensity: 2, color: new Color(80, 230, 255) });
    this.muzzleLight = new PointLight({ radius: 260, intensity: 0, color: new Color(255, 190, 110) });
    this.skeleton.attach('head', this.eyeLight, { y: -34, inheritScale: false });
    this.skeleton.attach('torso', this.coreLight, { y: -96, inheritScale: false });

    this.muzzleSparks = new ParticleSystem(regions.dot!.texture, { capacity: 200, simulation: 'cpu' });
    this.muzzleSparks.setTextureFrame(regions.dot!.frame!);
    this.muzzleSparks.blendMode = BlendModes.Additive;
    this.muzzleSparks.addUpdateModule(new AlphaFadeOverLifetime());
    this.muzzle = this.skeleton.attach('handR', new Container(), { x: 160, zIndex: 100 });
    this.muzzle.addChild(this.muzzleSparks, this.muzzleLight);

    this.dust = this.worldParticles(new Color(170, 160, 140), 600);
    this.smoke = this.worldParticles(new Color(90, 92, 98), 900);

    this.root.addChild(this.ground, this.dust, this.skeleton, this.smoke);
    // The HUD lives on the UI layer, which the lightmap does not darken.
    this.ui.addChild(this.status);
    this.status.setPosition(24, 20);
    this.systems.add(this.muzzleSparks);
    this.systems.add(this.dust);
    this.systems.add(this.smoke);

    this.app.input.onPointerMove.add(this.onPointerMove);
    this.app.input.onPointerDown.add(this.onPointerDown);
  }

  override update(delta: Seconds): void {
    const dt = delta;

    this.time += dt;
    this.updateAttacks(dt);
    this.updateFlashes(dt);
    this.updateDebris(dt);
    this.updateBolts(dt);
    this.updateShockwaves(dt);

    for (const source of this.smokeSources) {
      if (Math.random() < dt * 30) {
        const point = this.skeleton.skeletonToGlobal(source.x, source.y, { x: 0, y: 0 });

        this.emit(this.smoke, point.x, point.y, (Math.random() - 0.5) * 40, -60 - Math.random() * 60, 1.6, 0.9);
      }
    }

    this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 14);
    this.eyeLight.intensity = this.defeated ? Math.max(0, this.eyeLight.intensity - dt) : 1.4 + Math.sin(this.time * 7) * 0.25;
    this.coreLight.intensity = this.defeated
      ? Math.max(0, this.coreLight.intensity - dt * 1.5)
      : 1.6 + (this.skeleton.slot('core').alpha - 0.75) * 3;

    const parts = (Object.entries(this.health) as Array<[BodyPart, number]>)
      .map(([name, hp]) => `${name} ${hp > 0 ? hp : 'X'}`)
      .join('   ');

    this.status.text = this.defeated
      ? 'Titan down. Reload to fight again.'
      : `Click parts to damage them   |   ${parts}   |   base: ${this.anim.state()} attack: ${this.anim.state('attack') ?? '-'}`;
  }

  override unload(): void {
    this.app.input.onPointerMove.remove(this.onPointerMove);
    this.app.input.onPointerDown.remove(this.onPointerDown);
  }

  private readonly onPointerMove = (_pointer: unknown, x: number, y: number): void => {
    this.cursorX = x;
    this.cursorY = y;
  };

  private readonly onPointerDown = (_pointer: unknown, x: number, y: number): void => {
    if (this.defeated) {
      return;
    }

    const point = this.skeleton.globalToSkeleton(x, y, { x: 0, y: 0 });
    const targets: Array<[BodyPart, string]> = [
      ['head', 'headHit'],
      ['armL', 'armLHit'],
      ['armR', 'armRHit'],
      ['core', 'coreHit'],
    ];

    for (const [part, slot] of targets) {
      const polygon = this.health[part] > 0 ? this.skeleton.getBoxPolygon(slot) : null;

      if (polygon !== null && insidePolygon(polygon, point.x, point.y)) {
        this.damage(part, x, y);

        return;
      }
    }
  };

  private damage(part: BodyPart, x: number, y: number): void {
    this.health[part]--;
    this.burst(this.dust, x, y, 14, new Color(255, 210, 140));

    const slots = {
      head: ['head'],
      core: ['core', 'torso'],
      armL: ['upperArmL', 'foreArmL', 'claw'],
      armR: ['upperArmR', 'foreArmR', 'cannon'],
    }[part];

    for (const slot of slots) {
      this.flashes[slot] = 0.12;
    }

    this.anim.play('stagger', { restart: true });

    if (part === 'head' && this.health.head === 3) {
      // Attachment replacement: same slot, same bone, a different image.
      this.skeleton.slot('head').setAttachment('headCracked');
    }

    if (this.health[part] > 0) {
      return;
    }

    if (part === 'armL' || part === 'armR') {
      this.breakArm(part);
    } else if (part === 'head') {
      this.skeleton.slot('head').setAttachment(null);
      this.eyeLight.intensity = 0;
      this.spawnDebris(['headCracked'], this.skeleton.bone('head'), -34);
      this.smokeSources.push(this.skeleton.attach('head', null, { y: -10 }));
    } else {
      this.defeated = true;
      this.anim.play('collapse', { force: true, fade: 0.2 });
    }
  }

  private breakArm(part: 'armL' | 'armR'): void {
    const side = part === 'armL' ? 'L' : 'R';
    const slots = side === 'L' ? ['upperArmL', 'foreArmL', 'claw'] : ['upperArmR', 'foreArmR', 'cannon'];
    const images = side === 'L' ? ['upperArm', 'foreArm', 'claw'] : ['upperArm', 'foreArm', 'cannon'];

    // The bones stay; only their attachments go. The rest of the rig keeps animating untouched.
    slots.forEach((slot, index) => {
      this.spawnDebris([images[index]!], this.skeleton.slot(slot).bone, 60);
      this.skeleton.slot(slot).setAttachment(null);
    });

    if (side === 'L') {
      this.anim.stop('attack', 0.1);
    } else {
      this.muzzle.destroy();
    }

    this.smokeSources.push(this.skeleton.attach(`upperArm${side}`, null));
    this.app.backend.view.shake(6, Time.seconds(0.25), { frequency: 24, decay: true });
  }

  private updateAttacks(dt: number): void {
    if (this.defeated) {
      return;
    }

    this.attackTimer -= dt;
    this.fireTimer -= dt;

    if (this.attackTimer <= 0 && this.health.armL > 0) {
      this.attackTimer = 3.6;
      this.anim.play('slam', { fade: 0.12 });
    }

    if (this.fireTimer <= 0 && this.health.armR > 0) {
      this.fireTimer = 0.8;
      this.anim.play('recoil', { restart: true });
    }
  }

  private onAnimationEvent(name: string): void {
    if (name === 'impact') {
      const claw = this.skeleton.bone('handL').toGlobal(40, 0, { x: 0, y: 0 });

      this.app.backend.view.shake(12, Time.seconds(0.35), { frequency: 22, decay: true });
      this.burst(this.dust, claw.x, claw.y, 40, new Color(200, 190, 170));
      const ring = new Graphics();

      ring.setPosition(claw.x, claw.y);
      this.root.addChild(ring);
      this.shockwaves.push({ node: ring, age: 0 });
    } else if (name === 'fire' && this.health.armR > 0 && !this.muzzle.destroyed) {
      const origin = this.skeleton.skeletonToGlobal(this.muzzle.x, this.muzzle.y, { x: 0, y: 0 });
      const angle = -this.muzzle.rotation * (Math.PI / 180);
      const bolt = new Sprite(this.regions.dot!.texture).setTextureFrame(this.regions.dot!.frame!).setAnchor(0.5);

      bolt.blendMode = BlendModes.Additive;
      bolt.tint = new Color(255, 200, 120);
      bolt.setScale(1.2, 0.6);
      bolt.setPosition(origin.x, origin.y);
      bolt.rotation = this.muzzle.rotation;
      this.root.addChild(bolt);
      this.bolts.push({ node: bolt, vx: Math.cos(angle) * 900, vy: Math.sin(angle) * 900, life: 1.5 });
      this.muzzleLight.intensity = 3;

      for (let i = 0; i < 12; i++) {
        const particle = this.muzzleSparks.emit();

        if (particle) {
          const spread = (Math.random() - 0.5) * 0.7;

          particle.velocity.set(Math.cos(spread) * (250 + Math.random() * 300), Math.sin(spread) * (250 + Math.random() * 300));
          particle.scale.set(0.3, 0.3);
          particle.lifetime = 0.2 + Math.random() * 0.15;
          particle.color = 0xff78c8ff;
        }
      }
    } else if (name === 'thud') {
      this.app.backend.view.shake(16, Time.seconds(0.5), { frequency: 18, decay: true });
      const hip = this.skeleton.skeletonToGlobal(0, 200, { x: 0, y: 0 });

      this.burst(this.dust, hip.x, hip.y + 30, 60, new Color(200, 190, 170));
    }
  }

  private updateFlashes(dt: number): void {
    for (const [name, left] of Object.entries(this.flashes)) {
      const slot = this.skeleton.slot(name);
      const remaining = left - dt;

      if (remaining <= 0) {
        slot.green = 255;
        slot.blue = 255;
        delete this.flashes[name];
      } else {
        slot.green = 90;
        slot.blue = 70;
        this.flashes[name] = remaining;
      }
    }
  }

  private spawnDebris(
    images: readonly string[],
    bone: { toGlobal<T extends { x: number; y: number }>(x: number, y: number, out: T): T; skeletonRotation: number },
    along: number,
  ): void {
    for (const image of images) {
      const region = this.regions[image]!;
      const at = bone.toGlobal(along, 0, { x: 0, y: 0 });
      const node = new Sprite(region.texture).setTextureFrame(region.frame!).setAnchor(0.5);

      node.setPosition(at.x, at.y);
      node.rotation = bone.skeletonRotation;
      this.root.addChild(node);
      this.debris.push({ node, vx: (Math.random() - 0.5) * 260, vy: -180 - Math.random() * 120, spin: (Math.random() - 0.5) * 360 });
      this.burst(this.dust, at.x, at.y, 24, new Color(255, 180, 90));
    }
  }

  private updateDebris(dt: number): void {
    for (const piece of this.debris) {
      piece.vy += 900 * dt;
      piece.node.x += piece.vx * dt;
      piece.node.y = Math.min(600, piece.node.y + piece.vy * dt);
      piece.node.rotation += piece.spin * dt;

      if (piece.node.y >= 600) {
        piece.vx *= 0.8;
        piece.vy *= -0.25;
        piece.spin *= 0.6;
      }
    }
  }

  private updateBolts(dt: number): void {
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i]!;

      bolt.life -= dt;
      bolt.node.x += bolt.vx * dt;
      bolt.node.y += bolt.vy * dt;

      if (bolt.life <= 0) {
        bolt.node.destroy();
        this.bolts.splice(i, 1);
      }
    }
  }

  private updateShockwaves(dt: number): void {
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const wave = this.shockwaves[i]!;

      wave.age += dt;
      wave.node.clear();
      wave.node.lineWidth = 6 * (1 - wave.age / 0.6);
      wave.node.lineColor = new Color(255, 220, 170, Math.max(0, 1 - wave.age / 0.6));
      wave.node.drawEllipse(0, 0, 40 + wave.age * 520, 12 + wave.age * 110);

      if (wave.age >= 0.6) {
        wave.node.destroy();
        this.shockwaves.splice(i, 1);
      }
    }
  }

  private worldParticles(tint: Color, capacity: number): ParticleSystem {
    const system = new ParticleSystem(this.regions.dot!.texture, { capacity, simulation: 'cpu' });

    system.setTextureFrame(this.regions.dot!.frame!);
    system.tint = tint;
    system.addUpdateModule(new AlphaFadeOverLifetime());
    system.addUpdateModule(
      new ScaleOverLifetime(
        new Curve([
          { t: 0, v: 0.6 },
          { t: 1, v: 2.2 },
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

  private burst(system: ParticleSystem, x: number, y: number, count: number, _tint: Color): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 60 + Math.random() * 220;

      this.emit(system, x, y, Math.cos(angle) * speed, Math.sin(angle) * speed - 80, 0.4 + Math.random() * 0.5, 0.25);
    }
  }
}

const insidePolygon = (polygon: readonly number[], x: number, y: number): boolean => {
  let inside = false;

  for (let i = 0, j = polygon.length - 2; i < polygon.length; j = i, i += 2) {
    const xi = polygon[i]!;
    const yi = polygon[i + 1]!;
    const xj = polygon[j]!;
    const yj = polygon[j + 1]!;

    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

const app = new Application({
  scenes: { TitanScene },
  extensions: [particlesExtension],
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(18, 21, 28),
});

await startExample(app, () => app.start(TitanScene));
