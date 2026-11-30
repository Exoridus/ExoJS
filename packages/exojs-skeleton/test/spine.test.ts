import { AnimationClip, AnimationPose, Mesh, Rectangle, Texture } from '@codexo/exojs';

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

  test.each(['transform', 'inherit'])('preserves translation-only weighted binds from the %s field', field => {
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [
        { name: 'root', rotation: 90, scaleX: 2, scaleY: 3 },
        { name: 'tip', parent: 'root', x: 10, scaleX: 0.5, scaleY: 1.5, [field]: 'onlyTranslation' },
      ],
      slots: [{ name: 'part', bone: 'tip', attachment: 'triangle' }],
      skins: [
        {
          name: 'default',
          attachments: {
            part: {
              triangle: {
                type: 'mesh',
                path: 'body',
                uvs: [0, 0, 1, 0, 0, 1],
                triangles: [0, 1, 2],
                vertices: [1, 1, 1, 0, 1, 1, 1, 2, 0, 1, 1, 1, 1, 1, 1],
              },
            },
          },
        },
      ],
      animations: { turn: { bones: { root: { rotate: [{ value: 0 }, { time: 1, value: 90 }] } } } },
    });
    const data = new SkeletonData(converted.definition, { regions });
    const skeleton = new Skeleton(data);
    const mesh = skeleton.children.find(child => child instanceof Mesh)!;

    const expectVertices = (expected: number[]): void => {
      expected.forEach((value, index) => expect(mesh.vertices[index]).toBeCloseTo(value, 6));
    };

    try {
      expect(converted.warnings).toEqual([]);
      // The parent rotates/scales the bone origin, but the triangle keeps the child's own basis.
      expectVertices([0.5, -20, 1, -20, 0.5, -21.5]);

      const controller = skeleton.animate({ states: { turn: { clip: data.animation('turn'), loop: false } } });

      controller.update(1);
      expectVertices([-19.5, 0, -19, 0, -19.5, -1.5]);
    } finally {
      skeleton.destroy();
    }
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

    expect(wave.tracks!['body/attachment']).toEqual([
      [0, 'body', 'stepped'],
      [0.5, null],
    ]);
    expect(wave.tracks!['body/order']).toEqual([
      [0, 0, 'stepped'],
      [0.5, 2, 'stepped'],
    ]);
    expect(wave.tracks!['arm/order']).toEqual([
      [0, 1, 'stepped'],
      [0.5, 0, 'stepped'],
    ]);
    expect(wave.tracks!['hit/order']).toEqual([
      [0, 3, 'stepped'],
      [0.5, 3, 'stepped'],
    ]);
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
    expect(legacy.definition.animations!.nod!.tracks!['face/order']).toEqual([
      [0, 0, 'stepped'],
      [1, 0, 'stepped'],
    ]);
  });

  test('rejects input without bones', () => {
    expect(() => convertSpineSkeleton({ skins: [] })).toThrow(/no "bones" array/);
  });

  test('holds bone setup values until delayed first keys and keeps their original interpolation afterward', () => {
    const converted = convertSpineSkeleton(
      {
        bones: [
          { name: 'root', x: 2, y: 3, rotation: 10, scaleX: 1.5, scaleY: 0.75 },
          { name: 'single', x: 7, y: 11 },
        ],
        animations: {
          late: {
            bones: {
              root: {
                rotate: [
                  { time: 0.5, value: 30 },
                  { time: 1, value: 50 },
                ],
                translate: [
                  { time: 0.5, x: 8, y: 4 },
                  { time: 1, x: 12, y: 8 },
                ],
                scale: [
                  { time: 0.5, x: 2, y: 3 },
                  { time: 1, x: 3, y: 5 },
                ],
              },
              single: {
                translatex: [
                  { time: 0.5, value: 2 },
                  { time: 1, value: 4 },
                ],
                translatey: [
                  { time: 0.5, value: 4 },
                  { time: 1, value: 8 },
                ],
              },
            },
          },
        },
      },
      { scale: 2 },
    );
    const data = new SkeletonData(converted.definition);
    const skeleton = new Skeleton(data);
    const controller = skeleton.animate({ states: { late: data.animation('late') } });

    for (const [time, x, y, rotation, scaleX, scaleY, singleX, singleY] of [
      [0, 4, -6, 10, 1.5, 0.75, 14, -22],
      [0.499999, 4, -6, 10, 1.5, 0.75, 14, -22],
      [0.5, 20, -14, 40, 3, 2.25, 18, -30],
      [0.75, 24, -18, 50, 3.75, 3, 20, -34],
      [1, 28, -22, 60, 4.5, 3.75, 22, -38],
    ] as const) {
      controller.seek(time);
      controller.update(0);
      const root = skeleton.bone('root');
      const single = skeleton.bone('single');

      expect([root.x, root.y, root.rotation, root.scaleX, root.scaleY]).toEqual([x, y, rotation, scaleX, scaleY]);
      expect([single.x, single.y]).toEqual([singleX, singleY]);
    }

    skeleton.destroy();
  });

  test('retains setup attachments, color, draw order and IK mix before delayed first keys', () => {
    const converted = convertSpineSkeleton({
      bones: [
        { name: 'root', length: 10 },
        { name: 'goal', x: 10 },
      ],
      slots: [
        { name: 'front', bone: 'root', attachment: 'body', color: '20406080' },
        { name: 'mask', bone: 'root', attachment: 'mask' },
      ],
      skins: [
        {
          name: 'default',
          attachments: {
            front: { body: {}, arm: {} },
            mask: { mask: { type: 'clipping' }, body: {} },
          },
        },
      ],
      ik: [{ name: 'aim', bones: ['root'], target: 'goal', mix: 0.25 }],
      animations: {
        late: {
          slots: {
            front: {
              attachment: [
                { time: 0.5, name: 'arm' },
                { time: 1, name: null },
              ],
              rgba: [
                { time: 0.5, color: '604020c0' },
                { time: 1, color: 'a08060ff' },
              ],
            },
            mask: { attachment: [{ time: 0.5, name: 'body' }] },
          },
          ik: {
            aim: [
              { time: 0.5, mix: 0.75 },
              { time: 1, mix: 1 },
            ],
          },
          drawOrder: [{ time: 0.5, offsets: [{ slot: 'front', offset: 1 }] }, { time: 1 }],
        },
      },
    });
    const data = new SkeletonData(converted.definition, { regions });
    const skeleton = new Skeleton(data);
    const controller = skeleton.animate({ states: { late: data.animation('late') } });

    for (const [time, attachment, red, green, blue, alphaByte, order, mix, mask] of [
      [0, 'body', 32, 64, 96, 128, 0, 0.25, null],
      [0.499999, 'body', 32, 64, 96, 128, 0, 0.25, null],
      [0.5, 'arm', 96, 64, 32, 192, 1, 0.75, 'body'],
      [0.75, 'arm', 128, 96, 64, 223.5, 1, 0.875, 'body'],
      [1, null, 160, 128, 96, 255, 0, 1, 'body'],
    ] as const) {
      controller.seek(time);
      controller.update(0);
      const front = skeleton.slot('front');

      expect([front.attachmentName, front.red, front.green, front.blue, front.order]).toEqual([attachment, red, green, blue, order]);
      expect(skeleton.slot('front').alpha).toBeCloseTo(alphaByte / 255);
      expect(skeleton.slot('mask').attachmentName).toBe(mask);
      expect(skeleton.slot('mask').order).toBe(1 - order);
      expect(skeleton.constraints[0]!.mix).toBe(mix);
    }

    skeleton.destroy();
  });

  test('leaves zero-time keys and native first-key holding semantics unchanged', () => {
    const converted = convertSpineSkeleton({
      bones: [{ name: 'root', rotation: 10 }],
      animations: { immediate: { bones: { root: { rotate: [{ value: 30 }, { time: 1, value: 40 }] } } } },
    });

    expect(converted.definition.animations!.immediate!.tracks!['root/rotation']).toEqual([
      [0, 40, 'linear'],
      [1, 50, 'linear'],
    ]);
    const native = new AnimationClip({
      tracks: {
        'root/rotation': [
          [0.5, 40],
          [1, 60],
        ],
      },
    });

    expect(sample(native, 'root/rotation', 0.1)).toBe(40);
  });

  test('uses the actual attachment name for atlas lookup and lets path override it', () => {
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [{ name: 'root' }],
      slots: [{ name: 'part', bone: 'root', attachment: 'named' }],
      skins: [{ name: 'default', attachments: { part: { named: { name: 'body' }, override: { name: 'body', path: 'arm' } } } }],
    });
    const data = new SkeletonData(converted.definition, { regions });

    expect(data.findAttachment(0, 'named')).toMatchObject({ region: regions.body });
    expect(data.findAttachment(0, 'override')).toMatchObject({ region: regions.arm });
  });

  test('resolves linked meshes from their declared skin and defaults to the default skin', () => {
    const mesh = (size: number) => ({
      type: 'mesh',
      path: 'body',
      uvs: [0, 0, 1, 0, 0, 1],
      triangles: [0, 1, 2],
      vertices: [0, 0, size, 0, 0, size],
    });
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [{ name: 'root' }],
      slots: [{ name: 'part', bone: 'root' }],
      skins: [
        { name: 'default', attachments: { part: { source: mesh(4) } } },
        {
          name: 'links',
          attachments: {
            part: {
              fromDefault: { type: 'linkedmesh', parent: 'source', path: 'body' },
              fromBlue: { type: 'linkedmesh', parent: 'source', skin: 'blue', path: 'body' },
            },
          },
        },
        { name: 'blue', attachments: { part: { source: mesh(8) } } },
      ],
    });

    expect(converted.definition.skins!.links!.part!.fromDefault).toMatchObject({ vertices: [0, 0, 4, 0, 0, -4] });
    expect(converted.definition.skins!.links!.part!.fromBlue).toMatchObject({ vertices: [0, 0, 8, 0, 0, -8] });
    expect(converted.warnings).toEqual([]);
  });

  test('clears references to dropped attachments while preserving supported attachment keys', () => {
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [{ name: 'root' }],
      slots: [{ name: 'part', bone: 'root', attachment: 'mask' }],
      skins: [{ name: 'default', attachments: { part: { visible: { path: 'body' }, mask: { type: 'clipping' } } } }],
      animations: { hide: { slots: { part: { attachment: [{ name: 'visible' }, { time: 0.5, name: 'mask' }] } } } },
    });
    const data = new SkeletonData(converted.definition, { regions });
    const skeleton = new Skeleton(data);

    expect(skeleton.slot('part').attachment).toBeNull();
    expect(converted.warnings).toEqual(expect.arrayContaining([expect.stringContaining('clipping attachments are not supported')]));

    const controller = skeleton.animate({ states: { hide: data.animation('hide') } });

    controller.update(0);
    expect(skeleton.slot('part').attachmentName).toBe('visible');
    controller.update(0.5);
    expect(skeleton.slot('part').attachment).toBeNull();
    skeleton.destroy();
  });

  test('normalizes four-channel Spine 4 color curves from unit color values', () => {
    const curve = [0.25, 0.25, 0.75, 0.75];
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [{ name: 'root' }],
      slots: [{ name: 'part', bone: 'root' }],
      animations: {
        fade: {
          slots: {
            part: {
              rgba: [
                { color: '00000000', curve: [...curve, ...curve, ...curve, ...curve] },
                { time: 1, color: 'ffffffff' },
              ],
            },
          },
        },
      },
    });
    const clip = new SkeletonData(converted.definition).animation('fade');

    expect(sample(clip, 'part/red', 0.5)).toBeCloseTo(127.5);
    expect(sample(clip, 'part/green', 0.5)).toBeCloseTo(127.5);
    expect(sample(clip, 'part/blue', 0.5)).toBeCloseTo(127.5);
    expect(sample(clip, 'part/alpha', 0.5)).toBeCloseTo(0.5);
  });

  test('applies dependent IK constraints in their exported order', () => {
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [
        { name: 'root' },
        { name: 'upper', parent: 'root', length: 10 },
        { name: 'lower', parent: 'upper', x: 10, length: 10 },
        { name: 'tip', parent: 'lower', x: 10 },
        { name: 'upper-goal', parent: 'root', y: 10 },
        { name: 'lower-goal', parent: 'root', x: 10, y: 10 },
      ],
      ik: [
        { name: 'lower-aim', order: 1, bones: ['lower'], target: 'lower-goal' },
        { name: 'upper-aim', order: 0, bones: ['upper'], target: 'upper-goal' },
      ],
    });
    const skeleton = new Skeleton(new SkeletonData(converted.definition));

    expect(skeleton.bone('tip').skeletonX).toBeCloseTo(10);
    expect(skeleton.bone('tip').skeletonY).toBeCloseTo(-10);
    skeleton.destroy();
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
