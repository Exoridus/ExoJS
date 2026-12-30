import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { AnimationClip, AnimationController, type AnimationKey } from '@codexo/exojs/animation';
import { ActionMap, ButtonAction, Keyboard } from '@codexo/exojs/input';
import { Rectangle } from '@codexo/exojs/math';
import { Graphics, ScaleModes, Text, Texture } from '@codexo/exojs/rendering';
import {
  type MeshAttachmentDefinition,
  type RegionAttachmentDefinition,
  Skeleton,
  SkeletonData,
  type SkeletonDefinition,
} from '@codexo/exojs/skeleton';
import { startExample } from '@examples/runtime';

// Compare rigid cutout parts and a weighted mesh driven by the same clip.

const BONES = 6;
const BONE_LENGTH = 70;
const LENGTH = BONES * BONE_LENGTH;
const HEIGHT = 96;
const COLUMNS = 36;

const paintBody = (): Texture => {
  const canvas = document.createElement('canvas');

  canvas.width = LENGTH;
  canvas.height = HEIGHT;

  const c = canvas.getContext('2d')!;
  const body = c.createLinearGradient(0, 0, 0, HEIGHT);

  body.addColorStop(0, '#2f9e8f');
  body.addColorStop(0.5, '#7fe0c4');
  body.addColorStop(1, '#1f6f68');
  c.fillStyle = body;
  c.beginPath();
  c.moveTo(0, HEIGHT / 2);
  c.quadraticCurveTo(LENGTH * 0.2, 4, LENGTH * 0.8, 10);
  c.quadraticCurveTo(LENGTH, HEIGHT * 0.2, LENGTH - 4, HEIGHT / 2);
  c.quadraticCurveTo(LENGTH, HEIGHT * 0.8, LENGTH * 0.8, HEIGHT - 10);
  c.quadraticCurveTo(LENGTH * 0.2, HEIGHT - 4, 0, HEIGHT / 2);
  c.fill();

  // Stripes and scales make any stretching or tearing easy to see.
  c.strokeStyle = 'rgba(10,40,40,0.55)';
  c.lineWidth = 3;

  for (let x = 24; x < LENGTH - 20; x += 22) {
    c.beginPath();
    c.moveTo(x, 14);
    c.quadraticCurveTo(x + 8, HEIGHT / 2, x, HEIGHT - 14);
    c.stroke();
  }

  c.fillStyle = 'rgba(255,255,255,0.5)';

  for (let x = 30; x < LENGTH - 40; x += 22) {
    c.beginPath();
    c.arc(x + 11, HEIGHT * 0.32, 3, 0, Math.PI * 2);
    c.fill();
  }

  c.fillStyle = '#ffffff';
  c.beginPath();
  c.arc(LENGTH - 46, HEIGHT * 0.38, 10, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#10232a';
  c.beginPath();
  c.arc(LENGTH - 43, HEIGHT * 0.38, 5, 0, Math.PI * 2);
  c.fill();

  return new Texture(canvas, { scaleMode: ScaleModes.Linear, generateMipMap: false });
};

/** A strip mesh over the whole image, weighted to the nearest two bones with a smooth falloff. */
const bodyMesh = (): MeshAttachmentDefinition => {
  const vertices: number[] = [];
  const uvs: number[] = [];
  const triangles: number[] = [];
  const weights: Array<Array<[string, number]>> = [];
  const rows = [0, 0.5, 1];

  for (let column = 0; column <= COLUMNS; column++) {
    const u = column / COLUMNS;
    const x = u * LENGTH;
    // Distance along the chain in bone units, centred on each bone's middle.
    const along = Math.min(BONES - 1, Math.max(0, x / BONE_LENGTH - 0.5));
    const first = Math.floor(along);
    const blend = along - first;
    const smooth = blend * blend * (3 - 2 * blend);

    for (const v of rows) {
      vertices.push(x, (v - 0.5) * HEIGHT);
      uvs.push(u, v);
      weights.push(
        first + 1 < BONES && smooth > 0
          ? [
              [`b${first}`, 1 - smooth],
              [`b${first + 1}`, smooth],
            ]
          : [[`b${first}`, 1]],
      );
    }
  }

  for (let column = 0; column < COLUMNS; column++) {
    for (let row = 0; row < rows.length - 1; row++) {
      const a = column * rows.length + row;
      const b = a + rows.length;

      triangles.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }

  return { type: 'mesh', region: 'body', vertices, uvs, triangles, weights };
};

const buildRig = (): SkeletonDefinition => {
  const bones: Array<SkeletonDefinition['bones'][number]> = [{ name: 'root' }];
  const slots: Array<NonNullable<SkeletonDefinition['slots']>[number]> = [{ name: 'body', bone: 'b0', attachment: 'body' }];
  const rigid: Record<string, Record<string, RegionAttachmentDefinition>> = {};

  for (let i = 0; i < BONES; i++) {
    bones.push({ name: `b${i}`, parent: i === 0 ? 'root' : `b${i - 1}`, x: i === 0 ? 0 : BONE_LENGTH, length: BONE_LENGTH });
    slots.push({ name: `slice${i}`, bone: `b${i}` });
    rigid[`slice${i}`] = { [`slice${i}`]: { region: `slice${i}`, pivotX: 0, x: 0 } };
  }

  return {
    name: 'eel',
    bones,
    slots,
    skins: {
      default: { body: { body: bodyMesh() } },
      rigid,
    },
  };
};

/** A travelling wave: every bone swings with a phase delay, heavier toward the tail. */
const swim = (amplitude: number): AnimationClip => {
  const period = 1.6;
  const tracks: Record<string, AnimationKey[]> = {};

  for (let i = 0; i < BONES; i++) {
    const phase = (i / BONES) * Math.PI * 2;
    const swing = amplitude * (i === 0 ? 0.5 : 1);

    tracks[`b${i}/rotation`] = Array.from({ length: 9 }, (_, step): AnimationKey => {
      const t = (step / 8) * period;

      return [t, Math.sin((t / period) * Math.PI * 2 - phase) * swing, 'linear'];
    });
  }

  return new AnimationClip({ name: 'swim', loop: true, duration: period, tracks });
};

class DeformationScene extends Scene {
  private readonly wire = new Graphics();
  private readonly label = new Text('', { fillColor: new Color(225, 235, 240), fontSize: 18 });
  private rigid!: Skeleton;
  private smooth!: Skeleton;
  private readonly actions = new ActionMap({
    wire: new ButtonAction(Keyboard.W),
    calm: new ButtonAction(Keyboard.One),
    swim: new ButtonAction(Keyboard.Two),
    thrash: new ButtonAction(Keyboard.Three),
  });
  private showWire = true;
  private amplitude = 16;

  override init(): void {
    const texture = paintBody();
    const regions: Record<string, { texture: Texture; frame: Rectangle | null }> = { body: { texture, frame: null } };

    for (let i = 0; i < BONES; i++) {
      regions[`slice${i}`] = { texture, frame: new Rectangle(i * BONE_LENGTH, 0, BONE_LENGTH, HEIGHT) };
    }

    const rig = new SkeletonData(buildRig(), { regions });

    this.rigid = new Skeleton(rig, { skin: 'rigid' }).setPosition(420, 210);
    this.smooth = new Skeleton(rig).setPosition(420, 500);

    // The rigid look shows the slices and hides the mesh; the default shows the mesh only.
    this.rigid.slot('body').setAttachment(null);

    for (let i = 0; i < BONES; i++) {
      this.rigid.slot(`slice${i}`).setAttachment(`slice${i}`);
    }

    this.restart();
    this.root.addChild(this.rigid, this.smooth, this.wire);
    this.ui.addChild(this.label);
    this.label.setPosition(36, 180);
    this.label.style.fontSize = 32;
    this.label.text = 'Rigid';
    this.ui.addChild(new Text('Weighted', { fillColor: Color.white, fontSize: 32 }).setPosition(36, 470));
    this.app.input.onPointerTap.add(this.compare);
    this.inputs.attach(this.actions);
  }

  override update(): void {
    if (this.actions.wire.pressed) {
      this.showWire = !this.showWire;
    }

    for (const [action, amplitude] of [
      [this.actions.calm, 9],
      [this.actions.swim, 16],
      [this.actions.thrash, 26],
    ] as const) {
      if (action.pressed) {
        this.amplitude = amplitude;
        this.restart();
      }
    }

    this.wire.clear();

    if (this.showWire) {
      const mesh = this.smooth.children.find(child => 'vertices' in child && 'indices' in child) as unknown as
        | { vertices: Float32Array; indices: Uint16Array }
        | undefined;

      if (mesh) {
        this.wire.lineColor = new Color(255, 255, 255, 0.35);
        this.wire.lineWidth = 1;

        const { vertices, indices } = mesh;

        for (let i = 0; i < indices.length; i += 3) {
          const a = indices[i]! * 2;
          const b = indices[i + 1]! * 2;
          const c = indices[i + 2]! * 2;

          this.wire.drawPolygon(
            [vertices[a]!, vertices[a + 1]!, vertices[b]!, vertices[b + 1]!, vertices[c]!, vertices[c + 1]!].map(
              (value, index) => value + (index % 2 === 0 ? this.smooth.x : this.smooth.y),
            ),
          );
        }
      }

      this.wire.fillColor = new Color(255, 196, 80);

      for (const skeleton of [this.rigid, this.smooth]) {
        for (const bone of skeleton.bones.slice(1)) {
          const at = skeleton.skeletonToGlobal(bone.skeletonX, bone.skeletonY, { x: 0, y: 0 });

          this.wire.drawCircle(at.x, at.y, 4);
        }
      }

      this.wire.fillColor = new Color(0, 0, 0, 0);
    }
  }

  private readonly compare = (_: unknown, _x: number, y: number): void => {
    if (y < 360) {
      this.amplitude = this.amplitude === 26 ? 9 : 26;
      this.restart();
    } else {
      this.showWire = !this.showWire;
    }
  };

  override unload(): void {
    this.app.input.onPointerTap.remove(this.compare);
  }

  private restart(): void {
    const clip = swim(this.amplitude);

    for (const skeleton of [this.rigid, this.smooth]) {
      skeleton.getComponent(AnimationController)?.destroy();
      skeleton.animate({ states: { swim: clip } });
    }
  }
}

const app = new Application({
  scenes: { DeformationScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(16, 34, 44),
});

await startExample(app, () => app.start(DeformationScene));
