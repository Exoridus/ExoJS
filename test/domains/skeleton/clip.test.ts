import { Rectangle } from '@codexo/exojs/math';
import { Container, type Geometry, Sprite, Texture } from '@codexo/exojs/rendering';

import { ClipAttachment, Skeleton, SkeletonData, type SkeletonDefinition, SkeletonFormatError } from '../../../src/skeleton/index';
import { convertSpineSkeleton } from '../../../src/importers/spine/index';

const texture = new Texture();
const regions = { part: { texture, frame: new Rectangle(0, 0, 10, 10) } };
const square = [0, 0, 20, 0, 20, 20, 0, 20];

const rig = (clip: Record<string, unknown> = { type: 'clip', vertices: square, end: 'mid' }): SkeletonDefinition => ({
  bones: [{ name: 'root' }, { name: 'door', parent: 'root', x: 50 }],
  slots: [
    { name: 'back', bone: 'root', attachment: 'part' },
    { name: 'portal', bone: 'door', attachment: 'portal' },
    { name: 'mid', bone: 'root', attachment: 'part' },
    { name: 'mesh', bone: 'root', attachment: 'part' },
    { name: 'front', bone: 'root', attachment: 'part' },
  ],
  skins: {
    default: {
      back: { part: {} },
      portal: { portal: clip as never, inner: { type: 'clip', vertices: [0, 0, 5, 0, 0, 5] } },
      mid: { part: {} },
      mesh: { part: { type: 'mesh', region: 'part', vertices: [0, 0, 10, 0, 0, 10], uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2] } },
      front: { part: {} },
    },
  },
});

const drawableOf = (skeleton: Skeleton, slot: string): Sprite | Container => {
  const index = skeleton.slot(slot).index;
  const all = [...skeleton.children, ...skeleton.children.flatMap(child => (child instanceof Container ? [...child.children] : []))];

  return all
    .filter(node => node instanceof Sprite || 'vertices' in node)
    .find(node => (node as Sprite).zIndex === skeleton.slot(slot).order && index >= 0) as Sprite;
};

const clipNodes = (skeleton: Skeleton): Container[] =>
  skeleton.children.filter((child): child is Container => child instanceof Container && child.clip);

describe('clip attachments', () => {
  test('a static clip keeps its stencil geometry version and a moved bone rewrites it', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));

    skeleton.updatePose();

    const shape = clipNodes(skeleton)[0]!.clipShape as Geometry;
    const version = shape.version;

    skeleton.updatePose();
    expect(shape.version).toBe(version);

    skeleton.bone('door').x = 60;
    skeleton.updatePose();
    expect(shape.version).toBeGreaterThan(version);
    expect(Array.from(shape.vertexData as Float32Array).slice(0, 2)).toEqual([60, 0]);
    skeleton.destroy();
  });

  test('clip the slots drawn after the clip slot through its end slot, with a skeleton-space stencil shape', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));
    const [clip] = clipNodes(skeleton);

    expect(clip).toBeDefined();
    expect(clip!.zIndex).toBe(1);
    expect(drawableOf(skeleton, 'mid').parent).toBe(clip);
    expect(drawableOf(skeleton, 'back').parent).toBe(skeleton);
    expect(drawableOf(skeleton, 'front').parent).toBe(skeleton);
    expect(Array.from((clip!.clipShape as Geometry).vertexData as Float32Array)).toEqual([50, 0, 70, 0, 70, 20, 50, 20]);

    skeleton.bone('door').y = 5;
    skeleton.updatePose();
    expect(Array.from((clip!.clipShape as Geometry).vertexData as Float32Array)).toEqual([50, 5, 70, 5, 70, 25, 50, 25]);
    skeleton.destroy();
  });

  test('follow draw order, slot visibility and attachment changes', () => {
    const skeleton = new Skeleton(new SkeletonData(rig(), { regions }));
    const [clip] = clipNodes(skeleton);
    const front = skeleton.slot('front');

    // Moving the front slot between the clip and its end slot clips it too.
    front.order = 1.5;
    skeleton.updatePose();
    expect(drawableOf(skeleton, 'front').parent).toBe(clip);

    front.order = 4;
    skeleton.slot('portal').setAttachment(null);
    skeleton.updatePose();
    expect(clip!.visible).toBe(false);
    expect(drawableOf(skeleton, 'mid').parent).toBe(skeleton);

    skeleton.slot('portal').setAttachment('portal');
    skeleton.updatePose();
    expect(clip!.visible).toBe(true);
    expect(drawableOf(skeleton, 'mid').parent).toBe(clip);
    skeleton.destroy();
  });

  test('without an end slot clip every later slot, meshes included', () => {
    const skeleton = new Skeleton(new SkeletonData(rig({ type: 'clip', vertices: square }), { regions }));
    const [clip] = clipNodes(skeleton);

    for (const slot of ['mid', 'mesh', 'front']) {
      expect(drawableOf(skeleton, slot).parent).toBe(clip);
    }

    skeleton.destroy();
  });

  test('a clip met while another is active is ignored, also after the outer clip ends', () => {
    const definition = rig();
    const skeleton = new Skeleton(
      new SkeletonData(
        {
          ...definition,
          slots: [
            ...definition.slots!.slice(0, 2),
            { name: 'nested', bone: 'root', attachment: 'inner' },
            ...definition.slots!.slice(2),
            { name: 'last', bone: 'root', attachment: 'part' },
          ],
          skins: {
            default: {
              ...definition.skins!.default!,
              nested: { inner: { type: 'clip', vertices: [0, 0, 5, 0, 0, 5], end: 'last' } },
              last: { part: {} },
            },
          },
        },
        { regions },
      ),
    );
    const clips = clipNodes(skeleton);

    // The portal clip ends at "mid"; the nested clip started inside it and never activates.
    expect(clips).toHaveLength(1);
    expect(drawableOf(skeleton, 'mid').parent).toBe(clips[0]);
    expect(drawableOf(skeleton, 'front').parent).toBe(skeleton);
    expect(drawableOf(skeleton, 'last').parent).toBe(skeleton);
    skeleton.destroy();
  });

  test('a clip whose end slot is drawn before it clips through the last slot', () => {
    const skeleton = new Skeleton(new SkeletonData(rig({ type: 'clip', vertices: square, end: 'back' }), { regions }));
    const [clip] = clipNodes(skeleton);

    expect(drawableOf(skeleton, 'back').parent).toBe(skeleton);

    for (const slot of ['mid', 'mesh', 'front']) {
      expect(drawableOf(skeleton, slot).parent).toBe(clip);
    }

    skeleton.destroy();
  });

  test('rejects malformed clips', () => {
    expect(() => new SkeletonData(rig({ type: 'clip', vertices: [0, 0, 1, 1] }), { regions })).toThrow(SkeletonFormatError);
    expect(() => new SkeletonData(rig({ type: 'clip', vertices: square, end: 'nowhere' }), { regions })).toThrow(/unknown slot "nowhere"/);
    expect(() => new SkeletonData(rig({ type: 'clip', vertices: [0, 0, 10, 0, 20, 0] }), { regions })).toThrow(/must enclose an area/);
    expect(() => new ClipAttachment('bad', Float64Array.from(square), -2)).toThrow(/slot index or -1/);
    expect(() => new ClipAttachment('flat', Float64Array.from([0, 0, 10, 10, 20, 20]))).toThrow(/without area/);
  });
});

describe('Spine clipping attachments', () => {
  const spine = (vertices: number[], vertexCount: number): unknown => ({
    skeleton: { spine: '4.2.40' },
    bones: [{ name: 'root' }, { name: 'door', parent: 'root', x: 10 }],
    slots: [
      { name: 'portal', bone: 'door', attachment: 'clipping' },
      { name: 'head', bone: 'root' },
    ],
    skins: [{ name: 'default', attachments: { portal: { clipping: { type: 'clipping', end: 'head', vertexCount, vertices } } } }],
  });

  test('convert to native clips in y-down space', () => {
    const { definition, warnings } = convertSpineSkeleton(spine([0, 0, 10, 0, 10, 10], 3));

    expect(definition.skins!.default!.portal!.clipping).toEqual({ type: 'clip', vertices: [0, 0, 10, 0, 10, -10], end: 'head' });
    expect(warnings.filter(warning => warning.includes('clipping'))).toEqual([]);
  });

  test('drops a clipping polygon with fewer than three vertices', () => {
    const { definition, warnings } = convertSpineSkeleton(spine([], 0));

    expect(definition.skins!.default!.portal!.clipping).toBeUndefined();
    expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining('encloses no area')]));
  });

  test('a weighted clipping polygon keeps its setup shape on the slot bone', () => {
    const { definition, warnings } = convertSpineSkeleton(spine([1, 1, 10, 0, 1, 1, 1, 20, 0, 1, 1, 1, 20, 10, 1], 3));

    // Bound to the door bone at x 10: setup positions (20, 0), (30, 0), (30, -10) on the door slot bone.
    expect(
      (definition.skins!.default!.portal!.clipping as { vertices: number[] }).vertices.map(value => Math.round(value * 1e9) / 1e9 + 0),
    ).toEqual([10, 0, 20, 0, 20, -10]);
    expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining('weighted polygon')]));
  });
});
