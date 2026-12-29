import { Application, Color, FixedResolutionCanvasSizing, Scene, SystemOrder } from '@codexo/exojs';
import {
  AnimationClip,
  type AnimationClipDefinition,
  AnimationController,
  type AnimationKey,
  type AnimationLayerOptions,
  type AnimationTransitionOptions,
} from '@codexo/exojs/animation';
import { ActionMap, AxisAction, ButtonAction, Keyboard } from '@codexo/exojs/input';
import { Rectangle } from '@codexo/exojs/math';
import {
  BoxShape,
  CapsuleShape,
  CharacterMovementComponent,
  KinematicMovementComponent,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '@codexo/exojs/physics/2d';
import { Container, Graphics, ScaleModes, Sprite, Spritesheet, Text, Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData, type SkeletonDefinition, type SkeletonRegion } from '@codexo/exojs/skeleton';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

// The cutout and sprite sheet share a state machine and gameplay events.

type HeroState = 'idle' | 'walk' | 'run' | 'jump' | 'fall' | 'land' | 'dash' | 'attack1' | 'attack2' | 'stagger' | 'death';
interface HeroParameters {
  speed: number;
  vy: number;
  grounded: boolean;
  dead: boolean;
}

const GROUND = ['idle', 'walk', 'run', 'land'] as const;

/** Shared by both looks: the whole locomotion and combat graph. */
const heroTransitions: ReadonlyArray<AnimationTransitionOptions<HeroParameters, HeroState>> = [
  { to: 'death', when: p => p.dead, fade: 0.08 },
  { to: 'stagger', trigger: 'hurt' },
  { from: [...GROUND, 'jump', 'fall'], to: 'dash', trigger: 'dash' },
  { from: GROUND, to: 'attack1', trigger: 'attack' },
  { from: 'attack1', to: 'attack2', trigger: 'attack', when: (_p, state) => state.progress > 0.35 },
  { from: [...GROUND, 'dash'], to: 'jump', when: p => !p.grounded && p.vy < 0 },
  { from: [...GROUND, 'jump', 'dash'], to: 'fall', when: p => !p.grounded && p.vy >= 0 },
  { from: ['jump', 'fall'], to: 'land', when: p => p.grounded },
  { from: ['idle', 'walk', 'land'], to: 'run', when: p => p.grounded && p.speed > 200 },
  { from: ['idle', 'run', 'land'], to: 'walk', when: p => p.grounded && p.speed > 12 && p.speed <= 200 },
  { from: ['walk', 'run'], to: 'idle', when: p => p.speed <= 12 },
];

type Clips = Record<HeroState, AnimationClip>;

/** Shared too: priorities, follow-ups and fades. Only the clips differ per look. */
const heroStates = (clips: Clips, fade: number): AnimationLayerOptions<HeroParameters, HeroState>['states'] => ({
  idle: { clip: clips.idle, fade },
  walk: { clip: clips.walk, fade, speed: p => Math.max(0.6, p.speed / 140) },
  run: { clip: clips.run, fade, speed: p => Math.max(0.8, p.speed / 300) },
  jump: { clip: clips.jump, fade: fade * 0.5 },
  fall: { clip: clips.fall, fade },
  land: { clip: clips.land, next: 'idle', fade: fade * 0.5 },
  dash: { clip: clips.dash, next: 'idle', priority: 2, fade: 0 },
  attack1: { clip: clips.attack1, next: 'idle', priority: 1, fade: fade * 0.5 },
  attack2: { clip: clips.attack2, next: 'idle', priority: 1, fade: fade * 0.5 },
  stagger: { clip: clips.stagger, next: 'idle', priority: 3, fade: 0 },
  death: { clip: clips.death, priority: 10, interruptible: false, fade },
});

// ---------------------------------------------------------------------------
// Cutout hero: synthetic parts and hand-authored clips.

const paintParts = (): Record<string, SkeletonRegion> => {
  const specs: Record<string, [number, number, (c: CanvasRenderingContext2D, w: number, h: number) => void]> = {
    head: [
      36,
      34,
      (c, w, h) => {
        c.fillStyle = '#e9edf2';
        c.beginPath();
        c.roundRect(2, 2, w - 4, h - 4, 12);
        c.fill();
        c.fillStyle = '#1c2633';
        c.fillRect(w * 0.45, h * 0.38, w * 0.5, h * 0.24);
        c.fillStyle = '#5ff2ff';
        c.fillRect(w * 0.62, h * 0.43, w * 0.26, h * 0.12);
      },
    ],
    torso: [
      30,
      44,
      (c, w, h) => {
        c.fillStyle = '#c0392b';
        c.beginPath();
        c.roundRect(2, 2, w - 4, h - 4, 8);
        c.fill();
        c.fillStyle = '#8e2a20';
        c.fillRect(2, h * 0.62, w - 4, 6);
      },
    ],
    upperArm: [24, 11, (c, w, h) => ((c.fillStyle = '#d35445'), c.beginPath(), c.roundRect(0, 0, w, h, 5), c.fill())],
    foreArm: [22, 10, (c, w, h) => ((c.fillStyle = '#e9edf2'), c.beginPath(), c.roundRect(0, 0, w, h, 5), c.fill())],
    thigh: [32, 13, (c, w, h) => ((c.fillStyle = '#34495e'), c.beginPath(), c.roundRect(0, 0, w, h, 6), c.fill())],
    shin: [32, 12, (c, w, h) => ((c.fillStyle = '#2c3e50'), c.beginPath(), c.roundRect(0, 0, w, h, 6), c.fill())],
    foot: [20, 10, (c, w, h) => ((c.fillStyle = '#1c2633'), c.beginPath(), c.roundRect(0, 0, w, h, 4), c.fill())],
    sword: [
      64,
      10,
      (c, w, h) => {
        c.fillStyle = '#d7dee6';
        c.beginPath();
        c.moveTo(14, 2);
        c.lineTo(w - 6, 3);
        c.lineTo(w, h / 2);
        c.lineTo(w - 6, h - 3);
        c.lineTo(14, h - 2);
        c.fill();
        c.fillStyle = '#e8b52a';
        c.fillRect(10, 0, 4, h);
        c.fillStyle = '#5a3a1a';
        c.fillRect(0, 3, 10, h - 6);
      },
    ],
  };
  const canvas = document.createElement('canvas');
  const regions: Record<string, SkeletonRegion> = {};
  let x = 1;

  canvas.width = 320;
  canvas.height = 40;
  const context = canvas.getContext('2d')!;
  const texture = new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });

  for (const [name, [w, h, paint]] of Object.entries(specs)) {
    context.save();
    context.translate(x, 1);
    paint(context, w, h);
    context.restore();
    regions[name] = { texture, frame: new Rectangle(x, 1, w, h) };
    x += w + 3;
  }

  return regions;
};

const heroRig: SkeletonDefinition = {
  name: 'hero',
  bones: [
    { name: 'root' },
    { name: 'hip', parent: 'root', y: -62 },
    { name: 'torso', parent: 'hip' },
    { name: 'head', parent: 'torso', y: -48 },
    { name: 'upperArmB', parent: 'torso', x: -3, y: -36, rotation: -80, length: 22 },
    { name: 'foreArmB', parent: 'upperArmB', x: 22, rotation: 10, length: 20 },
    { name: 'upperArmF', parent: 'torso', x: 3, y: -36, rotation: -100, length: 22 },
    { name: 'foreArmF', parent: 'upperArmF', x: 22, rotation: -10, length: 20 },
    { name: 'hand', parent: 'foreArmF', x: 20 },
    { name: 'thighB', parent: 'hip', x: -4, rotation: -90, length: 30 },
    { name: 'shinB', parent: 'thighB', x: 30, length: 30 },
    { name: 'footB', parent: 'shinB', x: 30, rotation: 90 },
    { name: 'thighF', parent: 'hip', x: 4, rotation: -90, length: 30 },
    { name: 'shinF', parent: 'thighF', x: 30, length: 30 },
    { name: 'footF', parent: 'shinF', x: 30, rotation: 90 },
  ],
  slots: [
    { name: 'upperArmB', bone: 'upperArmB', attachment: 'upperArm', color: 0xa0a8b0 },
    { name: 'foreArmB', bone: 'foreArmB', attachment: 'foreArm', color: 0xa0a8b0 },
    { name: 'thighB', bone: 'thighB', attachment: 'thigh', color: 0xa0a8b0 },
    { name: 'shinB', bone: 'shinB', attachment: 'shin', color: 0xa0a8b0 },
    { name: 'footB', bone: 'footB', attachment: 'foot', color: 0xa0a8b0 },
    { name: 'torso', bone: 'torso', attachment: 'torso' },
    { name: 'head', bone: 'head', attachment: 'head' },
    { name: 'thighF', bone: 'thighF', attachment: 'thigh' },
    { name: 'shinF', bone: 'shinF', attachment: 'shin' },
    { name: 'footF', bone: 'footF', attachment: 'foot' },
    { name: 'sword', bone: 'hand', attachment: 'sword' },
    { name: 'upperArmF', bone: 'upperArmF', attachment: 'upperArm' },
    { name: 'foreArmF', bone: 'foreArmF', attachment: 'foreArm' },
  ],
  skins: {
    default: {
      upperArmB: { upperArm: { x: 10 } },
      foreArmB: { foreArm: { x: 9 } },
      thighB: { thigh: { x: 14 } },
      shinB: { shin: { x: 14 } },
      footB: { foot: { x: 4, y: 3 } },
      torso: { torso: { y: -22 } },
      head: { head: { x: 2, y: -14 } },
      thighF: { thigh: { x: 14 } },
      shinF: { shin: { x: 14 } },
      footF: { foot: { x: 4, y: 3 } },
      sword: { sword: { x: 22, rotation: 90, pivotX: 0.15 } },
      upperArmF: { upperArm: { x: 10 } },
      foreArmF: { foreArm: { x: 9 } },
    },
  },
};

type Tracks = Record<string, AnimationKey[]>;

/** Keys for one channel: `[time, value]` pairs sharing one interpolation. */
const k = (pairs: ReadonlyArray<readonly [number, number]>, ease: AnimationKey[2] = 'sineInOut'): AnimationKey[] =>
  pairs.map(([t, v]) => [t, v, ease]);

const cycle = (duration: number, a: number, b: number): Array<readonly [number, number]> => [
  [0, a],
  [duration / 2, b],
  [duration, a],
];

const legs = (duration: number, swing: number, knee: number): Tracks => ({
  'thighF/rotation': k(cycle(duration, -90 + swing, -90 - swing)),
  'thighB/rotation': k(cycle(duration, -90 - swing, -90 + swing)),
  'shinF/rotation': k([
    [0, 5],
    [duration * 0.25, knee],
    [duration * 0.5, 10],
    [duration * 0.75, 5],
    [duration, 5],
  ]),
  'shinB/rotation': k([
    [0, 10],
    [duration * 0.25, 5],
    [duration * 0.5, 5],
    [duration * 0.75, knee],
    [duration, 10],
  ]),
  'upperArmF/rotation': k(cycle(duration, -100 - swing * 0.8, -100 + swing * 0.8)),
  'upperArmB/rotation': k(cycle(duration, -80 + swing * 0.8, -80 - swing * 0.8)),
  'hip/y': k([
    [0, -62],
    [duration * 0.25, -66],
    [duration * 0.5, -62],
    [duration * 0.75, -66],
    [duration, -62],
  ]),
});

const def = (name: string, definition: Omit<AnimationClipDefinition, 'name'>): AnimationClip => new AnimationClip({ name, ...definition });

const skeletalClips = (): Clips => ({
  idle: def('idle', {
    loop: true,
    duration: 1.6,
    tracks: {
      'hip/y': k(cycle(1.6, -62, -60)),
      'torso/rotation': k(cycle(1.6, 0, -2)),
      'upperArmF/rotation': k(cycle(1.6, -100, -104)),
      'head/rotation': k(cycle(1.6, 0, 2)),
    },
  }),
  walk: def('walk', {
    loop: true,
    duration: 0.8,
    tracks: legs(0.8, 28, 40),
    events: [
      { time: 0, name: 'step' },
      { time: 0.4, name: 'step' },
    ],
  }),
  run: def('run', {
    loop: true,
    duration: 0.56,
    tracks: { ...legs(0.56, 50, 85), 'torso/rotation': k(cycle(0.56, -12, -9)) },
    events: [
      { time: 0, name: 'step' },
      { time: 0.28, name: 'step' },
    ],
  }),
  jump: def('jump', {
    duration: 0.25,
    tracks: {
      'thighF/rotation': k([[0, -40]]),
      'shinF/rotation': k([[0, 70]]),
      'thighB/rotation': k([[0, -110]]),
      'shinB/rotation': k([[0, 30]]),
      'upperArmF/rotation': k([[0, 60]]),
      'upperArmB/rotation': k([[0, 120]]),
    },
  }),
  fall: def('fall', {
    loop: true,
    duration: 0.5,
    tracks: {
      'thighF/rotation': k(cycle(0.5, -70, -80)),
      'shinF/rotation': k(cycle(0.5, 20, 30)),
      'thighB/rotation': k(cycle(0.5, -105, -95)),
      'shinB/rotation': k([[0, 15]]),
      'upperArmF/rotation': k(cycle(0.5, 20, 40)),
      'upperArmB/rotation': k(cycle(0.5, 150, 130)),
    },
  }),
  land: def('land', {
    duration: 0.18,
    tracks: {
      'hip/y': k([
        [0, -48],
        [0.18, -62],
      ]),
      'thighF/rotation': k([[0, -40]]),
      'shinF/rotation': k([[0, 80]]),
      'thighB/rotation': k([[0, -130]]),
      'shinB/rotation': k([[0, 60]]),
    },
    events: [{ time: 0, name: 'landed' }],
  }),
  dash: def('dash', {
    duration: 0.26,
    tracks: {
      'torso/rotation': k([[0, -28]]),
      'hip/y': k([[0, -54]]),
      'thighF/rotation': k([[0, -40]]),
      'shinF/rotation': k([[0, 50]]),
      'thighB/rotation': k([[0, -160]]),
      'shinB/rotation': k([[0, 10]]),
      'upperArmF/rotation': k([[0, -170]]),
      'upperArmB/rotation': k([[0, -175]]),
    },
    events: [{ time: 0, name: 'dash' }],
  }),
  attack1: def('attack1', {
    duration: 0.42,
    tracks: {
      'upperArmF/rotation': k(
        [
          [0, -100],
          [0.1, 130],
          [0.18, -30],
          [0.42, -100],
        ],
        'quadOut',
      ),
      'foreArmF/rotation': k(
        [
          [0, -10],
          [0.1, 40],
          [0.18, -5],
          [0.42, -10],
        ],
        'quadOut',
      ),
      'torso/rotation': k([
        [0, 0],
        [0.1, 8],
        [0.18, -14],
        [0.42, 0],
      ]),
    },
    events: [{ time: 0.16, name: 'hit' }],
  }),
  attack2: def('attack2', {
    duration: 0.5,
    tracks: {
      'upperArmF/rotation': k(
        [
          [0, -30],
          [0.12, -150],
          [0.22, 100],
          [0.5, -100],
        ],
        'quadOut',
      ),
      'torso/rotation': k([
        [0, -14],
        [0.12, -18],
        [0.22, 10],
        [0.5, 0],
      ]),
      'hip/y': k([
        [0, -62],
        [0.12, -56],
        [0.22, -70],
        [0.5, -62],
      ]),
    },
    events: [{ time: 0.2, name: 'hit' }],
  }),
  stagger: def('stagger', {
    duration: 0.4,
    tracks: {
      'torso/rotation': k([
        [0, 18],
        [0.4, 0],
      ]),
      'head/rotation': k([
        [0, 25],
        [0.4, 0],
      ]),
      'upperArmF/rotation': k([
        [0, -150],
        [0.4, -100],
      ]),
    },
  }),
  death: def('death', {
    duration: 0.9,
    tracks: {
      'root/rotation': k(
        [
          [0, 0],
          [0.6, 82],
        ],
        'quadIn',
      ),
      'head/rotation': k([
        [0, 0],
        [0.9, 30],
      ]),
      'upperArmF/rotation': k([
        [0, -100],
        [0.6, 170],
      ]),
    },
    events: [{ time: 0.6, name: 'thud' }],
  }),
});

const frameClips = (sheet: Spritesheet): Clips => {
  const frames = (names: readonly string[], fps: number, loop = true): AnimationClip =>
    AnimationClip.frames(
      names.map(name => sheet.getFrame(`character_green_${name}`)),
      { fps, loop },
    );

  return {
    idle: frames(['idle'], 1),
    walk: AnimationClip.frames([sheet.getFrame('character_green_walk_a'), sheet.getFrame('character_green_walk_b')], {
      fps: 6,
      events: [
        { time: 0, name: 'step' },
        { time: 1 / 6, name: 'step' },
      ],
    }),
    run: frames(['walk_a', 'walk_b'], 10),
    jump: frames(['jump'], 1, false),
    fall: frames(['jump'], 1),
    land: frames(['duck'], 8, false),
    dash: frames(['duck'], 4, false),
    attack1: AnimationClip.frames(
      [sheet.getFrame('character_green_duck'), sheet.getFrame('character_green_front'), sheet.getFrame('character_green_idle')],
      {
        durations: [0.08, 0.16, 0.18],
        loop: false,
        events: [{ time: 0.1, name: 'hit' }],
      },
    ),
    attack2: AnimationClip.frames(
      [sheet.getFrame('character_green_jump'), sheet.getFrame('character_green_front'), sheet.getFrame('character_green_idle')],
      {
        durations: [0.1, 0.2, 0.2],
        loop: false,
        events: [{ time: 0.12, name: 'hit' }],
      },
    ),
    stagger: frames(['hit'], 2.5, false),
    death: AnimationClip.frames([sheet.getFrame('character_green_hit'), sheet.getFrame('character_green_duck')], {
      durations: [0.4, 0.5],
      loop: false,
    }),
  };
};

// ---------------------------------------------------------------------------

class ActionCharacterScene extends Scene {
  private readonly controls = new ActionMap({
    move: new AxisAction({ negative: Keyboard.A, positive: Keyboard.D }),
    walk: new ButtonAction(Keyboard.Shift),
    jump: new ButtonAction(Keyboard.Space),
    attack: new ButtonAction(Keyboard.J),
    dash: new ButtonAction(Keyboard.K),
    hurt: new ButtonAction(Keyboard.H),
    die: new ButtonAction(Keyboard.X),
    respawn: new ButtonAction(Keyboard.R),
    swap: new ButtonAction(Keyboard.Tab),
  });
  private readonly player = new Container();
  private readonly status = new Text('', { fillColor: new Color(230, 236, 242), fontSize: 18 });
  private readonly dummy = new Graphics();
  private readonly dust = new Graphics();
  private sheet!: Spritesheet;
  private character!: CharacterMovementComponent;
  private movement!: KinematicMovementComponent;
  private skeletal!: Skeleton;
  private sprite!: Sprite;
  private skeletalAnim!: AnimationController<HeroParameters, HeroState>;
  private spriteAnim!: AnimationController<HeroParameters, HeroState>;
  private useSkeleton = true;
  private facing = 1;
  private dashTime = 0;
  private dead = false;
  private dummyHits = 0;
  private dummyFlash = 0;
  private dummyKnock = 0;
  private readonly puffs: Array<{ x: number; y: number; age: number }> = [];

  override async load(): Promise<void> {
    const [texture, data] = await Promise.all([
      this.loader.load(assets.textures.platformerCharactersImage),
      this.loader.load(assets.atlases.platformerCharacters),
    ]);

    this.sheet = new Spritesheet(texture, data);
    this.track({ destroy: () => this.sheet.clear() });
  }

  override init(): void {
    const world = this.systems.add(new PhysicsWorld(), { order: SystemOrder.Physics });
    const level = new Graphics();

    level.fillColor = new Color(54, 66, 84);
    level.drawRectangle(0, 600, 1280, 120);
    level.drawRectangle(860, 440, 260, 24);
    level.fillColor = new Color(80, 96, 118);
    level.drawRectangle(0, 600, 1280, 6);
    level.drawRectangle(860, 440, 260, 6);

    for (const [x, y, w, h] of [
      [640, 660, 1280, 120],
      [990, 452, 260, 24],
      [-20, 360, 40, 720],
      [1300, 360, 40, 720],
    ] as const) {
      const solid = new Container().setPosition(x, y);

      solid.addComponent(new PhysicsBodyComponent(world, { type: 'static', colliders: [{ shape: new BoxShape(w, h) }] }));
      this.root.addChild(solid);
    }

    this.player.setPosition(300, 540);
    const physics = this.player.addComponent(
      new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CapsuleShape(0, -20, 0, 20, 18) }] }),
    );

    this.movement = this.player.addComponent(new KinematicMovementComponent(physics, { maxSpeed: 330 }));
    this.character = this.player.addComponent(new CharacterMovementComponent(this.movement, { gravity: 1800 }));

    // Look 1: a native skeleton. Look 2: a sprite. Same graph, same events.
    this.skeletal = new Skeleton(new SkeletonData(heroRig, { regions: paintParts() }));
    this.skeletal.setPosition(0, 38).setScale(1.7);
    this.sprite = new Sprite(this.sheet.texture).setAnchor(0.5, 1).setPosition(0, 40).setScale(0.75);
    this.sprite.setTextureFrame(this.sheet.getFrame('character_green_idle'));
    this.sprite.setAnchor(0.5, 1);
    this.sprite.visible = false;

    const parameters: HeroParameters = { speed: 0, vy: 0, grounded: true, dead: false };

    this.skeletalAnim = this.skeletal.animate<HeroParameters, HeroState>({
      parameters,
      states: heroStates(skeletalClips(), 0.12),
      transitions: heroTransitions,
    });
    this.spriteAnim = this.sprite.addComponent(
      new AnimationController<HeroParameters, HeroState>({
        parameters,
        states: heroStates(frameClips(this.sheet), 0),
        transitions: heroTransitions,
      }),
    );

    for (const anim of [this.skeletalAnim, this.spriteAnim]) {
      anim.onEvent.add(event => this.onEvent(event.name, anim));
    }

    this.player.addChild(this.skeletal, this.sprite);
    this.dummy.setPosition(820, 600);
    this.root.addChild(level, this.dummy, this.dust, this.player);
    this.ui.addChild(this.status);
    this.status.setPosition(24, 20);
    this.status.style.fontSize = 32;
    this.app.input.onPointerDown.add(this.go);
    this.inputs.attach(this.controls);
  }

  private destination: number | null = null;
  private readonly go = (_: unknown, x: number, y: number): void => {
    if (this.dead) {
      this.respawn();

      return;
    }

    if (y < 310 && this.character.grounded) {
      this.character.launch({ x: 0, y: -720 });
    } else if (Math.abs(x - this.dummy.x) < 95 && Math.abs(this.player.x - this.dummy.x) < 145) {
      this.trigger('attack');
    } else {
      this.destination = x;
    }
  };

  override unload(): void {
    this.app.input.onPointerDown.remove(this.go);
  }

  private get anim(): AnimationController<HeroParameters, HeroState> {
    return this.useSkeleton ? this.skeletalAnim : this.spriteAnim;
  }

  override fixedUpdate(): void {
    if (this.dead) {
      this.character.move(0);

      return;
    }

    if (this.controls.move.value || (this.destination !== null && Math.abs(this.destination - this.player.x) <= 10)) {
      this.destination = null;
    }

    const input =
      this.controls.move.value ||
      (this.destination !== null && Math.abs(this.destination - this.player.x) > 10 ? Math.sign(this.destination - this.player.x) : 0);
    const locked = this.anim.state() === 'attack1' || this.anim.state() === 'attack2' || this.anim.state() === 'stagger';

    if (this.dashTime > 0) {
      this.movement.maxSpeed = 900;
      this.character.move(this.facing);
    } else {
      this.movement.maxSpeed = this.controls.walk.active ? 150 : 330;
      this.character.move(locked && this.character.grounded ? input * 0.15 : input);
    }

    if (input !== 0 && !locked) {
      this.facing = Math.sign(input);
    }

    if (this.controls.jump.tick.pressed && this.character.grounded && !locked) {
      this.character.launch({ x: 0, y: -720 });
    }
  }

  override update(delta: number): void {
    const velocity = this.character.velocity;

    this.dashTime = Math.max(0, this.dashTime - delta);

    for (const anim of [this.skeletalAnim, this.spriteAnim]) {
      anim.set('speed', Math.abs(velocity.x)).set('vy', velocity.y).set('grounded', this.character.grounded).set('dead', this.dead);
    }

    if (this.controls.attack.pressed) {
      this.trigger('attack');
    }

    if (this.controls.dash.pressed && !this.dead) {
      this.trigger('dash');
    }

    if (this.controls.hurt.pressed && !this.dead) {
      this.trigger('hurt');
    }

    if (this.controls.die.pressed) {
      this.dead = true;
    }

    if (this.controls.respawn.pressed) {
      this.respawn();
    }

    if (this.controls.swap.pressed) {
      this.useSkeleton = !this.useSkeleton;
      this.skeletal.visible = this.useSkeleton;
      this.sprite.visible = !this.useSkeleton;
    }

    // Mirroring: one negative scale flips the whole rig, attachments included.
    this.skeletal.scale.x = 1.7 * this.facing;
    this.sprite.scale.x = 0.75 * this.facing;
    this.drawDummy(delta);
    this.drawDust(delta);
    this.status.text = `${this.useSkeleton ? 'Skeleton' : 'Frame sprite'}  ·  ${this.anim.state()}${this.dummyHits ? `  ·  ${this.dummyHits} hits` : ''}`;
  }

  /** Both looks receive every trigger, so swapping mid-action stays in sync. */
  private trigger(name: string): void {
    this.skeletalAnim.trigger(name);
    this.spriteAnim.trigger(name);
  }

  private onEvent(name: string, source: AnimationController<HeroParameters, HeroState>): void {
    if (source !== this.anim) {
      return;
    }

    const feet = { x: this.player.x, y: this.player.y + 38 };

    if (name === 'step' || name === 'landed') {
      this.puffs.push({ ...feet, age: 0 });
    } else if (name === 'dash') {
      this.dashTime = 0.22;
      this.puffs.push({ ...feet, age: 0 });
    } else if (name === 'hit' && Math.abs(this.player.x + this.facing * 60 - this.dummy.x) < 70 && Math.abs(this.player.y - 560) < 80) {
      // The hit lands on the animation's marker, at the frame the blade is out.
      this.dummyHits++;
      this.dummyFlash = 0.15;
      this.dummyKnock = 18 * this.facing;
    }
  }

  private respawn(): void {
    this.dead = false;
    this.player.setPosition(300, 520);

    for (const anim of [this.skeletalAnim, this.spriteAnim]) {
      anim.play('idle', { force: true });
    }
  }

  private drawDummy(delta: number): void {
    this.dummyFlash = Math.max(0, this.dummyFlash - delta);
    this.dummyKnock *= Math.exp(-delta * 10);
    this.dummy.clear();
    this.dummy.fillColor = new Color(110, 84, 60);
    this.dummy.drawRectangle(-6, -90, 12, 90);
    this.dummy.fillColor = this.dummyFlash > 0 ? new Color(255, 240, 200) : new Color(196, 160, 110);
    this.dummy.drawRoundedRectangle(-26 + this.dummyKnock, -110, 52, 64, 14);
  }

  private drawDust(delta: number): void {
    this.dust.clear();

    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const puff = this.puffs[i]!;

      puff.age += delta;

      if (puff.age > 0.35) {
        this.puffs.splice(i, 1);
        continue;
      }

      this.dust.fillColor = new Color(200, 205, 214, 0.5 * (1 - puff.age / 0.35));
      this.dust.drawEllipse(puff.x, puff.y, 10 + puff.age * 50, 4 + puff.age * 10);
    }
  }
}

const app = new Application({
  scenes: { ActionCharacterScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing(), tabIndex: 0 },
  clearColor: new Color(28, 36, 50),
});

await startExample(app, () => app.start(ActionCharacterScene));
