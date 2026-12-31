import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';

beforeEach(() => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 16, height: 8, close() {} })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(8),
        }) as Response,
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test('destroying the destination during detach rejects the move and restores its live source', () => {
  const source = new Container();
  const destination = new Container();
  const child = new Sprite();
  let intercepted = false;

  source.addChild(child);
  child._addParentChangeListener(() => {
    if (child.parent === null && !intercepted) {
      intercepted = true;
      destination.destroy();
    }
  });

  try {
    expect(() => destination.addChild(child)).toThrow(/destroyed/);
    expect(destination.destroyed).toBe(true);
    expect(destination.children).toEqual([]);
    expect(child.destroyed).toBe(false);
    expect(child.parent).toBe(source);
    expect(source.children).toEqual([child]);
  } finally {
    source.destroy();
    destination.destroy();
    child.destroy();
  }
});

test.each(['newer', 'return'] as const)(
  'descendant scope callbacks preserve the sprite owner and its own texture claim (%s)',
  async mode => {
    const loader = new Loader();
    materializeAssetTypes(loader, coreAssetTypes);

    const originalScope = loader.createScope();
    const destinationScope = loader.createScope();
    const newerScope = loader.createScope();
    const source = new Container();
    const destination = new Container();
    const newer = new Container();
    const bodyTexture = new Texture('review-body.png');
    const equipmentTexture = new Texture('review-equipment.png');
    const character = new Sprite(bodyTexture);
    const equipment = new Sprite(equipmentTexture);

    source._setAssetScope(originalScope);
    destination._setAssetScope(destinationScope);
    newer._setAssetScope(newerScope);
    character.addChild(equipment);
    source.addChild(character);

    try {
      await Promise.all([bodyTexture.loaded, equipmentTexture.loaded]);
      const adopt = loader._adopt.bind(loader);

      // The first new claim belongs to the descendant. Its callback supersedes
      // the still-running parent Sprite._setAssetScope transaction.
      vi.spyOn(loader, '_adopt').mockImplementationOnce((...args) => {
        adopt(...args);
        newer.addChild(character);

        if (mode === 'return') {
          destination.addChild(character);
        }
      });

      destination.addChild(character);

      const owner = mode === 'newer' ? newer : destination;
      const ownerScope = mode === 'newer' ? newerScope : destinationScope;
      const supersededScope = mode === 'newer' ? destinationScope : newerScope;
      expect(character.parent).toBe(owner);
      expect(character._getAssetScope()).toBe(ownerScope);
      expect(equipment._getAssetScope()).toBe(ownerScope);
      expect(source.children).toEqual([]);
      expect(owner.children).toEqual([character]);

      originalScope.destroy();
      supersededScope.destroy();
      // Resource residency is an independent ownership oracle: the current
      // hierarchy must retain both the drawable's payload and its descendants.
      expect(bodyTexture.ready).toBe(true);
      expect(equipmentTexture.ready).toBe(true);

      ownerScope.destroy();
      expect(bodyTexture.ready).toBe(false);
      expect(equipmentTexture.ready).toBe(false);
    } finally {
      source.destroy();
      destination.destroy();
      newer.destroy();
      character.destroy();
      loader.destroy();
    }
  },
);

test('materializing a leaf sprite hierarchy preserves its inherited scope for future children', async () => {
  const loader = new Loader();
  materializeAssetTypes(loader, coreAssetTypes);

  const scope = loader.createScope();
  const root = new Container();
  const parentTexture = new Texture('review-parent.png');
  const childTexture = new Texture('review-child.png');
  const parent = new Sprite(parentTexture);
  const child = new Sprite(childTexture);

  root._setAssetScope(scope);
  root.addChild(parent);

  try {
    expect(parent).not.toHaveProperty('_childState');
    expect(parent._getAssetScope()).toBe(scope);

    const listener = () => undefined;
    parent._addParentChangeListener(listener);
    expect(parent).toHaveProperty('_childState');
    expect(parent._getAssetScope()).toBe(scope);
    parent._removeParentChangeListener(listener);

    parent.addChild(child);
    expect(child._getAssetScope()).toBe(scope);
    await Promise.all([parentTexture.loaded, childTexture.loaded]);
    expect(parentTexture.ready).toBe(true);
    expect(childTexture.ready).toBe(true);

    scope.destroy();
    expect(parentTexture.ready).toBe(false);
    expect(childTexture.ready).toBe(false);
  } finally {
    root.destroy();
    child.destroy();
    loader.destroy();
  }
});
