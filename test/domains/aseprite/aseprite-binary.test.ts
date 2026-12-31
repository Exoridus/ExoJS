import { deflateSync } from 'node:zlib';

import type { AssetAnalysisContext } from '@codexo/exojs/assets/formats';
import { describe, expect, it } from 'vitest';

import { AssetTypeRegistry } from '../../../src/assets/AssetTypeRegistry';
import { AsepriteAssetType, AsepriteSheet, asepriteType } from '../../../src/importers/aseprite/AsepriteSheet';
import { AsepriteBinaryAssetType, asepriteBinaryType } from '../../../src/importers/aseprite/binary';
import { asepriteBinaryImport } from '../../../src/importers/aseprite/formats';
import { readAsepriteDocument } from '../../../src/importers/aseprite/readAsepriteDocument';

const zero = (n: number): number[] => Array.from({ length: n }, () => 0);
const word = (n: number) => [n & 255, (n >>> 8) & 255];
const dword = (n: number) => [...word(n), ...word(n >>> 16)];

const string = (s: string) => {
  const bytes = new TextEncoder().encode(s);

  return [...word(bytes.length), ...bytes];
};

const section = (bytes: number[]) => [...dword(bytes.length + 4), ...bytes];
const chunk = (id: number, ...data: number[]) => section([...word(id), ...data]);
const frame = (ms: number, ...chunks: number[][]) =>
  section([...word(0xf1fa), ...word(chunks.length), ...word(ms), 0, 0, ...dword(chunks.length), ...chunks.flat()]);
const document = (depth: number, ...frames: number[][]) =>
  new Uint8Array(
    section([
      ...word(0xa5e0),
      ...word(frames.length),
      ...word(2),
      ...word(1),
      ...word(depth),
      ...dword(3),
      ...word(120),
      ...zero(108),
      ...frames.flat(),
    ]),
  );
const layer = (name: string, { flags = 1, kind = 0, level = 0, mode = 0, opacity = 255 } = {}) =>
  chunk(0x2004, ...word(flags), ...word(kind), ...word(level), ...zero(4), ...word(mode), opacity, 0, 0, 0, ...string(name));
const cel = (index: number, data: number[], { kind = 0, x = 0, opacity = 255, z = 0, width = 1 } = {}) =>
  chunk(
    0x2005,
    ...word(index),
    ...word(x),
    0,
    0,
    opacity,
    ...word(kind),
    ...word(z),
    ...zero(5),
    ...(kind === 1 ? [] : [...word(width), ...word(1)]),
    ...data,
  );
const tag = chunk(0x2018, 1, 0, ...zero(8), 0, 0, 2, 0, 3, 2, 0, ...zero(10), ...string('walk'));
const slice = chunk(
  0x2022,
  ...dword(1),
  ...dword(3),
  ...zero(4),
  ...string('anchor'),
  ...[1, -1, 0, 2, 1, 0, 0, 1, 1, 1, -1].flatMap(dword),
);
const user = chunk(0x2020, ...dword(3), ...string('note'), 255, 0, 17, 255);
const palette = (r: number) =>
  chunk(0x2019, ...dword(2), ...dword(0), ...dword(1), ...zero(8), 0, 0, 0, 0, 255, 255, 1, 0, r, 0, 0, 255, ...string('red'));
const red = [255, 0, 0, 255];
const blue = [0, 0, 255, 255];
const factory = asepriteBinaryType.createFactory();

const load = async (bytes: Uint8Array<ArrayBuffer>) => {
  const source = await asepriteBinaryType.codec.decode(bytes.buffer, { locator: 'x.ase' });

  return factory.create(source, { source: 'x.ase', locator: 'x.ase' } as never);
};

const pixels = async (bytes: Uint8Array<ArrayBuffer>) => {
  const sheet = await load(bytes);
  const rgba = [...sheet.spritesheet.texture.pixels!.levels[0]!.data];
  factory.dispose!(sheet);

  return rgba;
};

describe('native Aseprite sheets', () => {
  it('keeps cancellation when a compressed cel fails in flight', async () => {
    const data = document(32, frame(1, layer('art'), cel(0, [1], { kind: 2 })));
    const controller = new AbortController();
    const { signal } = controller;
    const decoding = asepriteBinaryType.codec.decode(data.buffer, { locator: 'x.ase', signal });
    controller.abort();
    await expect(decoding).rejects.toBe(signal.reason);
  });

  it('packs into fewer columns when unused slots would exceed the atlas limit', () => {
    const data = document(32, frame(1, layer('art')), frame(1), frame(1), frame(1), frame(1), frame(1));
    data.set([...word(1800), ...word(1500)], 8);
    expect(readAsepriteDocument(data, 'wide.ase')).toMatchObject({ columns: 3, width: 5400, height: 3000 });
  });

  it('preserves legacy tag RGB until explicit user data supplies a color', async () => {
    const old = chunk(0x2018, 1, 0, ...zero(8), ...zero(13), 9, 10, 17, 0, ...string('legacy'));

    for (const [extra, expected] of [
      [[], '#090a11ff'],
      [user, '#ff0011ff'],
    ] as const) {
      const sheet = await load(document(32, frame(1, layer('art'), old, ...(extra.length ? [[...extra]] : []))));
      expect(sheet.tags.get('legacy')?.color).toBe(expected);
      factory.dispose!(sheet);
    }
  });

  it('checks both the header palette size and the legacy entries actually supplied', async () => {
    const legacy = chunk(4, 1, 0, 1, 1, 255, 0, 0);
    await expect(load(document(8, frame(1, layer('art'), legacy, cel(0, [200]))))).rejects.toThrow(/palette/);
    const tooSmall = document(8, frame(1, layer('art'), legacy, cel(0, [1])));
    tooSmall.set(word(1), 32);
    await expect(load(tooSmall)).rejects.toThrow(/palette/);
  });

  it('resolves both formats as the same resource by suffix or explicit asset type', () => {
    const registry = new AssetTypeRegistry();
    registry.installAll([asepriteBinaryType, asepriteType]);

    expect(registry._resolveReference(AsepriteSheet, 'hero.aseprite.json')?.type).toBe(asepriteType);
    expect(registry._resolveReference(AsepriteSheet, 'hero.ASE?version=1')?.type).toBe(asepriteBinaryType);
    expect(registry._resolveReference(AsepriteSheet, 'hero.aseprite')?.type).toBe(asepriteBinaryType);
    expect(registry._resolveReference(AsepriteAssetType)?.type).toBe(asepriteType);
    expect(registry._resolveReference(AsepriteBinaryAssetType)?.type).toBe(asepriteBinaryType);
    expect(() => registry._resolveReference(AsepriteSheet, 'hero')).toThrow(/ambiguous/);
    registry.destroy();
  });

  it('matches reference RGBA values for two translucent layers in each blend mode', async () => {
    const expected = [
      [132, 98, 184],
      [66, 80, 178],
      [138, 133, 225],
      [81, 97, 221],
      [72, 98, 184],
      [132, 115, 220],
      [127, 140, 228],
      [53, 62, 214],
      [113, 97, 221],
      [84, 105, 221],
      [112, 79, 154],
      [123, 116, 165],
      [151, 80, 190],
      [84, 113, 196],
      [127, 93, 179],
      [76, 118, 224],
      [152, 151, 228],
      [53, 79, 154],
      [79, 173, 228],
    ];

    for (const [mode, rgb] of expected.entries()) {
      const source = document(
        32,
        frame(1, layer('base'), layer('over', { mode }), cel(0, [47, 122, 235, 150]), cel(1, [186, 83, 151, 124])),
      );
      expect(await pixels(source), `blend mode ${mode}`).toEqual([...rgb, 201, ...zero(4)]);
    }
  });

  it('respects legacy opacity and pass-through group flags and skips unknown chunks', async () => {
    const source = document(
      32,
      frame(
        10,
        layer('base'),
        chunk(0xabcd, 1, 2),
        layer('group', { kind: 1, opacity: 0 }),
        layer('top', { level: 1, mode: 1, opacity: 0 }),
        cel(0, red),
        cel(2, blue),
      ),
    );
    source[14] = 0;
    new DataView(source.buffer).setUint32(140, 0, true);
    expect(await pixels(source)).toEqual([0, 0, 0, 255, ...zero(4)]);
  });

  it('shares the sheet contract and owns its generated texture', async () => {
    const data = document(
      32,
      frame(0, layer('Body'), user, tag, user, slice, user, cel(0, [...deflateSync(new Uint8Array(red))], { kind: 2 })),
      frame(80, cel(0, [0, 0], { kind: 1, x: 1 })),
      frame(200, cel(0, [1, 0], { kind: 1, opacity: 127 })),
    );
    const sheet = await load(data);
    expect(asepriteBinaryType._token).toBe(AsepriteSheet);
    expect(sheet).toBeInstanceOf(AsepriteSheet);
    expect(sheet.layers.get('Body')).toMatchObject({ color: '#ff0011ff', data: 'note', blendMode: 'normal' });
    expect(sheet.tags.get('walk')).toMatchObject({ color: '#ff0011ff', data: 'note', direction: 'pingpong_reverse', repeat: '2' });
    expect(sheet.clipFrameIndices.get('walk')).toEqual([2, 1, 0, 1]);
    expect(sheet.clips.get('walk')).toMatchObject({
      repeat: 2,
      frameDurations: [0.2, 0.08, 0.12, 0.08],
      sourceSize: { width: 2, height: 1 },
    });
    expect(sheet.getSlice('anchor', 0)).toBeNull();
    expect(sheet.getSlice('anchor', 2)).toMatchObject({
      bounds: { x: -1, y: 0, w: 2, h: 1 },
      center: { x: 0, y: 0, w: 1, h: 1 },
      pivot: { x: 1, y: -1 },
      data: 'note',
      color: '#ff0011ff',
    });
    const texture = sheet.spritesheet.texture;
    expect([...texture.pixels!.levels[0]!.data]).toEqual([...red, ...zero(8), ...red, 255, 0, 0, 127, ...zero(4)]);
    factory.dispose!(sheet);
    factory.dispose!(sheet);
    expect(texture.pixels).toBeNull();
    expect(sheet.spritesheet.frames.size).toBe(0);
  });

  it('analyzes names without inflating an invalid compressed image', async () => {
    const data = document(32, frame(10, layer('Étoile'), tag, slice, cel(0, [1], { kind: 2 })), frame(20), frame(30));

    const unexpected = (): never => {
      throw new Error('analyzing native images must only read bytes');
    };

    const context: AssetAnalysisContext = {
      json: unexpected,
      read: unexpected,
      resolve: unexpected,
      exists: unexpected,
      path: 'sprite.ase',
      bytes: () => Buffer.from([1, ...data]).subarray(1),
      fail: (message: string) => {
        throw new Error(message);
      },
    };
    expect(asepriteBinaryImport.analyze!(context).schema).toEqual({
      members: [
        { name: 'tags', type: { literals: ['walk'] } },
        { name: 'layers', type: { literals: ['Étoile'] } },
        { name: 'slices', type: { literals: ['anchor'] } },
      ],
    });
    await expect(load(data)).rejects.toThrow(/compressed cel/);
  });

  it('clips signed cel positions, composes isolated groups once and hides all descendants of invisible layers', async () => {
    const bytes = document(
      32,
      frame(
        10,
        layer('base'),
        layer('group', { kind: 1, opacity: 128 }),
        layer('nested', { kind: 1, level: 1 }),
        layer('one', { level: 2 }),
        layer('two', { level: 2, mode: 1 }),
        layer('hidden', { kind: 1, flags: 0 }),
        layer('third', { level: 1 }),
        cel(0, red),
        cel(3, [...red, ...blue], { x: -1, width: 2 }),
        cel(4, red),
        cel(6, blue),
      ),
    );
    expect(await pixels(bytes)).toEqual([127, 0, 0, 255, ...zero(4)]);
  });

  it('honors z-index, grayscale and combined layer and cel opacity', async () => {
    expect(
      await pixels(
        document(16, frame(1, layer('A', { opacity: 128 }), layer('B'), cel(0, [255, 255], { opacity: 128, z: 1 }), cel(1, [0, 255]))),
      ),
    ).toEqual([64, 64, 64, 255, ...zero(4)]);
  });

  it('uses the active indexed palette for linked cels, including the transparent index on backgrounds', async () => {
    expect(
      await pixels(
        document(
          8,
          frame(1, layer('back', { flags: 9 }), layer('front'), palette(50), cel(0, [0]), cel(1, [0, 1], { width: 2 })),
          frame(1, palette(150), cel(1, [0, 0], { kind: 1 })),
        ),
      ),
    ).toEqual([...blue, 50, 0, 0, 255, ...zero(4), 150, 0, 0, 255]);
    expect(await pixels(document(8, frame(1, layer('A'), chunk(0x11, 1, 0, 1, 1, 63, 0, 0), cel(0, [1]))))).toEqual([...red, ...zero(4)]);
    await expect(load(document(8, frame(1, layer('A'), palette(80), cel(0, [2]))))).rejects.toThrow(/palette entry/);
    await expect(load(document(8, frame(1, layer('A'), cel(0, [1]))))).rejects.toThrow(/palette entry/);
  });

  it.each([
    [layer('reference', { flags: 65 }), /reference/],
    [layer('tile', { kind: 2 }), /tilemap/],
    [layer('bad', { mode: 19 }), /blend mode/],
    [layer('bad', { level: 1 }), /depth/],
    [cel(0, [0, 0], { kind: 1 }), /linked/],
    [cel(0, [1], { kind: 3 }), /cel type/],
    [cel(0, [1]), /pixel count/],
    [cel(0, [...deflateSync(new Uint8Array(5))], { kind: 2 }), /compressed cel/],
    [cel(0, [...deflateSync(new Uint8Array(3))], { kind: 2 }), /compressed cel/],
    [tag, /playback/],
    [slice, /key frame/],
    [chunk(0x2023), /tilesets/],
    [chunk(0x2006, 1, 0, 0, 0), /precise/],
    [chunk(0x2007, 2, 0), /ICC/],
    [chunk(0x2005), /truncated/],
  ] as const)('rejects invalid and unsupported chunks %#', async (invalid, reason) => {
    const bytes = document(32, frame(50, layer('A'), [...invalid]));
    await expect(load(bytes)).rejects.toThrow(reason);
  });

  it('checks nested boundaries and allocation limits before decoding pixels', async () => {
    const valid = document(32, frame(20, layer('A'), cel(0, red)), frame(20));

    for (const [offset, n] of [
      [0, 0],
      [4, 0],
      [8, 8192 | (8192 << 16)],
      [128, 0xffffffff],
      [132, 1],
      [140, 999],
      [144, 5],
      [144, valid.length],
    ] as const) {
      const bad = valid.slice();
      new DataView(bad.buffer).setUint32(offset, n, true);
      await expect(load(bad)).rejects.toThrow(/AsepriteFormatError.*x.ase/);
    }
  });
});
