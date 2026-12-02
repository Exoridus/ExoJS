import {
  ActionMap,
  AnimationClip,
  type AnimationController,
  type AnimationKey,
  type AnimationParameters,
  Application,
  ButtonAction,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  ScaleModes,
  Scene,
  type Seconds,
  Text,
  Texture,
} from '@codexo/exojs';
import { type MeshAttachmentDefinition, Skeleton, SkeletonData, type SkeletonDefinition } from '@codexo/exojs/skeleton';
import { startExample } from '@examples/runtime';

// Mesh shapes (blend shapes): named vertex offsets that a slot weights per
// pose. The body is one weighted mesh with "breathe" and "squash" shapes; a
// negative squash weight stretches it mid-jump. The face is a rigid mesh with
// "blink", "smile" and "surprise". Expressions cross-fade on their own layer,
// the blink is written procedurally in onPose, and every pose recomputes the
// meshes from their setup geometry, so the shapes never accumulate.
//
// 1 idle, 2 hop, Q/E change the expression, W toggles the wireframe.
// Without input the slime cycles through all of it on its own.

const BODY = 256;
const FACE_W = 184;
const FACE_H = 104;

const paintBody = (): Texture => {
  const canvas = document.createElement('canvas');

  canvas.width = BODY;
  canvas.height = BODY;

  const c = canvas.getContext('2d')!;
  const fill = c.createRadialGradient(BODY * 0.38, BODY * 0.3, 10, BODY / 2, BODY * 0.55, BODY * 0.6);

  fill.addColorStop(0, '#c8ffb0');
  fill.addColorStop(0.55, '#5fd16a');
  fill.addColorStop(1, '#1e7a45');
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(8, BODY - 6);
  c.bezierCurveTo(-4, BODY * 0.35, BODY * 0.22, 6, BODY / 2, 6);
  c.bezierCurveTo(BODY * 0.78, 6, BODY + 4, BODY * 0.35, BODY - 8, BODY - 6);
  c.closePath();
  c.fill();

  // Spots make stretching visible.
  c.fillStyle = 'rgba(20, 90, 50, 0.35)';

  for (const [x, y, r] of [
    [70, 170, 14],
    [190, 150, 11],
    [150, 210, 9],
    [96, 96, 7],
    [200, 205, 6],
  ] as const) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }

  c.fillStyle = 'rgba(255, 255, 255, 0.45)';
  c.beginPath();
  c.ellipse(BODY * 0.33, BODY * 0.22, 26, 12, -0.5, 0, Math.PI * 2);
  c.fill();

  return new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });
};

const EYES = [
  [FACE_W * 0.28, FACE_H * 0.38],
  [FACE_W * 0.72, FACE_H * 0.38],
] as const;
const MOUTH = [FACE_W / 2, FACE_H * 0.78] as const;

const paintFace = (): Texture => {
  const canvas = document.createElement('canvas');

  canvas.width = FACE_W;
  canvas.height = FACE_H;

  const c = canvas.getContext('2d')!;

  for (const [x, y] of EYES) {
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.ellipse(x, y, 21, 24, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#16212b';
    c.beginPath();
    c.arc(x + 4, y + 3, 11, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(x + 8, y - 2, 4, 0, Math.PI * 2);
    c.fill();
  }

  // A closed mouth: a dark slit with a tongue the "surprise" shape opens up.
  c.fillStyle = '#3a0f1c';
  c.beginPath();
  c.ellipse(MOUTH[0], MOUTH[1], 24, 5, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#e0607a';
  c.beginPath();
  c.ellipse(MOUTH[0], MOUTH[1] + 2.5, 11, 2.5, 0, 0, Math.PI * 2);
  c.fill();

  return new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });
};

/** A regular grid over a texture, with `x, y` from `place`. */
const grid = (columns: number, rows: number, place: (u: number, v: number) => [number, number]) => {
  const vertices: number[] = [];
  const uvs: number[] = [];
  const triangles: number[] = [];

  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column <= columns; column++) {
      const [x, y] = place(column / columns, row / rows);

      vertices.push(x, y);
      uvs.push(column / columns, row / rows);
    }
  }

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const a = row * (columns + 1) + column;
      const b = a + columns + 1;

      triangles.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  return { vertices, uvs, triangles };
};

/** Offsets for every vertex, from a function of its setup position. */
const offsets = (vertices: readonly number[], at: (x: number, y: number) => [number, number]): number[] =>
  vertices.flatMap((_, i) => (i % 2 === 0 ? at(vertices[i]!, vertices[i + 1]!) : []));

const bodyMesh = (): MeshAttachmentDefinition => {
  // Skeleton space: the body stands on the origin, 256 px tall.
  const { vertices, uvs, triangles } = grid(10, 10, (u, v) => [(u - 0.5) * BODY, (v - 1) * BODY]);
  const weights = Array.from({ length: vertices.length / 2 }, (_, i): Array<[string, number]> => {
    const top = Math.min(1, Math.max(0, (-vertices[i * 2 + 1]! / BODY - 0.35) / 0.4));

    return [
      ['body', 1 - top],
      ['head', top],
    ];
  });

  return {
    type: 'mesh',
    region: 'body',
    vertices,
    uvs,
    triangles,
    weights,
    shapes: {
      // Swell outward from the belly.
      breathe: offsets(vertices, (x, y) => [x * 0.07, (y + BODY * 0.45) * 0.05]),
      // Flatten toward the ground and bulge the middle; weight -0.5 stretches instead.
      squash: offsets(vertices, (x, y) => {
        const height = -y / BODY;

        return [x * 0.45 * Math.sin(Math.PI * Math.min(1, height + 0.15)), -y * 0.32];
      }),
    },
  };
};

const faceMesh = (): MeshAttachmentDefinition => {
  // Rigid on the head bone, centred on it.
  const { vertices, uvs, triangles } = grid(23, 13, (u, v) => [(u - 0.5) * FACE_W, (v - 0.5) * FACE_H]);
  const local = (point: readonly [number, number]): [number, number] => [point[0] - FACE_W / 2, point[1] - FACE_H / 2];
  const eyes = EYES.map(local);
  const mouth = local(MOUTH);
  const near = (x: number, y: number, cx: number, cy: number, rx: number, ry: number): number =>
    Math.max(0, 1 - Math.hypot((x - cx) / rx, (y - cy) / ry));

  return {
    type: 'mesh',
    region: 'face',
    vertices,
    uvs,
    triangles,
    shapes: {
      // Squeeze each eye onto its centre line.
      blink: offsets(vertices, (x, y) => {
        const eye = eyes.reduce((best, e) => (Math.abs(x - e[0]) < Math.abs(x - best[0]) ? e : best));

        return [0, (eye[1] + 6 - y) * 0.94 * Math.min(1, near(x, y, eye[0], eye[1], 32, 32) * 1.8)];
      }),
      // Lift the mouth corners.
      smile: offsets(vertices, (x, y) => {
        const along = (x - mouth[0]) / 26;

        return [0, -16 * along * along * Math.min(1, near(x, y, mouth[0], mouth[1], 44, 18) * 1.6)];
      }),
      // Widen the eyes and drop the jaw.
      surprise: offsets(vertices, (x, y) => {
        const eye = eyes.reduce((best, e) => (Math.abs(x - e[0]) < Math.abs(x - best[0]) ? e : best));
        const open = near(x, y, eye[0], eye[1], 36, 36);
        const jaw = Math.min(1, near(x, y, mouth[0], mouth[1], 40, 22) * 1.5);

        return [(x - eye[0]) * 0.3 * open - (x - mouth[0]) * 0.25 * jaw, (y - eye[1]) * 0.3 * open + (y - mouth[1]) * 1.8 * jaw];
      }),
    },
  };
};

const RIG: SkeletonDefinition = {
  name: 'slime',
  bones: [{ name: 'root' }, { name: 'body', parent: 'root' }, { name: 'head', parent: 'body', y: -150 }],
  slots: [
    { name: 'body', bone: 'root', attachment: 'body' },
    { name: 'face', bone: 'head', attachment: 'face' },
  ],
  skins: { default: { body: { body: bodyMesh() }, face: { face: faceMesh() } } },
};

const keys = (...values: Array<[number, number, AnimationKey[2]?]>): AnimationKey[] =>
  values.map(([t, v, ease]) => [t, v, ease ?? 'sineInOut']);

const clips = {
  idle: new AnimationClip({
    name: 'idle',
    loop: true,
    duration: 2.4,
    tracks: {
      'body/shape:breathe': keys([0, 0], [1.2, 1], [2.4, 0]),
      'head/rotation': keys([0, -3], [1.2, 3], [2.4, -3]),
      'head/y': keys([0, -150], [1.2, -158], [2.4, -150]),
    },
  }),
  hop: new AnimationClip({
    name: 'hop',
    duration: 1.1,
    tracks: {
      // Anticipate, stretch on take-off, squash on landing, settle.
      'body/shape:squash': keys([0, 0], [0.18, 0.8], [0.32, -0.5], [0.62, -0.2], [0.78, 1], [0.95, -0.15], [1.1, 0]),
      'root/y': keys([0, 0], [0.18, 0], [0.47, -150, 'sineOut'], [0.78, 0, 'sineIn'], [1.1, 0]),
      'head/y': keys([0, -150], [0.18, -112], [0.32, -186], [0.78, -110], [1.1, -150]),
    },
  }),
  neutral: new AnimationClip({ name: 'neutral', duration: 1, tracks: { 'face/shape:smile': [[0, 0]] } }),
  happy: new AnimationClip({ name: 'happy', duration: 1, tracks: { 'face/shape:smile': [[0, 1]] } }),
  surprised: new AnimationClip({
    name: 'surprised',
    duration: 1,
    tracks: { 'face/shape:surprise': [[0, 1]], 'face/shape:smile': [[0, -0.4]] },
  }),
};

const EXPRESSIONS = ['neutral', 'happy', 'surprised'] as const;

class MeshShapesScene extends Scene {
  private readonly wire = new Graphics();
  private readonly label = new Text('', { fillColor: new Color(225, 238, 230), fontSize: 18 });
  private slime!: Skeleton;
  private anim!: AnimationController<AnimationParameters, 'idle' | 'hop' | (typeof EXPRESSIONS)[number]>;
  private readonly actions = new ActionMap({
    idle: new ButtonAction(Keyboard.One),
    hop: new ButtonAction(Keyboard.Two),
    previous: new ButtonAction(Keyboard.Q),
    next: new ButtonAction(Keyboard.E),
    wire: new ButtonAction(Keyboard.W),
  });
  private expression = 1;
  private showWire = false;
  private time = 0;
  private lastInput = -10;

  override init(): void {
    const rig = new SkeletonData(RIG, {
      regions: { body: { texture: paintBody(), frame: null }, face: { texture: paintFace(), frame: null } },
    });

    this.slime = new Skeleton(rig).setPosition(640, 560);
    this.anim = this.slime.animate({
      states: { idle: clips.idle, hop: { clip: clips.hop, next: 'idle' } },
      layers: { face: { states: { neutral: clips.neutral, happy: clips.happy, surprised: clips.surprised }, initial: 'happy' } },
      fade: 0.25,
    });

    // Procedural blink: a short close-open every few seconds, on top of whatever the face layer shows.
    this.slime.onPose.add(skeleton => {
      const phase = this.time % 3.7;

      skeleton.slot('face').setShapeWeight('blink', phase < 0.16 ? Math.sin((phase / 0.16) * Math.PI) : 0);
    });

    const ground = new Graphics();

    ground.fillColor = new Color(26, 48, 40);
    ground.drawRectangle(0, 560, 1280, 160);
    ground.fillColor = new Color(44, 78, 62);
    ground.drawRectangle(0, 556, 1280, 6);

    this.root.addChild(ground, this.slime, this.wire);
    this.ui.addChild(this.label);
    this.label.setPosition(24, 20);
    this.inputs.attach(this.actions);
  }

  override update(delta: Seconds): void {
    const anim = this.anim;
    const actions = this.actions;

    this.time += delta;

    if (actions.wire.pressed) {
      this.showWire = !this.showWire;
    }

    if (actions.idle.pressed || actions.hop.pressed || actions.previous.pressed || actions.next.pressed) {
      this.lastInput = this.time;
    }

    if (actions.hop.pressed) {
      anim.play('hop', { restart: true, fade: 0.08 });
    } else if (actions.idle.pressed) {
      anim.play('idle');
    }

    if (actions.previous.pressed || actions.next.pressed) {
      this.setExpression(this.expression + (actions.next.pressed ? 1 : EXPRESSIONS.length - 1));
    }

    // Demo cycle while nobody is pressing keys: hop every 3 s, change expression every 2 s.
    if (this.time - this.lastInput > 6) {
      const tick = Math.floor(this.time * 10);

      if (tick % 30 === 0 && tick !== Math.floor((this.time - delta) * 10)) {
        anim.play('hop', { restart: true, fade: 0.08 });
      }

      if (tick % 20 === 10 && tick !== Math.floor((this.time - delta) * 10)) {
        this.setExpression(this.expression + 1);
      }
    }

    this.drawWire();

    const face = this.slime.slot('face');
    const body = this.slime.slot('body');

    this.label.text =
      `Mesh shapes - body: breathe ${body.shapeWeight('breathe').toFixed(2)}, squash ${body.shapeWeight('squash').toFixed(2)}   ` +
      `face: smile ${face.shapeWeight('smile').toFixed(2)}, surprise ${face.shapeWeight('surprise').toFixed(2)}, blink ${face.shapeWeight('blink').toFixed(2)}\n` +
      `1 idle, 2 hop, Q/E expression (${EXPRESSIONS[this.expression]}), W wireframe`;
  }

  private setExpression(index: number): void {
    this.expression = index % EXPRESSIONS.length;
    this.anim.play(EXPRESSIONS[this.expression]!);
  }

  private drawWire(): void {
    this.wire.clear();

    if (!this.showWire) {
      return;
    }

    this.wire.lineColor = new Color(255, 255, 255, 0.35);
    this.wire.lineWidth = 1;
    this.wire.fillColor = new Color(0, 0, 0, 0);

    for (const child of this.slime.children) {
      if (!('vertices' in child && 'indices' in child)) {
        continue;
      }

      const { vertices, indices } = child as unknown as { vertices: Float32Array; indices: Uint16Array };

      for (let i = 0; i < indices.length; i += 3) {
        const points: number[] = [];

        for (let k = 0; k < 3; k++) {
          const at = this.slime.skeletonToGlobal(vertices[indices[i + k]! * 2]!, vertices[indices[i + k]! * 2 + 1]!, { x: 0, y: 0 });

          points.push(at.x, at.y);
        }

        this.wire.drawPolygon(points);
      }
    }
  }
}

const app = new Application({
  scenes: { MeshShapesScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(14, 30, 26),
});

await startExample(app, () => app.start(MeshShapesScene));
