import { AnimationClip, AnimationPose, Rectangle, Texture } from '@codexo/exojs';

import { Skeleton, SkeletonData } from '../src/index';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '../src/spine';

// Hand-written fixtures in the documented export format; no Spine example assets.
const spine42 = {
  skeleton: { hash: 'fixture', spine: '4.2.31', x: -50, y: 0, width: 100, height: 200 },
  bones: [
    { name: 'root' },
    { name: 'hip', parent: 'root', y: 60 },
    { name: 'arm', parent: 'hip', x: 10, y: 40, rotation: 90, length: 30 },
    { name: 'hand', parent: 'arm', x: 30, length: 10 },
    { name: 'tip', parent: 'root', x: 40, y: 80 },
    { name: 'tail', parent: 'hip', x: -20, shearX: 5, inherit: 'noScale' },
  ],
  slots: [
    { name: 'body', bone: 'hip', attachment: 'body', color: 'ff8040cc' },
    { name: 'arm', bone: 'arm', attachment: 'arm' },
    { name: 'skin', bone: 'hip', attachment: 'skin', blend: 'additive' },
    { name: 'hit', bone: 'hip', attachment: 'hit' },
  ],
  ik: [{ name: 'reach', bones: ['arm', 'hand'], target: 'tip', bendPositive: false, mix: 0.5 }],
  skins: [
    {
      name: 'default',
      attachments: {
        body: { body: { x: 0, y: 10, width: 40, height: 60 } },
        arm: {
          arm: { x: 15, rotation: -90, width: 10, height: 30 },
          armMesh: { type: 'mesh', path: 'arm', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [0, 0, 10, 0, 0, 10] },
          arm2: { type: 'linkedmesh', parent: 'armMesh', path: 'arm' },
        },
        skin: {
          skin: {
            type: 'mesh',
            uvs: [0, 0, 1, 0, 1, 1],
            triangles: [0, 1, 2],
            vertices: [1, 1, 0, 0, 1, 2, 1, 5, 0, 0.5, 1, 5, 0, 0.5, 1, 1, 0, 10, 1],
          },
        },
        hit: { hit: { type: 'boundingbox', vertexCount: 3, vertices: [0, 0, 10, 0, 0, 10] } },
      },
    },
    { name: 'gold', attachments: { body: { body: { path: 'bodyGold', width: 40, height: 60 } } } },
  ],
  events: { step: { int: 3, string: 'left' } },
  animations: {
    wave: {
      bones: {
        arm: {
          rotate: [
            { value: 0, curve: [0.25, 0, 0.75, 45] },
            { time: 1, value: 45 },
          ],
          translate: [
            { x: 0, y: 0, curve: 'stepped' },
            { time: 0.5, x: 10, y: 5 },
          ],
          scale: [
            { x: 1, y: 1 },
            { time: 1, x: 2, y: 1 },
          ],
        },
        hip: { shear: [{ x: 5 }] },
      },
      slots: { body: { rgba: [{ color: 'ffffffff' }, { time: 1, color: '00000000' }], attachment: [{ time: 0.5, name: null }] } },
      ik: { reach: [{ mix: 1 }, { time: 1, mix: 0 }] },
      drawOrder: [{ time: 0.5, offsets: [{ slot: 'body', offset: 2 }] }],
      events: [
        { time: 0.25, name: 'step' },
        { time: 0.75, name: 'step', string: 'right' },
      ],
    },
  },
};

const texture = new Texture();
const region = (w: number, h: number): { texture: Texture; frame: Rectangle } => ({ texture, frame: new Rectangle(0, 0, w, h) });
const regions = { body: region(40, 60), bodyGold: region(40, 60), arm: region(10, 30), skin: region(10, 10) };

const sample = (clip: AnimationClip, path: string, time: number): unknown => {
  const target = { value: 0 as unknown };
  const pose = new AnimationPose({
    resolveAnimationChannel: (channel: string) =>
      channel === path
        ? { kind: 'number' as const, rest: 0, write: (value: number) => (target.value = value) }
        : { kind: 'number' as const, rest: 0, write: () => undefined },
  });
  const sampler = clip.bind(pose);

  pose._begin();
  pose._beginLayer(false);
  sampler.sample(time, 1);
  pose._endLayer(1, null);
  pose._apply();

  return target.value;
};

describe('convertSpineSkeleton', () => {
  const { definition, warnings } = convertSpineSkeleton(spine42);

  test('mirrors positions into y-down space and keeps rotations', () => {
    const arm = definition.bones.find(bone => bone.name === 'arm')!;

    expect(definition.bones.find(bone => bone.name === 'hip')!.y).toBe(-60);
    expect(arm).toMatchObject({ x: 10, y: -40, rotation: 90, length: 30, inherit: 'all' });
  });

  test('reports what it drops', () => {
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining('bone "tail": shear'),
        expect.stringContaining('transform mode "noScale"'),
        expect.stringContaining('slot "skin": blend mode "additive"'),
        expect.stringContaining('shear timelines are not supported'),
      ]),
    );
  });

  test('converts slots, skins and attachments', () => {
    expect(definition.slots![0]).toEqual({ name: 'body', bone: 'hip', attachment: 'body', color: 0xff8040, alpha: 0.8 });

    const skin = definition.skins!.default!;

    expect(skin.body!.body).toMatchObject({ region: 'body', y: -10, width: 40, height: 60 });
    expect(skin.arm!.arm2).toEqual({
      type: 'mesh',
      region: 'arm',
      uvs: [0, 0, 1, 0, 0, 1],
      triangles: [0, 1, 2],
      vertices: [0, 0, 10, 0, 0, -10],
    });
    expect(skin.hit!.hit).toEqual({ type: 'box', vertices: [0, 0, 10, 0, 0, -10] });
    expect(definition.skins!.gold!.body!.body).toMatchObject({ region: 'bodyGold' });
  });

  test('resolves weighted vertices into skeleton space with their influences', () => {
    const mesh = definition.skins!.default!.skin!.skin as { vertices: number[]; weights: Array<Array<[string, number]>> };

    expect(mesh.vertices.map(value => Math.round(value * 1000) / 1000)).toEqual([0, -60, 5, -60, 0, -70]);
    expect(mesh.weights[1]).toEqual([
      ['hip', 0.5],
      ['hip', 0.5],
    ]);
  });

  test('maps IK constraints', () => {
    expect(definition.constraints![0]).toEqual({ type: 'ik', name: 'reach', bones: ['arm', 'hand'], target: 'tip', bend: -1, mix: 0.5 });
  });

  test('turns relative bone timelines into absolute tracks with their curves', () => {
    const clip = new AnimationClip(definition.animations!.wave!);

    expect(clip.duration).toBe(1);
    expect(sample(clip, 'arm/rotation', 0)).toBe(90);
    expect(sample(clip, 'arm/rotation', 0.5)).toBeCloseTo(112.5, 3);
    expect(sample(clip, 'arm/rotation', 0.25)).toBeLessThan(90 + 45 * 0.25);
    expect(sample(clip, 'arm/x', 0.4)).toBe(10);
    expect(sample(clip, 'arm/x', 0.5)).toBe(20);
    expect(sample(clip, 'arm/y', 0.5)).toBe(-45);
    expect(sample(clip, 'arm/scaleX', 0.5)).toBeCloseTo(1.5);
    expect(sample(clip, 'body/red', 0.5)).toBeCloseTo(127.5);
    expect(sample(clip, 'body/alpha', 1)).toBe(0);
    expect(sample(clip, 'reach/mix', 0.5)).toBeCloseTo(0.5);
  });

  test('converts attachment, draw-order and event timelines', () => {
    const wave = definition.animations!.wave!;

    expect(wave.tracks!['body/attachment']).toEqual([[0.5, null]]);
    expect(wave.tracks!['body/order']).toEqual([[0.5, 2, 'stepped']]);
    expect(wave.tracks!['arm/order']).toEqual([[0.5, 0, 'stepped']]);
    expect(wave.tracks!['hit/order']).toEqual([[0.5, 3, 'stepped']]);
    expect(wave.events).toEqual([
      { name: 'step', time: 0.25, data: { int: 3, float: 0, string: 'left' } },
      { name: 'step', time: 0.75, data: { int: 3, float: 0, string: 'right' } },
    ]);
  });

  test('the result loads and plays on the native runtime', () => {
    const data = new SkeletonData(definition, { regions });
    const skeleton = new Skeleton(data);
    const anim = skeleton.animate({ states: { wave: data.animation('wave') } });
    const names: string[] = [];

    anim.onEvent.add(event => names.push(event.name));
    anim.update(0.6);
    expect(names).toEqual(['step']);
    expect(skeleton.slot('body').attachment).toBeNull();
    expect(skeleton.slot('body').order).toBe(2);
  });

  test('a positive bend turns the lower bone in the positive rotation direction', () => {
    const positive = convertSpineSkeleton({
      skeleton: { spine: '4.2.0' },
      bones: [
        { name: 'root' },
        { name: 'upper', parent: 'root', length: 50 },
        { name: 'lower', parent: 'upper', x: 50, length: 50 },
        { name: 'goal', parent: 'root', x: 60 },
      ],
      ik: [{ name: 'limb', bones: ['upper', 'lower'], target: 'goal', bendPositive: true }],
    });
    const skeleton = new Skeleton(new SkeletonData(positive.definition));

    expect(skeleton.bone('lower').rotation).toBeGreaterThan(0);
  });

  test('reads the Spine 3.8 layout: skin objects, angle keys, normalized curves and color timelines', () => {
    const legacy = convertSpineSkeleton({
      skeleton: { spine: '3.8.99' },
      bones: [{ name: 'root' }, { name: 'head', parent: 'root', y: 10, transform: 'onlyTranslation' }],
      slots: [{ name: 'face', bone: 'head', attachment: 'face' }],
      skins: { default: { face: { face: { width: 10, height: 10 } } } },
      animations: {
        nod: {
          bones: {
            head: {
              rotate: [
                { time: 0, angle: 0, curve: 0.25, c2: 0, c3: 0.75, c4: 1 },
                { time: 2, angle: 20 },
              ],
            },
          },
          slots: {
            face: {
              color: [
                { time: 0, color: 'ffffffff' },
                { time: 2, color: 'ff0000ff' },
              ],
            },
          },
          draworder: [{ time: 1 }],
        },
      },
    });
    const clip = new AnimationClip(legacy.definition.animations!.nod!);

    expect(legacy.warnings).toEqual([]);
    expect(legacy.definition.bones[1]).toMatchObject({ y: -10, inherit: 'translation' });
    expect(sample(clip, 'head/rotation', 1)).toBeCloseTo(10, 3);
    expect(sample(clip, 'face/green', 1)).toBeCloseTo(127.5);
    expect(legacy.definition.animations!.nod!.tracks!['face/order']).toEqual([[1, 0, 'stepped']]);
  });

  test('rejects input without bones', () => {
    expect(() => convertSpineSkeleton({ skins: [] })).toThrow(/no "bones" array/);
  });
});

describe('parseSpineAtlas', () => {
  test('reads 4.x bounds and 3.8 xy/size regions into textures', () => {
    const atlas = parseSpineAtlas(
      [
        'hero.png',
        'size:256,128',
        'filter:Linear,Linear',
        'body',
        'bounds:0,0,40,60',
        'arm',
        'bounds:40,0,10,30',
        '',
        'legacy.png',
        'format: RGBA8888',
        'face',
        '  rotate: false',
        '  xy: 2, 4',
        '  size: 10, 12',
        '  orig: 10, 12',
        '  offset: 0, 0',
        '  index: -1',
      ].join('\n'),
    );
    const page = new Texture();
    const resolved = spineAtlasRegions(atlas, { 'hero.png': page, 'legacy.png': page });

    expect(atlas.pages).toEqual(['hero.png', 'legacy.png']);
    expect(atlas.regions.get('arm')).toEqual({ page: 'hero.png', x: 40, y: 0, width: 10, height: 30 });
    expect(atlas.regions.get('face')).toEqual({ page: 'legacy.png', x: 2, y: 4, width: 10, height: 12 });
    expect([resolved.body!.frame!.x, resolved.body!.frame!.y, resolved.body!.frame!.width, resolved.body!.frame!.height]).toEqual([
      0, 0, 40, 60,
    ]);
    expect(() => spineAtlasRegions(atlas, {})).toThrow(/page "hero.png" has no texture/);
  });

  test('reads rotated and stripped regions and validates packed metadata', () => {
    const atlas = parseSpineAtlas(['a.png', 'r', 'bounds:0,0,8,4', 'rotate:90', 'offsets:1,2,12,10'].join('\n'));
    const region = spineAtlasRegions(atlas, { 'a.png': new Texture() }).r!;

    expect(region.atlas).toEqual({ rotation: 90, originalWidth: 12, originalHeight: 10, offsetX: 1, offsetY: 4 });
    expect([region.frame!.width, region.frame!.height]).toEqual([4, 8]);
    expect(() => parseSpineAtlas(['a.png', 'r', 'bounds:0,0,4,4', 'rotate:45'].join('\n'))).toThrow(/rotation/);
    expect(() => parseSpineAtlas(['a.png', 's', 'bounds:0,0,4,4', 'offsets:1,1,4,4'].join('\n'))).toThrow(/trim offsets/);
  });
});
