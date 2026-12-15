import { Component } from '#core/Component';
import { detachedNodeDirtyIndex } from '#core/nodeDirtyIndex';
import { addNodeTeardown } from '#core/nodeTeardown';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import type { RetainedGroupFragment } from '#rendering/plan/RetainedGroupFragment';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';
import { Sprite } from '#rendering/sprite/Sprite';

class DestroyCallback extends Component {
  public constructor(private readonly _callback: () => void) {
    super();
  }

  protected override onDestroy(): void {
    this._callback();
  }
}

const parents = [
  { kind: 'Container', create: () => new Container() },
  { kind: 'Sprite', create: () => new Sprite() },
  { kind: 'RetainedContainer', create: () => new RetainedContainer() },
];

test.each(parents)('$kind rejects new children while a descendant is being destroyed', ({ create }) => {
  const parent = create();
  const child = new Sprite();
  const sibling = new Sprite();
  const late = new Sprite();
  let observedDestroyed = false;
  const callback = new DestroyCallback(() => {
    observedDestroyed = parent.destroyed;
    parent.addChild(late);
  });
  const parentCleanup = vi.fn();

  parent.addComponent(new DestroyCallback(parentCleanup));
  child.addComponent(callback);
  parent.addChild(child, sibling);

  try {
    expect(() => parent.destroy()).toThrow(/destroyed/);
    expect(observedDestroyed).toBe(true);
    expect(parent.destroyed).toBe(true);
    expect(parent.children).toEqual([]);
    expect([child.destroyed, sibling.destroyed, callback.destroyed]).toEqual([true, true, true]);
    expect(parentCleanup).toHaveBeenCalledOnce();
    expect(late.parent).toBeNull();
    expect(late.destroyed).toBe(false);
  } finally {
    late.destroy();
    child.destroy();
    sibling.destroy();
    parent.destroy();
  }
});

test.each(parents)('$kind cannot be reparented from a descendant destruction callback', ({ create }) => {
  const parent = create();
  const destination = new Container();
  const child = new Sprite();
  let admitted = false;

  child.addComponent(
    new DestroyCallback(() => {
      destination.addChild(parent);
      admitted = true;
    }),
  );
  parent.addChild(child);

  try {
    expect(() => parent.destroy()).toThrow(/destroyed/);
    expect(admitted).toBe(false);
    expect(destination.children).toEqual([]);
    expect(parent.parent).toBeNull();
    expect(parent.destroyed).toBe(true);
    expect(child.destroyed).toBe(true);
  } finally {
    destination.destroy();
    parent.destroy();
  }
});

test('recursive Sprite destruction releases each hierarchy layer exactly once', () => {
  const parent = new Sprite();
  const child = new Sprite();
  const sibling = new Sprite();
  const releases = [parent.position, parent.tint, parent.anchor, parent.textureFrame].map(resource => vi.spyOn(resource, 'destroy'));
  const siblingCleanup = vi.fn();

  child.addComponent(new DestroyCallback(() => parent.destroy()));
  sibling.addComponent(new DestroyCallback(siblingCleanup));
  parent.addChild(child, sibling);
  parent.destroy();
  parent.destroy();

  for (const release of releases) {
    expect(release).toHaveBeenCalledOnce();
  }

  expect(siblingCleanup).toHaveBeenCalledOnce();
  expect([parent.destroyed, child.destroyed, sibling.destroyed]).toEqual([true, true, true]);
});

test('repeated leaf Sprite destruction releases drawable and sprite resources once', () => {
  const sprite = new Sprite();
  const releases = [sprite.position, sprite.tint, sprite.anchor, sprite.textureFrame].map(resource => vi.spyOn(resource, 'destroy'));

  sprite.destroy();
  sprite.destroy();

  for (const release of releases) {
    expect(release).toHaveBeenCalledOnce();
  }
});

test('a descendant callback cannot attach a component to its destroying parent', () => {
  const parent = new Sprite();
  const child = new Sprite();
  const late = new DestroyCallback(() => undefined);

  child.addComponent(new DestroyCallback(() => parent.addComponent(late)));
  parent.addChild(child);

  try {
    expect(() => parent.destroy()).toThrow(/destroyed/);
    expect(parent.components).toEqual([]);
    expect(late.attached).toBe(false);
    expect(late.destroyed).toBe(false);
    expect(child.destroyed).toBe(true);
  } finally {
    late.destroy();
    parent.destroy();
  }
});

test('AnimatedSprite releases owned clips and signals when a component teardown throws', () => {
  const frame = new Rectangle(0, 0, 8, 8);
  const sprite = new AnimatedSprite(null, { idle: { frames: [frame] } });
  const error = new Error('animated component failed');
  sprite.onFrame.add(() => undefined);
  sprite.onComplete.add(() => undefined);
  const frameSignalDestroy = vi.spyOn(sprite.onFrame, 'destroy');

  sprite.play('idle');
  sprite.addComponent(
    new DestroyCallback(() => {
      throw error;
    }),
  );

  try {
    expect(() => sprite.destroy()).toThrow(error);
    expect(sprite.playing).toBe(false);
    expect(sprite.onFrame.count).toBe(0);
    expect(sprite.onComplete.count).toBe(0);
    expect(sprite._getClipDefinitions()).toEqual({});
    expect(() => sprite.destroy()).not.toThrow();
    expect(frameSignalDestroy).toHaveBeenCalledOnce();
  } finally {
    frame.destroy();
    sprite.destroy();
  }
});

test.each([false, true])('detach failure still releases components and every owned layer (earlier teardown error: %s)', earlier => {
  const parent = new Container();
  const sprite = new Sprite();
  const teardownError = new Error('binding teardown failed');
  const detachError = new Error('detach observer failed');
  const componentError = new Error('component teardown failed');
  const callback = new DestroyCallback(() => {
    throw componentError;
  });
  const releases = [sprite.position, sprite.tint, sprite.anchor, sprite.textureFrame].map(resource => vi.spyOn(resource, 'destroy'));
  const signal = sprite.onPointerTap;
  signal.add(() => undefined);
  const cache = sprite._renderPlanEnsureCacheTexture(8, 8);
  const retained = sprite._retainedRootRepresentation();
  const dispose = vi.spyOn(retained, 'dispose');

  parent.addChild(sprite);
  sprite.addComponent(callback);

  if (earlier) {
    addNodeTeardown(sprite, () => {
      throw teardownError;
    });
  }

  sprite._addParentChangeListener(() => {
    if (sprite.parent === null) {
      throw detachError;
    }
  });

  try {
    expect(() => sprite.destroy()).toThrow(earlier ? teardownError : detachError);
    expect(sprite.destroyed).toBe(true);
    expect(sprite.parent).toBeNull();
    expect(parent.children).toEqual([]);
    expect(callback.destroyed).toBe(true);
    expect(sprite.components).toEqual([]);
    expect(cache.destroyed).toBe(true);
    expect(signal.count).toBe(0);
    expect(dispose).toHaveBeenCalledOnce();

    sprite.destroy();

    for (const release of releases) {
      expect(release).toHaveBeenCalledOnce();
    }
  } finally {
    parent.destroy();
    sprite.destroy();
  }
});

test.each([false, true])('cached-target listener failures do not strand later resources (earlier component error: %s)', earlier => {
  const sprite = new Sprite();
  const componentError = new Error('component failed first');
  const targetError = new Error('target listener failed');
  const cache = sprite._renderPlanEnsureCacheTexture(8, 8);
  const retained = sprite._retainedRootRepresentation();
  const dispose = vi.spyOn(retained, 'dispose');
  const releaseConsumer = vi.spyOn(detachedNodeDirtyIndex, 'releaseConsumer');
  const tintDestroy = vi.spyOn(sprite.tint, 'destroy');
  const frameDestroy = vi.spyOn(sprite.textureFrame, 'destroy');
  const signal = sprite.onFocus;
  signal.add(() => undefined);

  const failTarget = () => {
    throw targetError;
  };

  cache.addDestroyListener(failTarget);

  if (earlier) {
    sprite.addComponent(
      new DestroyCallback(() => {
        throw componentError;
      }),
    );
  }

  try {
    expect(() => sprite.destroy()).toThrow(earlier ? componentError : targetError);
    expect(cache.destroyed).toBe(true);
    expect(signal.count).toBe(0);
    expect(dispose).toHaveBeenCalledOnce();
    expect(releaseConsumer).toHaveBeenCalledOnce();
    expect(tintDestroy).toHaveBeenCalledOnce();
    expect(frameDestroy).toHaveBeenCalledOnce();
    expect(() => sprite.destroy()).not.toThrow();
  } finally {
    sprite.destroy();
    cache.removeDestroyListener(failTarget);
    cache.destroy();
    releaseConsumer.mockRestore();
  }
});

test('a throwing filter-owner detach still releases later filters and interaction signals', () => {
  const sprite = new Sprite();
  const error = new Error('filter detach failed');
  const firstDetach = vi.fn(() => {
    throw error;
  });
  const secondDetach = vi.fn();
  const borrowedDestroy = vi.fn();
  const first = { _attachOwner() {}, _detachOwner: firstDetach, destroy: borrowedDestroy };
  const second = { _attachOwner() {}, _detachOwner: secondDetach, destroy: borrowedDestroy };
  sprite.filters = [first, second] as unknown as NonNullable<typeof sprite.filters>;
  const signal = sprite.onPointerTap;
  signal.add(() => undefined);
  const frameDestroy = vi.spyOn(sprite.textureFrame, 'destroy');

  expect(() => sprite.destroy()).toThrow(error);
  expect(sprite.filters).toEqual([]);
  expect(firstDetach).toHaveBeenCalledOnce();
  expect(secondDetach).toHaveBeenCalledOnce();
  expect(borrowedDestroy).not.toHaveBeenCalled();
  expect(signal.count).toBe(0);
  expect(frameDestroy).toHaveBeenCalledOnce();
  expect(() => sprite.destroy()).not.toThrow();
});

test('retained-fragment disposal rejects reentry admission and balances its consumer after the failure', () => {
  const group = new RetainedContainer();
  const destination = new Container();
  const child = new Sprite();
  group.addChild(child);
  const fragment = (group as unknown as { _fragment: RetainedGroupFragment })._fragment;
  const originalDispose = fragment.dispose.bind(fragment);
  const releaseConsumer = vi.spyOn(detachedNodeDirtyIndex, 'releaseConsumer');
  let observedDestroyed = false;
  let admitted = false;

  const dispose = vi.spyOn(fragment, 'dispose').mockImplementation(() => {
    originalDispose();
    observedDestroyed = group.destroyed;
    group.destroy();
    destination.addChild(group);
    admitted = true;
  });

  try {
    expect(() => group.destroy()).toThrow(/destroyed/);
    expect(observedDestroyed).toBe(true);
    expect(admitted).toBe(false);
    expect(group.destroyed).toBe(true);
    expect(child.destroyed).toBe(true);
    expect(destination.children).toEqual([]);
    expect(releaseConsumer).toHaveBeenCalledOnce();
    group.destroy();
    expect(dispose).toHaveBeenCalledOnce();
  } finally {
    dispose.mockRestore();
    releaseConsumer.mockRestore();
    group.destroy();
    destination.destroy();
  }
});
