import { describe, expect, it, vi } from 'vitest';

import type { AssetFactory } from '#assets/AssetFactory';
import { AssetRef } from '#assets/AssetRef';
import { Assets } from '#assets/Assets';
import { type AnyAssetType, AssetType } from '#assets/AssetType';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';

import { testAssetType } from './test-asset-type';

class Widget {
  public constructor(public readonly name: string) {}

  public static get assetType(): AnyAssetType {
    return widgetType;
  }
}

class SubWidget extends Widget {}

const widgetType = testAssetType<string, Widget>({
  id: 'test.widget',
  extensions: ['widget'],
  token: Widget,
  acquires: false,
  create: async (_source, context) => new Widget(context.source),
});

const createLoader = (...types: AnyAssetType[]): Loader => {
  const loader = new Loader({ basePath: '/' });

  materializeAssetTypes(loader, [...coreAssetTypes, ...types]);

  return loader;
};

describe('asset types named by a request', () => {
  it('installs an AssetType instance on first use, without claiming its suffixes', async () => {
    const loader = createLoader();

    expect(loader.hasAssetType('test.widget')).toBe(false);

    const widget = await loader.load({ type: widgetType, source: 'a.widget' });

    expect(widget).toBeInstanceOf(Widget);
    expect(widget.name).toBe('a.widget');
    expect(loader.hasAssetType('test.widget')).toBe(true);
    expect(loader.resolveExtensionType('widget')).toBeUndefined();
    // Built at runtime: a literal unclaimed suffix is already a compile error.
    const barePath = ['b', 'widget'].join('.');

    expect(() => loader.load(barePath)).toThrow('no installed asset type claims any extension');
    loader.destroy();
  });

  it('installs the type a class declares as its static assetType', async () => {
    const loader = createLoader();
    const widget = await loader.load({ type: Widget, source: 'c.widget' });

    expect(widget.name).toBe('c.widget');
    expect(loader.hasLoadable(Widget)).toBe(true);
    loader.destroy();
  });

  it('does not treat a subclass inheriting the static as a second token', () => {
    const loader = createLoader();

    expect(() => loader.load({ type: SubWidget, source: 'd.widget' })).toThrow('No asset type is installed for SubWidget');
    loader.destroy();
  });

  it('keeps a type the application installed under the same id', async () => {
    const override = testAssetType<string, Widget>({
      id: 'test.widget',
      token: Widget,
      acquires: false,
      create: async () => new Widget('override'),
    });
    const loader = createLoader(override);

    expect((await loader.load({ type: widgetType, source: 'e.widget' })).name).toBe('override');
    expect((await loader.load({ type: Widget, source: 'f.widget' })).name).toBe('override');
    loader.destroy();
  });

  it('rejects an application type under the same id that produces another resource class', () => {
    class Gadget {}

    const unrelated = testAssetType<string, Gadget>({
      id: 'test.widget',
      token: Gadget,
      acquires: false,
      create: async () => new Gadget(),
    });
    const loader = createLoader(unrelated);

    expect(() => loader.load({ type: widgetType, source: 'l.widget' })).toThrow(
      'which neither extends TestAssetType nor produces the same resource class',
    );
    loader.destroy();
  });

  it('rejects an incompatible same-id application type for a typed path-backed ref and catalog entry', async () => {
    class Gadget {}

    const unrelated = testAssetType<string, Gadget>({
      id: 'test.widget',
      token: Gadget,
      acquires: false,
      create: async () => new Gadget(),
    });
    const loader = createLoader(unrelated);
    const message = 'which neither extends TestAssetType nor produces the same resource class';

    await expect(async () => loader.load(new AssetRef(widgetType, 'p.widget'))).rejects.toThrow(message);
    await expect(async () => loader.load(Assets.from({ widget: { type: widgetType, source: 'q.widget' } }))).rejects.toThrow(message);
    loader.destroy();
  });

  it('keeps a compatible same-id application type for a typed path-backed ref and catalog entry', async () => {
    const override = testAssetType<string, Widget>({
      id: 'test.widget',
      token: Widget,
      acquires: false,
      create: async (_source, context) => new Widget(`override:${context.source}`),
    });
    const loader = createLoader(override);
    const ref = new AssetRef(widgetType, 'r.widget');

    expect((await loader.load(ref)).name).toBe('override:r.widget');
    expect((await loader.load(Assets.from({ widget: { type: widgetType, source: 's.widget' } }))).widget.name).toBe('override:s.widget');
    loader.destroy();
  });

  it('loads one frozen descriptor through several applications, each with its own resource', async () => {
    const descriptor = Object.freeze({ type: widgetType, source: 'm.widget' });
    const first = createLoader();
    const second = createLoader();
    const [a, b] = await Promise.all([first.load(descriptor), second.load(descriptor)]);

    expect(a).toBeInstanceOf(Widget);
    expect(b).toBeInstanceOf(Widget);
    expect(a).not.toBe(b);
    expect(first.peek(descriptor)).toBe(a);
    expect(second.peek(descriptor)).toBe(b);
    first.destroy();
    expect(second.peek(descriptor)).toBe(b);
    second.destroy();
  });

  it('keeps a type the application installed for the same class under another id', async () => {
    const override = testAssetType<string, Widget>({
      id: 'test.custom-widget',
      token: Widget,
      acquires: false,
      create: async () => new Widget('custom'),
    });
    const loader = createLoader(override);

    expect((await loader.load({ type: widgetType, source: 'k.widget' })).name).toBe('custom');
    expect(loader.hasAssetType('test.widget')).toBe(false);
    loader.destroy();
  });

  it('keeps the static format reachable after lazy installation of an alternative', async () => {
    const alternate = testAssetType<string, Widget>({
      id: 'test.other',
      extensions: ['other'],
      token: Widget,
      acquires: false,
      create: async () => new Widget('other'),
    });
    const loader = createLoader();
    expect((await loader.load({ type: alternate, source: 'a.other' })).name).toBe('other');
    expect(() => loader.get({ type: Widget, source: 'a.json' })).toThrow(/ambiguous/);
    expect((await loader.load({ type: Widget, source: 'b.widget' })).name).toBe('b.widget');
    expect((await loader.load({ type: Widget, source: 'b.other' })).name).toBe('other');
    expect((await loader.load({ type: widgetType, source: 'b.other' })).name).toBe('b.other');
    expect((await loader.load(new AssetRef<Widget>(Widget, 'c.other'))).name).toBe('other');
    loader.variants.define('logical.widget', [{ source: 'chosen.other' }]);
    const variant = new AssetRef<Widget>(Widget, 'logical.widget');
    expect((await loader.load(variant)).name).toBe('other');
    expect(loader._assetReference(variant)).toMatchObject({ $type: 'test.other', source: 'logical.widget' });
    expect(loader.resolveExtensionType('other')).toBeUndefined();
    loader.destroy();
  });

  it('installs a dependency type a factory names', async () => {
    const outer = testAssetType<string, Widget>({
      id: 'test.outer',
      acquires: false,
      create: async (_source, context) => context.dependencies.load({ type: widgetType, source: 'inner.widget' }),
    });
    const loader = createLoader();

    expect((await loader.load({ type: outer, source: 'outer' })).name).toBe('inner.widget');
    expect(loader.hasAssetType('test.widget')).toBe(true);
    loader.destroy();
  });

  it('builds one factory per application', async () => {
    const createFactory = vi.spyOn(widgetType, 'createFactory');
    const first = createLoader();
    const second = createLoader();

    await first.load({ type: widgetType, source: 'g.widget' });
    await first.load({ type: widgetType, source: 'h.widget' });
    await second.load({ type: widgetType, source: 'g.widget' });

    expect(createFactory).toHaveBeenCalledTimes(2);
    createFactory.mockRestore();
    first.destroy();
    second.destroy();
  });
});

describe('path-backed AssetRef', () => {
  it('is idle until a loader claims it, then resolves through the type it names', async () => {
    const ref = new AssetRef(widgetType, 'i.widget');
    const loader = createLoader();

    expect(ref.state).toBe('idle');

    const widget = await loader.load(ref);

    expect(widget).toBeInstanceOf(Widget);
    expect(ref.value).toBe(widget);
    expect(ref.ready).toBe(true);
    loader.destroy();
  });

  it('loads inside a named group with the resource type inferred', async () => {
    const loader = createLoader();
    const { widget } = await loader.load({ widget: new AssetRef(widgetType, 'j.widget') });

    expect(widget.name).toBe('j.widget');
    loader.destroy();
  });

  it('names its type by a class that declares one, and refuses a class that only inherits it', async () => {
    const loader = createLoader();
    const ref = new AssetRef(Widget, 'n.widget');

    expect(ref.state).toBe('idle');
    expect((await loader.load(ref)).name).toBe('n.widget');
    expect(() => new AssetRef(SubWidget, 'o.widget')).toThrow('SubWidget declares no asset type of its own');
    loader.destroy();
  });

  it('a loader-created ref keeps its loading state', () => {
    expect(new AssetRef<number>().state).toBe('loading');
  });
});

/** A concrete asset type class, named directly instead of through a singleton instance. */
class GizmoAssetType extends AssetType<string, Widget> {
  public static created = 0;
  public readonly id = 'test.gizmo';
  public override readonly extensions = ['gizmo'];

  public constructor() {
    super();
    GizmoAssetType.created++;
  }

  public override unacquiredSource(): { readonly source: string } {
    return { source: '' };
  }

  public createFactory(): AssetFactory<string, Widget> {
    return { create: (_source, context) => Promise.resolve(new Widget(`gizmo:${context.source}`)) };
  }
}

class ConfiguredAssetType extends GizmoAssetType {
  public constructor(public readonly prefix: string) {
    super();
  }
}

describe('asset type classes as references', () => {
  it('install one instance per application on first use, without claiming suffixes', async () => {
    const before = GizmoAssetType.created;
    const loader = createLoader();
    const first = await loader.load({ type: GizmoAssetType, source: 'a.gizmo' });
    const second = await loader.load({ type: GizmoAssetType, source: 'b.gizmo' });

    expect(first.name).toBe('gizmo:a.gizmo');
    expect(second.name).toBe('gizmo:b.gizmo');
    expect(GizmoAssetType.created - before).toBe(1);
    expect(loader.hasAssetType('test.gizmo')).toBe(true);
    expect(loader.resolveExtensionType('gizmo')).toBeUndefined();
    loader.destroy();
  });

  it('share the resource a request naming the type by instance or id loads', async () => {
    const loader = createLoader();
    const byClass = await loader.load({ type: GizmoAssetType, source: 'c.gizmo' });

    expect(await loader.load({ type: 'test.gizmo', source: 'c.gizmo' })).toBe(byClass);
    loader.destroy();
  });

  it('apply the same override rules to path-backed references naming them', async () => {
    class OtherGizmoAssetType extends AssetType<string, Widget> {
      public readonly id = 'test.gizmo';

      public override unacquiredSource(): { readonly source: string } {
        return { source: '' };
      }

      public createFactory(): AssetFactory<string, Widget> {
        return { create: () => Promise.resolve(new Widget('other')) };
      }
    }

    const compatible = createLoader(new ConfiguredAssetType('configured'));
    const incompatible = createLoader(new OtherGizmoAssetType());

    expect((await compatible.load(new AssetRef(GizmoAssetType, 'p.gizmo'))).name).toBe('gizmo:p.gizmo');
    await expect(async () => incompatible.load(new AssetRef(GizmoAssetType, 'q.gizmo'))).rejects.toThrow(
      'installed on this application as OtherGizmoAssetType, which neither extends GizmoAssetType',
    );
    compatible.destroy();
    incompatible.destroy();
  });

  it('defer to the type the application installed under the same id', async () => {
    const installed = new GizmoAssetType();
    const loader = createLoader(installed);
    const viaClass = await loader.load({ type: GizmoAssetType, source: 'd.gizmo' });

    expect(viaClass).toBe(await loader.load({ type: installed, source: 'd.gizmo' }));
    expect(loader.resolveExtensionType('gizmo')).toBe('test.gizmo');
    loader.destroy();
  });

  it('reject a class that needs constructor arguments', () => {
    const loader = createLoader();

    // @ts-expect-error - a class that needs constructor arguments is rejected at compile time too.
    expect(() => loader.load({ type: ConfiguredAssetType, source: 'e.gizmo' })).toThrow(
      'ConfiguredAssetType takes constructor arguments, so it cannot name an asset type by itself',
    );
    loader.destroy();
  });

  it('name path-backed references and catalog entries, which install the type in the adopting application', async () => {
    const loader = createLoader();
    const ref = new AssetRef(GizmoAssetType, 'f.gizmo');
    const catalog = Assets.from({ gizmo: { type: GizmoAssetType, source: 'g.gizmo' }, widget: { type: widgetType, source: 'h.widget' } });

    expect((await loader.load(ref)).name).toBe('gizmo:f.gizmo');

    const loaded = await loader.load(catalog);

    expect(loaded.gizmo.name).toBe('gizmo:g.gizmo');
    expect(loaded.widget.name).toBe('h.widget');
    expect(loader.get({ type: GizmoAssetType, source: 'f.gizmo' }).value).toBe(ref.value);
    loader.destroy();
  });
});
