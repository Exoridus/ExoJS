import { Color } from '@codexo/exojs';
import { type AssetFactoryContext } from '@codexo/exojs/assets';
import { Texture } from '@codexo/exojs/rendering';
import { describe, expect, test, vi } from 'vitest';

import { EffectFormatError } from '../../../src/vfx/composition/EffectFormatError';
import { normalizeEffectDocument } from '../../../src/vfx/composition/effectValidation';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectAssetType } from '../../../src/vfx/composition/VisualEffectAssetType';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';

const fixture = () => ({
  format: 'exojs.vfx',
  version: 2,
  id: 'campfire',
  parameters: {
    intensity: { type: 'number', default: 1, min: 0, max: 4 },
    color: { type: 'color', default: '#FF9900' },
    sparks: { type: 'boolean', default: true },
  },
  timeline: [
    {
      id: 'fire',
      at: 0,
      duration: 1,
      layer: { type: 'particles', capacity: 64, lifetime: [0.2, 0.6], modules: [{ type: 'force', x: 0, y: -50 }] },
      bindings: [
        { parameter: 'intensity', property: 'rate', scale: 50 },
        { parameter: 'color', property: 'tint' },
        { parameter: 'sparks', property: 'enabled' },
      ],
    },
  ],
  resources: {},
  loop: false,
});

describe('versioned native VFX asset data', () => {
  test('normalizes deterministically, copies author data, freezes shared definitions and round-trips edits', () => {
    const source = fixture();
    const effect = VisualEffect.fromJSON(source);
    source.timeline[0]!.layer.capacity = 1;
    expect(effect.document.timeline[0]!.layer).toMatchObject({ capacity: 64 });
    expect(Object.isFrozen(effect.document.timeline[0]!.layer)).toBe(true);
    expect(Object.keys(effect.document.parameters)).toEqual(['color', 'intensity', 'sparks']);
    expect(effect.document.parameters['color']).toEqual({ type: 'color', default: '#ff9900' });
    const normalized = JSON.stringify(effect.toJSON());
    expect(JSON.stringify(VisualEffect.fromJSON(JSON.parse(normalized)).toJSON())).toBe(normalized);
    const edited = effect.toJSON();
    (edited.parameters['intensity'] as { default: number }).default = 2;
    const saved = JSON.stringify(VisualEffect.fromJSON(edited).toJSON());
    const instance = new VisualEffectInstance(VisualEffect.fromJSON(JSON.parse(saved)));
    expect(instance.parameters['intensity']).toBe(2);
    expect(effect.document.parameters['intensity']?.default).toBe(1);
    instance.destroy();
  });

  test.each([
    [
      'future version',
      (value: any) => {
        value.version = 3;
      },
    ],
    [
      'missing version',
      (value: any) => {
        delete value.version;
      },
    ],
    [
      'unknown top-level key',
      (value: any) => {
        value.script = 'alert(1)';
      },
    ],
    [
      'NaN',
      (value: any) => {
        value.timeline[0].at = Number.NaN;
      },
    ],
    [
      'infinite capacity',
      (value: any) => {
        value.timeline[0].layer.capacity = Infinity;
      },
    ],
    [
      'fractional capacity',
      (value: any) => {
        value.timeline[0].layer.capacity = 1.2;
      },
    ],
    [
      'negative lifetime',
      (value: any) => {
        value.timeline[0].layer.lifetime = -1;
      },
    ],
    [
      'descending range',
      (value: any) => {
        value.timeline[0].layer.speed = [2, 1];
      },
    ],
    [
      'invalid default',
      (value: any) => {
        value.parameters.intensity.default = 99;
      },
    ],
    [
      'invalid color',
      (value: any) => {
        value.parameters.color.default = 'red';
      },
    ],
    [
      'wrong binding type',
      (value: any) => {
        value.timeline[0].bindings[0].property = 'tint';
      },
    ],
    [
      'unknown binding parameter',
      (value: any) => {
        value.timeline[0].bindings[0].parameter = 'missing';
      },
    ],
    [
      'duplicate binding',
      (value: any) => {
        value.timeline[0].bindings.push(value.timeline[0].bindings[0]);
      },
    ],
    [
      'unknown module',
      (value: any) => {
        value.timeline[0].layer.modules[0].type = 'javascript';
      },
    ],
    [
      'duplicate module',
      (value: any) => {
        value.timeline[0].layer.modules.push(value.timeline[0].layer.modules[0]);
      },
    ],
    [
      'duplicate layer ID',
      (value: any) => {
        value.timeline.push(value.timeline[0]);
      },
    ],
    [
      'invalid dependency',
      (value: any) => {
        value.timeline[0].dependencies = ['missing'];
      },
    ],
    [
      'cyclic dependency',
      (value: any) => {
        value.timeline[0].dependencies = ['fire'];
      },
    ],
    [
      'unavailable texture',
      (value: any) => {
        value.timeline[0].layer.texture = 'missing';
      },
    ],
    [
      'code value',
      (value: any) => {
        value.timeline[0].layer.rate = () => 10;
      },
    ],
    [
      'unregistered custom type',
      (value: any) => {
        value.timeline[0].layer = { type: 'custom:unknown', data: {} };
      },
    ],
    [
      'duplicate curve time',
      (value: any) => {
        value.timeline[0].tracks = [
          {
            property: 'size',
            keys: [
              { t: 0, v: 1 },
              { t: 0, v: 2 },
            ],
          },
        ];
      },
    ],
    [
      'zero duration',
      (value: any) => {
        value.timeline[0].duration = 0;
      },
    ],
    [
      'unsafe resource scheme',
      (value: any) => {
        value.resources.fire = { type: 'texture', source: 'javascript:alert(1)' };
      },
    ],
  ])('rejects %s with an editor-addressable path', (_name, mutate) => {
    const source = fixture();
    mutate(source);
    expect(() => VisualEffect.fromJSON(source)).toThrow(EffectFormatError);
  });

  test('rejects prototype pollution and bounded recursive custom data', () => {
    const source = JSON.stringify(fixture()).replace('"resources":{}', '"resources":{"__proto__":{"type":"texture","source":"bad.png"}}');
    expect(() => VisualEffect.fromJSON(JSON.parse(source))).toThrow(EffectFormatError);
    const raw = fixture() as any;
    let nested: Record<string, unknown> = {};
    const base = nested;

    for (let depth = 0; depth < 40; depth++) {
      const next = {};
      nested['child'] = next;
      nested = next;
    }

    raw.timeline[0].layer = { type: 'custom:tooDeep', data: base };
    expect(() => normalizeEffectDocument(raw)).toThrow('structural limits');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  test.each(['toString', 'valueOf', 'hasOwnProperty'])('texture reference %s requires an explicitly authored resource', async texture => {
    const source = fixture();
    const referenced = {
      ...source,
      timeline: source.timeline.map(entry => ({ ...entry, layer: { ...entry.layer, texture } })),
    };
    expect(() => VisualEffect.fromJSON(referenced)).toThrow('unknown texture resource');
    const codec = new VisualEffectAssetType().codec;
    await expect(Promise.resolve().then(() => codec.decode(JSON.stringify(referenced), {} as never))).rejects.toThrow(
      'unknown texture resource',
    );
    const declared = { ...referenced, resources: { [texture]: { type: 'texture', source: 'fire.png' } } };
    const effect = VisualEffect.fromJSON(declared);
    expect(Object.hasOwn(effect.document.resources, texture)).toBe(true);
    expect(effect.document.timeline[0]?.layer).toMatchObject({ texture });
    expect(await codec.decode(JSON.stringify(declared), {} as never)).toEqual(effect.toJSON());
  });

  test('loads and borrows referenced textures through native dependency ownership', async () => {
    const document = normalizeEffectDocument({ ...fixture(), resources: { fire: { type: 'texture', source: '../images/fire.png' } } });
    const texture = new Texture(window.document.createElement('canvas'));
    const load = vi.fn(async () => texture);
    const factory = new VisualEffectAssetType().createFactory();
    const effect = await factory.create(document, {
      source: 'effects/campfire.vfx.json',
      dependencies: { load },
    } as unknown as AssetFactoryContext);
    expect(load).toHaveBeenCalledWith({ type: 'texture', source: 'images/fire.png' });
    const instance = new VisualEffectInstance(effect, { parameters: { color: Color.blue, intensity: 1 } });
    instance.update(0.1);
    instance.destroy();
    expect(texture.destroyed).toBe(false);
    texture.destroy();
  });

  test('propagates dependency failure and rejects invalid assets before native resource allocation', async () => {
    const type = new VisualEffectAssetType();
    await expect(
      Promise.resolve().then(() => type.codec.decode(JSON.stringify({ ...fixture(), version: 999 }), {} as never)),
    ).rejects.toThrow();
    const factory = type.createFactory();
    const document = normalizeEffectDocument({ ...fixture(), resources: { image: { type: 'texture', source: 'missing.png' } } });
    const load = vi.fn(async () => {
      throw new Error('missing image');
    });
    await expect(factory.create(document, { source: 'bad.vfx.json', dependencies: { load } } as never)).rejects.toThrow('missing image');
  });

  test('migrates other versions only through an explicit hook and records provenance', async () => {
    const decode = (type: VisualEffectAssetType, value: unknown) =>
      Promise.resolve().then(() => type.codec.decode(JSON.stringify(value), {} as never));
    const { timeline, ...rest } = fixture();
    const legacy = { ...rest, version: 0, layers: timeline, metadata: { author: 'old' } };
    const migrate = vi.fn(({ layers, ...document }: Readonly<Record<string, unknown>>) => ({ ...document, version: 1, timeline: layers }));
    const migrating = new VisualEffectAssetType([], { migrate });

    const migrated = await decode(migrating, legacy);
    expect(migrated.metadata).toEqual({ author: 'old', migratedFrom: '0' });
    expect(migrated.timeline).toEqual(VisualEffect.fromJSON(fixture()).document.timeline);
    expect(VisualEffect.fromJSON(JSON.parse(JSON.stringify(migrated))).toJSON()).toEqual(migrated);
    expect(migrate).toHaveBeenCalledTimes(1);

    expect(await decode(migrating, fixture())).toEqual(VisualEffect.fromJSON(fixture()).toJSON());
    expect(migrate).toHaveBeenCalledTimes(1);

    const unmigrated = { ...fixture(), version: 0 };
    await expect(decode(new VisualEffectAssetType(), unmigrated)).rejects.toThrow('unsupported format or version');
    await expect(decode(new VisualEffectAssetType([], { migrate: document => document }), unmigrated)).rejects.toThrow(
      'unsupported format or version',
    );
    await expect(
      decode(
        new VisualEffectAssetType([], {
          migrate: () => {
            throw new Error('unknown legacy layout');
          },
        }),
        legacy,
      ),
    ).rejects.toThrow('unknown legacy layout');
  });
});
