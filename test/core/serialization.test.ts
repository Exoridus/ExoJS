import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Loadable, Loader } from '#assets/Loader';
import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import { SceneNode } from '#core/SceneNode';
import { Prefab } from '#core/serialization/Prefab';
import { defaultSerializationRegistry, registerSerializer, SerializationRegistry } from '#core/serialization/SerializationRegistry';
import { _resetDefaultSerializers, deserializeInto, deserializeTree, serializeTree } from '#core/serialization/serialize';
import { SERIALIZATION_VERSION, type SerializedNode, type SerializedScene } from '#core/serialization/types';
import { Signal } from '#core/Signal';
import { Time } from '#core/units';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Mesh } from '#rendering/mesh/Mesh';
import { Graphics } from '#rendering/primitives/Graphics';
import { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
import { Sprite } from '#rendering/sprite/Sprite';
import { BitmapText, type BmFontData } from '#rendering/text/BitmapText';
import { BmFont } from '#rendering/text/BmFont';
import type { GlyphAtlas } from '#rendering/text/GlyphAtlas';
import type { GlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { resetDefaultGlyphAtlasPool } from '#rendering/text/GlyphAtlasPool';
import { Text } from '#rendering/text/Text';
import type { GlyphInfo } from '#rendering/text/types';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';
import { Video } from '#rendering/video/Video';
import { Button } from '#ui/Button';
import { DockContainer } from '#ui/DockContainer';
import { Label } from '#ui/Label';
import { Panel } from '#ui/Panel';
import { ProgressBar } from '#ui/ProgressBar';
import { ScrollContainer } from '#ui/ScrollContainer';
import { Stack } from '#ui/Stack';

/** Build a canvas-backed texture with known dimensions (matches the unit-test convention). */
const createTexture = (width: number, height: number): Texture => {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  return new Texture(canvas);
};

// Text uses GlyphAtlasPool internally; inject a mock pool so Text construction
// works without a real canvas 2D context (mirrors test/rendering/text/text.test.ts).
const fixedGlyphInfo: GlyphInfo = {
  x: 0,
  y: 0,
  width: 8,
  height: 16,
  advance: 10,
  ascent: 13,
  page: 0,
  uvLeft: 0,
  uvTop: 0,
  uvRight: 0.01,
  uvBottom: 0.02,
};
const mockPage = {
  texture: {
    width: 1024,
    height: 1024,
    version: 1,
    source: null,
    scaleMode: 0,
    wrapMode: 0,
    premultiplyAlpha: false,
    generateMipMap: false,
    flipY: false,
    addDestroyListener: () => mockPage.texture,
    removeDestroyListener: () => mockPage.texture,
    destroy: () => {},
  },
  index: 0,
  mode: 'sdf' as const,
};
const mockAtlas: Partial<GlyphAtlas> = {
  getGlyph: vi.fn(() => fixedGlyphInfo),
  pages: [mockPage] as unknown as GlyphAtlas['pages'],
  mode: 'sdf',
  clear: vi.fn(),
  onCleared: new Signal(),
};
const mockPool = { getAtlas: vi.fn(() => mockAtlas) };

beforeEach(() => resetDefaultGlyphAtlasPool(mockPool as unknown as GlyphAtlasPool));
afterEach(() => resetDefaultGlyphAtlasPool());

// Tests here register serializers on the process-wide default registry and lazy-init
// the core serializers; reset both module states after each test so registrations do
// not leak into sibling suites (e.g. the `Marker` custom-serializer test).
afterEach(_resetDefaultSerializers);

/**
 * Minimal {@link Loader} stand-in implementing the methods the
 * serialization context calls - keeps the round-trip tests free of real asset
 * loading while exercising the exact asset-reference wiring.
 */
const fakeLoader = (entries: ReadonlyArray<{ type: Loadable; source: string; resource: object }>): Loader =>
  ({
    keyFor(resource: object) {
      const hit = entries.find(entry => entry.resource === resource);

      return hit ? { type: hit.type, source: hit.source } : null;
    },
    _assetReference(resource: object) {
      const hit = entries.find(entry => entry.resource === resource);

      return hit ? { kind: 'request', $type: hit.type === BmFont ? 'bmFont' : 'texture', source: hit.source } : null;
    },
    _matchesAssetType(type: Loadable, id: string) {
      return id === (type === BmFont ? 'bmFont' : 'texture');
    },
    _peekResource(type: Loadable, source: string) {
      const hit = entries.find(entry => entry.type === type && entry.source === source);

      return hit ? hit.resource : null;
    },
  }) as unknown as Loader;

describe('serialization — registry', () => {
  it('resolves a registered type by name and by node (prototype walk)', () => {
    const registry = new SerializationRegistry();
    const serializer = { write: () => ({}), read: () => new Container() };

    registry.register('Container', Container, serializer);

    expect(registry.hasType('Container')).toBe(true);
    expect(registry.resolveByName('Container')?.serializer).toBe(serializer);
    // A subclass with no own registration inherits the nearest base serializer.
    class MyContainer extends Container {}
    expect(registry.resolveByNode(new MyContainer())?.typeName).toBe('Container');
  });

  it('throws when a type name is re-registered for a different constructor', () => {
    const registry = new SerializationRegistry();

    registry.register('Thing', Container, { write: () => ({}), read: () => new Container() });

    expect(() => registry.register('Thing', Sprite, { write: () => ({}), read: () => new Sprite(null) })).toThrow(/already registered/);
  });
});

describe('serialization — common fields round-trip', () => {
  it('omits defaults and restores transform/visual state', () => {
    const node = new Container();

    node.name = 'world';
    node.setPosition(100, 50);
    node.setRotation(45);
    node.setScale(2, 3);
    node.setSkew(10, 0);
    node.setOrigin(4, 5);
    node.visible = false;
    node.zIndex = 7;
    node.cullable = false;

    const data = serializeTree(node);

    expect(data).toMatchObject({
      type: 'Container',
      name: 'world',
      x: 100,
      y: 50,
      rotation: 45,
      scaleX: 2,
      scaleY: 3,
      shearX: 10,
      originX: 4,
      originY: 5,
      visible: false,
      zIndex: 7,
      cullable: false,
    });
    // Default shearY is omitted.
    expect(data.shearY).toBeUndefined();

    const restored = deserializeTree(data) as Container;

    expect(restored.name).toBe('world');
    expect(restored.x).toBe(100);
    expect(restored.y).toBe(50);
    expect(restored.rotation).toBe(45);
    expect(restored.scale.x).toBe(2);
    expect(restored.scale.y).toBe(3);
    expect(restored.skewX).toBe(10);
    expect(restored.origin.x).toBe(4);
    expect(restored.origin.y).toBe(5);
    expect(restored.visible).toBe(false);
    expect(restored.zIndex).toBe(7);
    expect(restored.cullable).toBe(false);
  });

  it('serializes a default node to just its type tag', () => {
    expect(serializeTree(new Container())).toEqual({ type: 'Container' });
  });
});

describe('serialization — Container children', () => {
  it('round-trips a nested tree preserving order and depth', () => {
    const root = new Container();
    const child = new Container();

    child.name = 'child';
    child.setPosition(10, 20);
    root.addChild(child);
    root.addChild(new Container());

    const data = serializeTree(root);
    const restored = deserializeTree(data) as Container;

    expect(restored.children).toHaveLength(2);
    const [first] = restored.children;
    expect(first.name).toBe('child');
    expect(first.x).toBe(10);
    expect(first.y).toBe(20);
  });
});

describe('serialization — Sprite', () => {
  it('round-trips tint, blend mode and texture reference via the loader', () => {
    const texture = createTexture(64, 48);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);

    const sprite = new Sprite(texture);
    sprite.tint = new Color(255, 0, 0, 0.5);
    sprite.blendMode = BlendModes.Additive;

    const data = serializeTree(sprite, loader);

    expect(data.type).toBe('Sprite');
    expect(data.texture).toEqual({ $type: 'texture', source: 'hero.png' });
    expect(data.tint).toEqual([255, 0, 0, 0.5]);
    expect(data.blendMode).toBe(BlendModes.Additive);

    const restored = deserializeTree(data, loader, undefined, 2) as Sprite;

    expect(restored.texture).toBe(texture);
    expect(restored.tint.r).toBe(255);
    expect(restored.tint.g).toBe(0);
    expect(restored.tint.a).toBe(0.5);
    expect(restored.blendMode).toBe(BlendModes.Additive);
  });

  it('emits a sub-frame only for spritesheet regions and restores it', () => {
    const texture = createTexture(128, 128);
    const loader = fakeLoader([{ type: Texture, source: 'sheet.png', resource: texture }]);

    const sprite = new Sprite(texture);
    sprite.setTextureFrame(new Rectangle(32, 0, 32, 32));

    const data = serializeTree(sprite, loader);
    expect(data.frame).toEqual([32, 0, 32, 32]);

    const restored = deserializeTree(data, loader, undefined, 2) as Sprite;
    expect(restored.textureFrame.x).toBe(32);
    expect(restored.textureFrame.width).toBe(32);
  });

  it('omits an unkeyed texture reference', () => {
    const texture = createTexture(8, 8);
    const sprite = new Sprite(texture);

    // No loader → texture is unkeyed → reference omitted, no throw.
    const data = serializeTree(sprite);
    expect(data.texture).toBeUndefined();
  });
});

describe('serialization — Text', () => {
  it('round-trips the string and non-default style fields', () => {
    const text = new Text('Score: 0', { fontSize: 24, fontFamily: 'Roboto', fillColor: new Color(10, 20, 30, 1) });

    const data = serializeTree(text);

    expect(data.type).toBe('Text');
    expect(data.text).toBe('Score: 0');
    expect(data.style).toMatchObject({ fontSize: 24, fontFamily: 'Roboto', fillColor: [10, 20, 30, 1] });

    const restored = deserializeTree(data) as Text;

    expect(restored.text).toBe('Score: 0');
    expect(restored.style.fontSize).toBe(24);
    expect(restored.style.fontFamily).toBe('Roboto');
    expect(restored.style.fillColor.r).toBe(10);
  });

  // `TextOptions` is a flat merge of style and layout options, so the node has
  // to split them itself - otherwise `fontSize` and a live `Color` end up
  // inside a `layout` block that claims a structure the type does not have.
  it('writes a layout block holding layout keys only, never style keys', () => {
    const text = new Text('Wrapped', {
      fontSize: 24,
      fillColor: new Color(10, 20, 30, 1),
      outlineWidth: 2,
      maxWidth: 120,
      letterSpacing: 3,
      whiteSpace: 'pre',
    });

    expect(Object.keys(text.layout).sort()).toEqual(['letterSpacing', 'maxWidth', 'whiteSpace']);

    const data = serializeTree(text);

    expect(data.layout).toEqual({ maxWidth: 120, letterSpacing: 3, whiteSpace: 'pre' });

    // The style half is not lost - it is written where it belongs.
    expect(data.style).toMatchObject({ fontSize: 24, outlineWidth: 2 });

    const restored = deserializeTree(data) as Text;

    expect(restored.layout).toEqual({ maxWidth: 120, letterSpacing: 3, whiteSpace: 'pre' });
    expect(restored.style.fontSize).toBe(24);
    expect(restored.style.outlineWidth).toBe(2);
  });

  it('omits the layout block entirely when only style options are given', () => {
    const data = serializeTree(new Text('Plain', { fontSize: 24, fillColor: new Color(1, 2, 3, 1) }));

    expect(data.layout).toBeUndefined();
  });
});

describe('serialization — custom serializer', () => {
  it('supports registering a subclass serializer on the default registry', () => {
    class Marker extends SceneNode {
      public kind = 'spawn';
    }

    registerSerializer('Marker', Marker, {
      write: node => ({ kind: node.kind }),
      read: data => {
        const marker = new Marker();
        marker.kind = String(data.kind);

        return marker;
      },
    });

    const marker = new Marker();
    marker.kind = 'checkpoint';
    marker.setPosition(5, 6);

    const data = serializeTree(marker);
    expect(data).toMatchObject({ type: 'Marker', kind: 'checkpoint', x: 5, y: 6 });

    const restored = deserializeTree(data) as Marker;
    expect(restored.kind).toBe('checkpoint');
    expect(restored.x).toBe(5);
  });

  it('registers app-scoped without leaking into the global registry', () => {
    class AppOnly extends SceneNode {
      public tag = 'app';
    }

    // `app.serializers` is a SerializationRegistry chained to the global one;
    // construct that directly to keep the test free of a full Application.
    const appSerializers = new SerializationRegistry(defaultSerializationRegistry);
    const serializer = {
      write: (node: AppOnly) => ({ tag: node.tag }),
      read: () => new AppOnly(),
    };

    registerSerializer('AppOnly', AppOnly, serializer, appSerializers);

    // The app-scoped registry resolves it, but the global registry does not.
    expect(appSerializers.hasType('AppOnly')).toBe(true);
    expect(appSerializers.resolveByName('AppOnly')?.serializer).toBe(serializer);
    expect(defaultSerializationRegistry.hasType('AppOnly')).toBe(false);
  });
});

describe('serialization — default-registry reset', () => {
  it('clears the lazily-registered core serializers until the next use', () => {
    // serializeTree lazy-registers the core serializers on the global registry.
    serializeTree(new Container());
    expect(defaultSerializationRegistry.hasType('Container')).toBe(true);

    _resetDefaultSerializers();
    expect(defaultSerializationRegistry.hasType('Container')).toBe(false);

    // The next serialize re-arms the latch and re-registers the core serializers.
    serializeTree(new Container());
    expect(defaultSerializationRegistry.hasType('Container')).toBe(true);
  });
});

describe('serialization — errors & version', () => {
  it('stamps the current version on a serialized scene shape', () => {
    expect(SERIALIZATION_VERSION).toBe(5);
  });

  it('throws on an unknown type during deserialize', () => {
    expect(() => deserializeTree({ type: 'NopeNode' } as SerializedNode)).toThrow(/No serializer registered for type/);
  });
});

describe('serialization — Scene entry point', () => {
  it('round-trips the scene root subtree via Scene.serialize/deserialize', () => {
    const scene = new Scene();
    const hud = new Container();

    hud.name = 'hud';
    hud.setPosition(3, 4);
    scene.addChild(hud);

    const data = scene.serialize();

    expect(data.version).toBe(SERIALIZATION_VERSION);
    expect(data.root.type).toBe('Container');

    const target = new Scene();

    target.deserialize(data);

    expect(target.root.children).toHaveLength(1);
    expect(target.root.children[0].name).toBe('hud');
    expect(target.root.children[0].x).toBe(3);

    scene.destroy();
    target.destroy();
  });

  it('clears existing root children before applying deserialized state', () => {
    const scene = new Scene();

    scene.addChild(new Container());
    scene.addChild(new Container());
    scene.deserialize({ version: SERIALIZATION_VERSION, root: { type: 'Container' } });

    expect(scene.root.children).toHaveLength(0);
    scene.destroy();
  });

  it.each([undefined, 0, 1, 2, 3])('rejects scene and prefab format %s before reading nodes', version => {
    const data = { version, root: { type: 'Container', children: [{ type: 'Text', style: { outlineWidth: 0.5 } }] } };
    expect(() => new Scene().deserialize(data as Parameters<Scene['deserialize']>[0])).toThrow(/requires version 4/);
    expect(() => Prefab.fromJSON(data)).toThrow(/requires version 4/);
  });

  it('rejects a document newer than the supported version', () => {
    const scene = new Scene();

    expect(() => scene.deserialize({ version: 999, root: { type: 'Container' } })).toThrow(/newer than/);
    scene.destroy();
  });

  it('leaves the existing root subtree intact when a child fails to deserialize', () => {
    const scene = new Scene();
    const existing = new Container();

    scene.addChild(existing);

    expect(() =>
      scene.deserialize({
        version: SERIALIZATION_VERSION,
        root: { type: 'Container', children: [{ type: 'Container' }, { type: 'NopeNode' }] },
      } as SerializedScene),
    ).toThrow(/No serializer registered for type/);

    expect(scene.root.children).toEqual([existing]);
    scene.destroy();
  });

  it('releases staged labels after each failed replacement without changing the existing root', () => {
    const scene = new Scene();
    const existing = new Container();
    const listeners = mockAtlas.onCleared!.count;

    scene.root.name = 'original';
    scene.addChild(existing);

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        expect(() =>
          scene.deserialize({
            version: SERIALIZATION_VERSION,
            root: { type: 'Container', name: 'replacement', children: [{ type: 'Label', text: 'ABC' }, { type: 'NopeNode' }] },
          }),
        ).toThrow(/No serializer registered for type/);

        expect(scene.root.children).toEqual([existing]);
        expect(scene.root.name).toBe('original');
        expect(mockAtlas.onCleared!.count).toBe(listeners);
      }
    } finally {
      scene.destroy();
    }
  });

  it('preserves both scene trees when reading the UI fails after the world was prepared', () => {
    const scene = new Scene();
    const world = new Container();
    const ui = new Container();
    const listeners = mockAtlas.onCleared!.count;

    scene.root.addChild(world);
    scene.ui.addChild(ui);
    scene.root.x = 7;
    scene.ui.x = 11;

    try {
      expect(() =>
        scene.deserialize({
          version: SERIALIZATION_VERSION,
          root: { type: 'Container', x: 70, children: [{ type: 'Label', text: 'world' }] },
          ui: { type: 'UIRoot', x: 110, children: [{ type: 'Label', text: 'ui' }, { type: 'NopeNode' }] },
        }),
      ).toThrow(/No serializer registered for type/);

      expect(scene.root.children).toEqual([world]);
      expect(scene.ui.children).toEqual([ui]);
      expect(scene.root.x).toBe(7);
      expect(scene.ui.x).toBe(11);
      expect(mockAtlas.onCleared!.count).toBe(listeners);
    } finally {
      scene.destroy();
    }
  });

  it('does not materialize the UI layer for a document that fails to read', () => {
    const scene = new Scene();
    const existing = new Container();

    scene.addChild(existing);

    try {
      expect(() =>
        scene.deserialize({
          version: SERIALIZATION_VERSION,
          root: { type: 'Container', children: [{ type: 'Container' }] },
          ui: { type: 'UIRoot', children: [{ type: 'NopeNode' }] },
        }),
      ).toThrow(/No serializer registered for type/);

      expect(scene._peekUI()).toBeNull();
      expect(scene.root.children).toEqual([existing]);
    } finally {
      scene.destroy();
    }
  });
});

describe('serialization failure ownership', () => {
  it('rolls back a failed recursive read even when its caller returns a fallback', () => {
    const listeners = mockAtlas.onCleared!.count;
    const failure = new Error('nested read failed');
    let failedChild: SceneNode | undefined;

    class ReadFailure extends Container {}
    class Fallback extends Container {}

    registerSerializer('ReadFailure', ReadFailure, {
      write: () => ({}),
      read: (_data, ctx) => {
        failedChild = ctx.readNode({ type: 'Label', text: 'discard' });

        throw failure;
      },
    });
    registerSerializer('Fallback', Fallback, {
      write: () => ({}),
      read: (_data, ctx) => {
        const node = new Fallback();

        node.addChild(ctx.readNode({ type: 'Label', text: 'keep' }) as Label);

        try {
          ctx.readNode({ type: 'ReadFailure' });
        } catch (error) {
          expect(error).toBe(failure);
        }

        return node;
      },
    });

    const fallback = deserializeTree({ type: 'Fallback' }) as Fallback;

    try {
      expect(failedChild?.destroyed).toBe(true);
      expect(fallback.children).toHaveLength(1);
      expect(fallback.children[0]!.destroyed).toBe(false);
      expect((fallback.children[0] as Label).text).toBe('keep');
      expect(mockAtlas.onCleared!.count).toBe(listeners + 1);
    } finally {
      fallback.destroy();
    }

    expect(mockAtlas.onCleared!.count).toBe(listeners);
  });

  it.each(['Container', 'Panel', 'ScrollContainer', 'Stack', 'DockContainer', 'UIRoot'])(
    'destroys an unfinished %s and its descendants when a nested read fails',
    type => {
      const listeners = mockAtlas.onCleared!.count;
      const failure = new Error('child read failed');
      const created: Label[] = [];
      const ancestors: Container[] = [];

      class AllocatedLabel extends Label {}
      class ReadFailure extends Container {}

      registerSerializer('AllocatedLabel', AllocatedLabel, {
        write: () => ({}),
        read: () => {
          const node = new AllocatedLabel('ABC');

          created.push(node);

          return node;
        },
      });
      registerSerializer('ReadFailure', ReadFailure, {
        write: () => ({}),
        read: () => {
          let parent = created[0]!.parent;

          while (parent !== null) {
            ancestors.push(parent);
            parent = parent.parent;
          }

          throw failure;
        },
      });

      expect(() => deserializeTree({ type, children: [{ type: 'AllocatedLabel' }, { type: 'ReadFailure' }] })).toThrow(failure);
      expect(created).toHaveLength(1);
      expect(ancestors.length).toBeGreaterThan(0);
      expect(created[0]!.destroyed).toBe(true);
      expect(ancestors.every(parent => parent.destroyed)).toBe(true);
      expect(mockAtlas.onCleared!.count).toBe(listeners);
    },
  );

  it('releases a decoded child that Graphics rejects before attaching it', () => {
    const listeners = mockAtlas.onCleared!.count;
    let child: Label | undefined;

    class AllocatedLabel extends Label {}

    registerSerializer('AllocatedLabel', AllocatedLabel, {
      write: () => ({}),
      read: () => {
        child = new AllocatedLabel('ABC');

        return child;
      },
    });

    expect(() => deserializeTree({ type: 'Graphics', children: [{ type: 'AllocatedLabel' }] })).toThrow(
      'Graphics can only contain Mesh children.',
    );
    expect(child?.destroyed).toBe(true);
    expect(mockAtlas.onCleared!.count).toBe(listeners);
  });

  it('preserves the read error and releases every staged sibling when a teardown throws', () => {
    const failure = new Error('read failed');
    const created: Container[] = [];
    const root = new Container();

    class ThrowingCleanup extends Container {
      public override destroy(): void {
        super.destroy();

        throw new Error('teardown failed');
      }
    }

    class ReadFailure extends Container {}

    registerSerializer('ThrowingCleanup', ThrowingCleanup, {
      write: () => ({}),
      read: () => {
        const node = new ThrowingCleanup();

        created.push(node);

        return node;
      },
    });
    registerSerializer('ReadFailure', ReadFailure, {
      write: () => ({}),
      read: () => {
        throw failure;
      },
    });

    try {
      expect(() =>
        deserializeInto(root, {
          type: 'Container',
          children: [{ type: 'ThrowingCleanup' }, { type: 'ThrowingCleanup' }, { type: 'ReadFailure' }],
        }),
      ).toThrow(failure);
      expect(created.map(node => node.destroyed)).toEqual([true, true]);
    } finally {
      root.destroy();
    }
  });

  it.each(['tree', 'prefab', 'container'] as const)('cleans up completed recursive reads when a custom serializer throws (%s)', entry => {
    const listeners = mockAtlas.onCleared!.count;
    const failure = new Error('custom read failed');
    const destination = new Container();
    let child: SceneNode | undefined;

    class ReadFailure extends Container {}

    registerSerializer('ReadFailure', ReadFailure, {
      write: () => ({}),
      read: (_data, ctx) => {
        child = ctx.readNode({ type: 'Label', text: 'ABC' });

        throw failure;
      },
    });

    const data: SerializedNode = { type: 'ReadFailure' };

    const attempt = (): void => {
      if (entry === 'tree') {
        deserializeTree(data);
      } else if (entry === 'prefab') {
        Prefab.fromJSON({ version: SERIALIZATION_VERSION, root: data }).instantiate();
      } else {
        deserializeInto(destination, { type: 'Container', children: [data] });
      }
    };

    try {
      expect(attempt).toThrow(failure);
      expect(child?.destroyed).toBe(true);
      expect(mockAtlas.onCleared!.count).toBe(listeners);
    } finally {
      destination.destroy();
    }
  });
});

describe('serialization — RenderNode interaction flags', () => {
  it('round-trips interaction flags and a Rectangle clipShape', () => {
    const node = new Container();

    node.interactive = true;
    node.draggable = true;
    node.focusable = true;
    node.tabIndex = 3;
    node.cursor = 'pointer';
    node.clip = true;
    node.clipShape = new Rectangle(0, 0, 50, 40);
    node.preserveDrawOrder = true;
    node.cacheAsTexture = true;

    const data = serializeTree(node);

    expect(data).toMatchObject({
      interactive: true,
      draggable: true,
      focusable: true,
      tabIndex: 3,
      cursor: 'pointer',
      clip: true,
      preserveDrawOrder: true,
      cacheAsTexture: true,
      clipShape: [0, 0, 50, 40],
    });

    const restored = deserializeTree(data) as Container;

    expect(restored.interactive).toBe(true);
    expect(restored.draggable).toBe(true);
    expect(restored.focusable).toBe(true);
    expect(restored.tabIndex).toBe(3);
    expect(restored.cursor).toBe('pointer');
    expect(restored.clip).toBe(true);
    expect(restored.preserveDrawOrder).toBe(true);
    expect(restored.cacheAsTexture).toBe(true);
    expect(restored.clipShape).toBeInstanceOf(Rectangle);
    expect((restored.clipShape as Rectangle).width).toBe(50);
  });
});

describe('serialization — Mesh', () => {
  it('round-trips vertex/index/uv/colour arrays', () => {
    const mesh = new Mesh({
      vertices: new Float32Array([0, 0, 10, 0, 10, 10]),
      indices: new Uint16Array([0, 1, 2]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1]),
      colors: new Uint32Array([0xffffffff, 0xff00ff00, 0xffff0000]),
    });

    const data = serializeTree(mesh);

    expect(data.type).toBe('Mesh');
    expect(data.vertices).toEqual([0, 0, 10, 0, 10, 10]);
    expect(data.indices).toEqual([0, 1, 2]);

    const restored = deserializeTree(data) as Mesh;

    expect(Array.from(restored.vertices)).toEqual([0, 0, 10, 0, 10, 10]);
    expect(Array.from(restored.indices ?? [])).toEqual([0, 1, 2]);
    expect(Array.from(restored.colors ?? [])).toEqual([0xffffffff, 0xff00ff00, 0xffff0000]);
  });
});

describe('serialization — Graphics', () => {
  it('round-trips as a Graphics with its baked mesh children', () => {
    const graphics = new Graphics();

    graphics.fillColor = new Color(255, 0, 0, 1);
    graphics.drawRoundedRectangle(0, 0, 40, 20, 4);

    const data = serializeTree(graphics);

    expect(data.type).toBe('Graphics');

    const restored = deserializeTree(data) as Graphics;

    expect(restored).toBeInstanceOf(Graphics);
    expect(restored.children.length).toBe(graphics.children.length);
  });
});

describe('serialization — NineSliceSprite', () => {
  it('round-trips slices/border/modes/size + texture ref', () => {
    const texture = createTexture(48, 48);
    const loader = fakeLoader([{ type: Texture, source: 'panel.png', resource: texture }]);
    const ns = new NineSliceSprite(texture, { slices: { top: 16, bottom: 16, left: 16, right: 16 }, width: 100, height: 80 });

    const data = serializeTree(ns, loader);

    expect(data.type).toBe('NineSliceSprite');
    expect(data.texture).toEqual({ $type: 'texture', source: 'panel.png' });
    expect(data.slices).toEqual({ top: 16, bottom: 16, left: 16, right: 16 });
    expect(data.width).toBe(100);

    const restored = deserializeTree(data, loader) as NineSliceSprite;

    expect(restored.width).toBe(100);
    expect(restored.height).toBe(80);
    expect(restored.slices.top).toBe(16);
  });
});

describe('serialization — RepeatingSprite', () => {
  it('round-trips modes/fits/offsets/size + texture ref', () => {
    const texture = createTexture(32, 32);
    const loader = fakeLoader([{ type: Texture, source: 'tile.png', resource: texture }]);
    const rs = new RepeatingSprite(texture, { width: 128, height: 64, offsetX: 8, modeX: 'mirror-repeat' });

    const data = serializeTree(rs, loader);

    expect(data.type).toBe('RepeatingSprite');
    expect(data.modeX).toBe('mirror-repeat');
    expect(data.offsetX).toBe(8);

    const restored = deserializeTree(data, loader) as RepeatingSprite;

    expect(restored.modeX).toBe('mirror-repeat');
    expect(restored.width).toBe(128);
    expect(restored.offsetX).toBe(8);
  });
});

describe('serialization — AnimatedSprite', () => {
  it('round-trips clips + active clip + playing state', () => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      run: { frames: [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)], fps: 10 },
    });

    sprite.play('run');

    const data = serializeTree(sprite, loader);

    expect(data.type).toBe('AnimatedSprite');
    expect(data.currentClip).toBe('run');
    expect(data.playing).toBe(true);

    const restored = deserializeTree(data, loader) as AnimatedSprite;

    expect(restored.currentClip).toBe('run');
    expect(restored.playing).toBe(true);
    expect(() => restored.play('run')).not.toThrow();
  });

  it('round-trips per-frame frameDurations', () => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      idle: {
        frames: [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)],
        frameDurations: [Time.seconds(0.1), Time.seconds(0.3)],
      },
    });

    const data = serializeTree(sprite, loader);
    const restored = deserializeTree(data, loader) as AnimatedSprite;

    restored.play('idle');
    restored.update(100 / 1000);
    expect(restored.currentFrame).toBe(1);

    // Frame 1 holds 300ms (frameDurations), not the 100ms it would hold at
    // the default 12fps if frameDurations had been lost in the round-trip.
    restored.update(100 / 1000);
    expect(restored.currentFrame).toBe(1);
  });

  it('round-trips per-frame frameOffsets', () => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      punch: {
        frames: [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)],
        frameOffsets: [
          { x: 0, y: 0 },
          { x: 4, y: -2 },
        ],
      },
    });

    const data = serializeTree(sprite, loader);
    const restored = deserializeTree(data, loader) as AnimatedSprite;

    restored.play('punch');
    expect(restored.getLocalBounds().x).toBe(0);

    restored.update(100 / 1000);
    expect(restored.currentFrame).toBe(1);
    expect(restored.getLocalBounds().x).toBe(4);
    expect(restored.getLocalBounds().y).toBe(-2);
  });

  it('round-trips authored source dimensions without rescaling trimmed clips', () => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      idle: {
        frames: [new Rectangle(0, 0, 12, 10)],
        frameOffsets: [{ x: 58, y: 86 }],
        sourceSize: { width: 128, height: 128 },
      },
      walk: {
        frames: [new Rectangle(12, 0, 20, 12)],
        frameOffsets: [{ x: 54, y: 84 }],
        sourceSize: { width: 128, height: 128 },
      },
    });

    sprite.setAnchor(0.5, 0.75).setScale(2).play('idle');

    const data = serializeTree(sprite, loader);

    expect((data.clips as Record<string, { sourceSize: number[] }>).idle!.sourceSize).toEqual([128, 128]);

    const restored = deserializeTree(data, loader) as AnimatedSprite;

    restored.play('walk');

    expect(restored.origin.x).toBe(64);
    expect(restored.origin.y).toBe(96);
    expect(restored.scale.x).toBe(2);
    expect(restored.scale.y).toBe(2);
    sprite.destroy();
    restored.destroy();
  });

  it.each([1, 2, 3])('preserves derived pivots and display size in legacy version %s clips without sourceSize', version => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const data: SerializedNode = Object.freeze({
      type: 'AnimatedSprite',
      texture: 'hero.png',
      anchorX: 0.5,
      anchorY: 0.5,
      currentClip: 'idle',
      clips: {
        idle: { frames: [[0, 0, 12, 12]], frameOffsets: [[0, 0]] },
        walk: { frames: [[12, 0, 8, 12]], frameOffsets: [[8, 0]] },
      },
    });
    const sprite = deserializeTree(data, loader, undefined, version) as AnimatedSprite;

    expect(sprite.origin.x).toBe(6);
    expect(sprite.origin.y).toBe(6);
    sprite.play('walk');

    expect(sprite.origin.x).toBe(8);
    expect(sprite.origin.y).toBe(6);
    expect(sprite.width).toBe(12);
    expect(sprite.scale.x).toBe(1.5);

    const clips = serializeTree(sprite, loader).clips as Record<string, { sourceSize?: unknown }>;

    expect(clips.idle!.sourceSize).toBeUndefined();
    expect(clips.walk!.sourceSize).toBeUndefined();
    sprite.destroy();
  });

  it('round-trips a finite repeat count', () => {
    const texture = createTexture(64, 16);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      triple: {
        frames: [new Rectangle(0, 0, 16, 16), new Rectangle(16, 0, 16, 16)],
        fps: 10,
        repeat: 2,
      },
    });

    const data = serializeTree(sprite, loader);
    const restored = deserializeTree(data, loader) as AnimatedSprite;
    const completeSpy = vi.fn();

    restored.onComplete.add(completeSpy);
    restored.play('triple');

    // 2 frames @ 10fps = 100ms/frame; one full cycle is 200ms.
    restored.update(200 / 1000);
    expect(restored.playing).toBe(true);
    expect(completeSpy).not.toHaveBeenCalled();

    restored.update(200 / 1000);
    expect(restored.playing).toBe(false);
    expect(completeSpy).toHaveBeenCalledWith('triple');
  });
});

describe('serialization — anchor', () => {
  it('omits a default anchor and round-trips a non-default one', () => {
    const texture = createTexture(64, 32);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);

    expect(serializeTree(new Sprite(texture), loader).anchorX).toBeUndefined();

    const sprite = new Sprite(texture);

    sprite.setAnchor(0.5, 0.25);

    const data = serializeTree(sprite, loader);

    expect(data.anchorX).toBe(0.5);
    expect(data.anchorY).toBe(0.25);

    const restored = deserializeTree(data, loader, undefined, 2) as Sprite;

    expect(restored.anchor.x).toBe(0.5);
    expect(restored.anchor.y).toBe(0.25);
    expect(restored.origin.x).toBe(32);
    expect(restored.origin.y).toBe(8);
  });

  it.each([
    [0.5, 0.5, 0, 7],
    [0.5, 0.5, 7, 0],
    [0.5, 0.5, 0, 0],
    [0.5, 0, 0, 0],
    [0, 0.5, 0, 0],
    [0.5, 0.5, -2, 7],
    [0, 0, 0, 0],
  ] as const)('preserves explicit origin with anchor (%s, %s) at (%s, %s)', (ax, ay, x, y) => {
    const texture = createTexture(32, 48);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    let sprite = new Sprite(texture)
      .setTextureFrame(new Rectangle(0, 0, 20, 20))
      .setAnchor(ax, ay)
      .setOrigin(x, y);
    for (let iteration = 0; iteration < 2; iteration++) {
      const data = JSON.parse(JSON.stringify(serializeTree(sprite, loader))) as SerializedNode;
      expect(data.originX).toBe(ax || x ? x : undefined);
      expect(data.originY).toBe(ay || y ? y : undefined);
      sprite = deserializeTree(data, loader) as Sprite;
      expect([sprite.anchor.x, sprite.anchor.y, sprite.origin.x, sprite.origin.y]).toEqual([ax, ay, x, y]);
    }
    sprite.setTextureFrame(new Rectangle(0, 0, 12, 16));
    if (ax && ay) expect([sprite.origin.x, sprite.origin.y]).toEqual([6, 8]);
  });

  it('lets an explicitly stored origin win over the anchor it would derive', () => {
    const texture = createTexture(64, 32);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const data: SerializedNode = { type: 'Sprite', texture: 'hero.png', anchorX: 0.5, anchorY: 0.5, originX: 3, originY: 7 };

    const restored = deserializeTree(data, loader) as Sprite;

    // Writing the anchor re-derives the origin, so the read order decides:
    // the anchor is applied first and the recorded origin overwrites it.
    expect(restored.origin.x).toBe(3);
    expect(restored.origin.y).toBe(7);
    // The anchor still lands, so a later layout-box change re-derives from it.
    expect(restored.anchor.x).toBe(0.5);
    expect(restored.anchor.y).toBe(0.5);
  });

  it('keeps a deserialized AnimatedSprite anchored across differently-sized frames', () => {
    const texture = createTexture(128, 128);
    const loader = fakeLoader([{ type: Texture, source: 'hero.png', resource: texture }]);
    const sprite = new AnimatedSprite(texture, {
      big: { frames: [new Rectangle(0, 0, 64, 64)], fps: 10 },
      small: { frames: [new Rectangle(0, 64, 16, 16)], fps: 10 },
    });

    sprite.setAnchor(0.5);
    sprite.play('big');

    expect(sprite.origin.x).toBe(32);
    expect(sprite.origin.y).toBe(32);

    const restored = deserializeTree(serializeTree(sprite, loader), loader) as AnimatedSprite;

    expect(restored.origin.x).toBe(32);
    expect(restored.origin.y).toBe(32);

    // Without the anchor in the document this sprite would come back with
    // anchor (0, 0) and a restored origin of (32, 32) that nothing re-derives:
    // the 16x16 clip would keep pivoting around the 64x64 frame's centre.
    restored.play('small');

    expect(restored.anchor.x).toBe(0.5);
    expect(restored.origin.x).toBe(8);
    expect(restored.origin.y).toBe(8);
  });
});

describe('serialization — BitmapText', () => {
  it('round-trips text, font ref, msdf and scale', () => {
    const fontData: BmFontData = {
      pages: ['font_0.png'],
      chars: new Map([[65, { x: 0, y: 0, width: 8, height: 12, xOffset: 0, yOffset: 2, xAdvance: 10, page: 0 }]]),
      kernings: new Map(),
      lineHeight: 16,
      base: 12,
    };
    const font = new BmFont(fontData, [{ width: 64, height: 64 } as unknown as Texture]);
    const loader = fakeLoader([{ type: BmFont, source: 'ui.fnt', resource: font }]);
    const bitmapText = new BitmapText('A', font, { msdf: true, scale: 2 });

    const data = serializeTree(bitmapText, loader);

    expect(data.type).toBe('BitmapText');
    expect(data.font).toEqual({ $type: 'bmFont', source: 'ui.fnt' });
    expect(data.msdf).toBe(true);
    expect(data.scale).toBe(2);

    const restored = deserializeTree(data, loader) as BitmapText;

    expect(restored.text).toBe('A');
    expect(restored.msdf).toBe(true);
    expect(restored.fontScale).toBe(2);
    expect(restored.font).toBe(font);
  });
});

describe('serialization — Video', () => {
  it('round-trips src and playback options', () => {
    const element = document.createElement('video');

    element.src = 'clip.mp4';

    const video = new Video(element, { loop: true });
    const data = serializeTree(video);

    expect(data.type).toBe('Video');
    expect(typeof data.src).toBe('string');
    expect(data.loop).toBe(true);

    const restored = deserializeTree(data) as Video;

    expect(restored).toBeInstanceOf(Video);
    expect(restored.loop).toBe(true);
  });

  describe('source policy', () => {
    const videoNode = (src: string): SerializedNode => ({ type: 'Video', src });
    const origin = location.origin;

    it.each([`${origin}/clip.mp4`, 'clip.mp4', '/media/clip.webm', `blob:${origin}/3f2a`])('accepts the same-origin source %s', src => {
      expect(deserializeTree(videoNode(src))).toBeInstanceOf(Video);
    });

    it.each([
      'https://evil.example/clip.mp4',
      '//evil.example/clip.mp4',
      'data:video/mp4;base64,AAAA',
      'javascript:alert(1)',
      'blob:https://evil.example/3f2a',
      'http://[',
      `${origin.replace(/^https?/, m => m.toUpperCase())}@evil.example/clip.mp4`,
      'HTTPS://evil.example/clip.mp4',
      `${location.protocol}//user:pw@${location.host}/clip.mp4`,
      'file:///clip.mp4',
    ])('refuses the source %s by default', src => {
      expect(() => deserializeTree(videoNode(src))).toThrow(/Refused to deserialize a Video/);
    });

    it('accepts an uppercase scheme on the page origin', () => {
      const { protocol, host } = location;

      expect(deserializeTree(videoNode(`${protocol.toUpperCase()}//${host}/clip.mp4`))).toBeInstanceOf(Video);
    });

    it.each(['data:video/mp4;base64,AAAA', 'blob:https://other.example/3f2a'])('lets allowVideoSource approve %s', src => {
      const allowVideoSource = vi.fn(() => true);

      expect(deserializeTree(videoNode(src), null, undefined, SERIALIZATION_VERSION, { allowVideoSource })).toBeInstanceOf(Video);
      expect(allowVideoSource).toHaveBeenCalledTimes(1);
    });

    it('refuses a foreign source reached through a prefab or a scene', () => {
      const data = videoNode('https://evil.example/clip.mp4');
      const container: SerializedNode = { type: 'Container', children: [data] };

      expect(() => Prefab.fromJSON({ version: SERIALIZATION_VERSION, root: container }).instantiate()).toThrow(/Refused/);
      expect(() => new Scene().deserialize({ version: SERIALIZATION_VERSION, root: container })).toThrow(/Refused/);
    });

    it('lets allowVideoSource approve a foreign source and receive the resolved URL', () => {
      const allowVideoSource = vi.fn((url: URL) => url.hostname === 'cdn.example');
      const container: SerializedNode = { type: 'Container', children: [videoNode('https://cdn.example/clip.mp4')] };
      const prefab = Prefab.fromJSON({ version: SERIALIZATION_VERSION, root: container });

      expect(() => prefab.instantiate(null, undefined, { allowVideoSource })).not.toThrow();
      expect(allowVideoSource).toHaveBeenCalledWith(expect.objectContaining({ hostname: 'cdn.example' }));

      expect(() => new Scene().deserialize({ version: SERIALIZATION_VERSION, root: container }, { allowVideoSource })).not.toThrow();
      expect(() => prefab.instantiate(null, undefined, { allowVideoSource: () => false })).toThrow(/Refused/);
    });

    it('applies the policy to the ui layer of a scene', () => {
      const ui: SerializedNode = { type: 'Container', children: [videoNode('https://evil.example/clip.mp4')] };
      const document = { version: SERIALIZATION_VERSION, root: { type: 'Container' }, ui };

      expect(() => new Scene().deserialize(document)).toThrow(/Refused/);
      expect(() => new Scene().deserialize(document, { allowVideoSource: () => true })).not.toThrow();
    });
  });
});

describe('serialization — Prefab', () => {
  it('instantiates independent copies of a captured subtree', () => {
    const prototype = new Container();

    prototype.name = 'coin';
    prototype.setPosition(0, 0);
    prototype.addChild(new Container());

    const prefab = Prefab.from(prototype);
    const first = prefab.instantiate() as Container;
    const second = prefab.instantiate() as Container;

    expect(first).not.toBe(second);
    expect(first.name).toBe('coin');
    expect(second.name).toBe('coin');
    expect(first.children).toHaveLength(1);
    // Instances are fully independent (no shared child nodes).
    expect(first.children[0]).not.toBe(second.children[0]);
  });

  it('round-trips through toJSON / fromJSON', () => {
    const prototype = new Container();
    prototype.name = 'enemy';

    const json = Prefab.from(prototype).toJSON();
    const rebuilt = Prefab.fromJSON(json);

    expect((rebuilt.instantiate() as Container).name).toBe('enemy');
  });

  it('writes the format version alongside the captured root', () => {
    const document = Prefab.from(new Container()).toJSON();

    expect(document.version).toBe(SERIALIZATION_VERSION);
    expect(document.root.type).toBe('Container');
  });

  it('rejects a document written by a newer format version', () => {
    const document = Prefab.from(new Container()).toJSON();

    expect(() => Prefab.fromJSON({ ...document, version: SERIALIZATION_VERSION + 1 })).toThrow(/newer than the supported version/);
  });

  it('rejects a document that is not a valid prefab frame', () => {
    // The pre-version bare-descriptor form is no longer accepted: it has no root.
    expect(() => Prefab.fromJSON({ type: 'Container' })).toThrow(/requires version 4/);
    expect(() => Prefab.fromJSON({ version: SERIALIZATION_VERSION })).toThrow(/no valid root node/);
    expect(() => Prefab.fromJSON(null)).toThrow(/not an object/);
  });
});

describe('serialization — UI widgets', () => {
  it('round-trips a Label (text + style)', () => {
    const label = new Label('Score', { fontSize: 18, fillColor: new Color(10, 20, 30, 1) });

    const data = serializeTree(label);
    expect(data.type).toBe('Label');
    expect(data.text).toBe('Score');

    const restored = deserializeTree(data) as Label;
    expect(restored.text).toBe('Score');
    expect(restored.textNode.style.fontSize).toBe(18);
    expect(restored.textNode.style.fillColor.r).toBe(10);
  });

  it('round-trips a Panel (options + user children, excluding the internal background)', () => {
    const panel = new Panel({ width: 120, height: 90, borderWidth: 2, cornerRadius: 12 });
    const content = new Container();
    content.name = 'content';
    panel.addChild(content);

    const data = serializeTree(panel);
    expect(data.type).toBe('Panel');
    expect(data.width).toBe(120);
    expect(data.cornerRadius).toBe(12);
    // Only the user child is serialized, not the background Graphics.
    expect(data.children).toHaveLength(1);

    const restored = deserializeTree(data) as Panel;
    expect(restored.uiWidth).toBe(120);
    expect(restored.borderWidth).toBe(2);
    const userChildren = restored.children.filter(child => child !== restored.backgroundNode);
    expect(userChildren).toHaveLength(1);
    expect(userChildren[0].name).toBe('content');
  });

  it('round-trips a Button (label, colours, size, enabled)', () => {
    const button = new Button({ label: 'Play', width: 100, height: 36, color: new Color(10, 20, 30, 1) });
    button.enabled = false;

    const data = serializeTree(button);
    expect(data.type).toBe('Button');
    expect(data.label).toBe('Play');
    expect(data.color).toEqual([10, 20, 30, 1]);
    expect(data.enabled).toBe(false);

    const restored = deserializeTree(data) as Button;
    expect(restored.label).toBe('Play');
    expect(restored.uiWidth).toBe(100);
    expect(restored.colors.normal?.r).toBe(10);
    expect(restored.enabled).toBe(false);
  });

  it('round-trips a ProgressBar (value + colours)', () => {
    const bar = new ProgressBar({ width: 200, height: 16, value: 0.42, fillColor: new Color(1, 2, 3, 1) });

    const data = serializeTree(bar);
    expect(data.type).toBe('ProgressBar');
    expect(data.value).toBeCloseTo(0.42);

    const restored = deserializeTree(data) as ProgressBar;
    expect(restored.value).toBeCloseTo(0.42);
    expect(restored.fillColor?.g).toBe(2);
  });

  it('round-trips a Stack (options + items)', () => {
    const stack = new Stack({ direction: 'row', spacing: 12, padding: 4 });
    stack.addItem(new Label('A'));
    stack.addItem(new Label('B'));

    const data = serializeTree(stack);
    expect(data.type).toBe('Stack');
    expect(data.direction).toBe('row');
    expect(data.spacing).toBe(12);
    expect(data.children).toHaveLength(2);

    const restored = deserializeTree(data) as Stack;
    expect(restored.direction).toBe('row');
    expect(restored.padding).toBe(4);
    expect(restored.children).toHaveLength(2);
  });

  it('round-trips a DockContainer (size + docked children)', () => {
    const dock = new DockContainer({ width: 320, height: 180 });
    dock.dock(new Label('top'), 'top');
    dock.dock(new Label('middle'), 'center');

    const data = serializeTree(dock);
    expect(data.type).toBe('DockContainer');
    expect(data.width).toBe(320);
    expect(data.children).toHaveLength(2);

    const restored = deserializeTree(data) as DockContainer;
    expect(restored.uiHeight).toBe(180);
    expect(restored.regionOf(restored.children[0]!)).toBe('top');
    expect(restored.regionOf(restored.children[1]!)).toBe('center');
  });

  it('round-trips a ScrollContainer (viewport, direction, scroll offsets, enabled) with its content children', () => {
    const scroll = new ScrollContainer({ width: 300, height: 200, direction: 'both' });
    // A Panel gives the content a real measurable extent, so the scroll offsets
    // survive the read-side clamp against the content range.
    const item = new Panel({ width: 800, height: 900 });

    item.name = 'sheet';
    scroll.content.addChild(item);
    scroll.enabled = false;
    scroll.scrollTo(120, 340);

    const data = serializeTree(scroll);
    expect(data.type).toBe('ScrollContainer');
    expect(data.width).toBe(300);
    expect(data.height).toBe(200);
    expect(data.direction).toBe('both');
    expect(data.scrollX).toBe(120);
    expect(data.scrollY).toBe(340);
    expect(data.enabled).toBe(false);
    // The internal content Container is not an entry of its own - only what the user put inside it.
    expect(data.children).toHaveLength(1);
    expect((data.children as SerializedNode[])[0]?.type).toBe('Panel');

    const restored = deserializeTree(data) as ScrollContainer;
    expect(restored).toBeInstanceOf(ScrollContainer);
    expect(restored.uiWidth).toBe(300);
    expect(restored.uiHeight).toBe(200);
    expect(restored.direction).toBe('both');
    expect(restored.enabled).toBe(false);
    expect(restored.scrollX).toBe(120);
    expect(restored.scrollY).toBe(340);
    expect(restored.children).not.toContain(restored.content.children[0]);
    expect(restored.content.children).toHaveLength(1);
    expect(restored.content.children[0]?.name).toBe('sheet');
  });

  it('clamps a restored ScrollContainer offset to the restored content range', () => {
    const scroll = new ScrollContainer({ width: 100, height: 100, direction: 'both' });

    vi.spyOn(scroll.content, 'getBounds').mockReturnValue(new Rectangle(0, 0, 500, 500));
    scroll.scrollTo(400, 400);
    expect(scroll.scrollX).toBe(400);

    // The stored offset was valid for a 500×500 content extent; the restored tree
    // has no content at all, so it must clamp rather than park the content
    // outside its own range.
    const restored = deserializeTree(serializeTree(scroll)) as ScrollContainer;

    expect(restored.scrollX).toBe(0);
    expect(restored.scrollY).toBe(0);
    expect(restored.content.position.x).toBe(0);
  });
});

describe('serialization — Scene UI layer', () => {
  it('round-trips scene.ui widgets through serialize/deserialize', () => {
    const scene = new Scene();
    const button = new Button({ label: 'Start', width: 100, height: 30 });
    scene.ui.addChild(button);

    const data = scene.serialize();
    expect(data.ui).toBeDefined();
    expect(data.ui?.children).toHaveLength(1);

    const target = new Scene();
    target.deserialize(data);

    expect(target.ui.children).toHaveLength(1);
    expect(target.ui.children[0]).toBeInstanceOf(Button);
    expect((target.ui.children[0] as Button).label).toBe('Start');

    scene.destroy();
    target.destroy();
  });

  it('omits ui when the scene has no UI layer', () => {
    const scene = new Scene();
    scene.addChild(new Container());

    expect(scene.serialize().ui).toBeUndefined();
    scene.destroy();
  });
});
