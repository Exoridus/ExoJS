import { describe, expect, it, vi } from 'vitest';

import { AssetRef } from '#assets/AssetRef';
import { type AnyAssetType } from '#assets/AssetType';
import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#extensions/materialize';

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
