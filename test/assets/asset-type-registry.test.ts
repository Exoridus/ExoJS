import { describe, expect, it, test, vi } from 'vitest';

import { AssetTypeRegistry } from '#assets/AssetTypeRegistry';

import { testAssetType } from './test-asset-type';

class TypeA {}
class TypeB {}

const adapter = (): never =>
  ({ createPlaceholder: vi.fn(), stateOf: vi.fn(), begin: vi.fn(), fill: vi.fn(), fail: vi.fn(), evict: vi.fn() }) as never;

/** An installable type, with everything the individual test does not care about defaulted. */
const type = (spec: {
  id: string;
  token?: object;
  extensions?: readonly string[];
  leaf?: unknown;
  destroy?: () => void;
  resourceIdentity?: (request: { source: string; options?: unknown }) => string;
}): ReturnType<typeof testAssetType> =>
  testAssetType<string, unknown>({
    id: spec.id,
    ...(spec.token !== undefined && { token: spec.token as never }),
    ...(spec.extensions !== undefined && { extensions: spec.extensions }),
    ...(spec.leaf !== undefined && { leaf: spec.leaf as never }),
    ...(spec.destroy !== undefined && { destroy: spec.destroy }),
    ...(spec.resourceIdentity !== undefined && { resourceIdentity: spec.resourceIdentity as never }),
    create: async source => source,
  });

describe('AssetTypeRegistry', () => {
  test('replaces a definition before use, preserving its stable id and updating suffix ownership', () => {
    const registry = new AssetTypeRegistry();
    const destroy = vi.fn();
    const first = type({ id: 'a', token: TypeA, extensions: ['old', 'same'], destroy });
    const replacement = type({ id: 'a', token: TypeA, extensions: ['same', 'new'] });

    registry.define(first);
    registry.define(replacement);

    expect(registry.getInstalled(TypeA)?.type).toBe(replacement);
    expect(registry.resolveTypeName('a')).toBe(TypeA);
    expect(registry.resolveExtensionType('old')).toBeUndefined();
    expect(registry.resolveExtensionType('same')).toBe('a');
    expect(registry.resolveExtensionType('new')).toBe('a');
    expect(destroy).toHaveBeenCalledOnce();
    registry.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  test('rejects conflicting or already-used definitions without replacing the original', () => {
    const registry = new AssetTypeRegistry();
    const original = type({ id: 'a', token: TypeA, extensions: ['kept'] });

    registry.define(original);
    registry.define(type({ id: 'b', token: TypeB, extensions: ['owned'] }));

    expect(() => registry.define(type({ id: 'a', token: TypeB }))).toThrow();
    expect(() => registry.define(type({ id: 'changed', token: TypeA }))).toThrow();
    expect(() => registry.define(type({ id: 'a', token: TypeA, extensions: ['owned'] }))).toThrow();
    registry.markUsed(TypeA);
    expect(() => registry.define(type({ id: 'a', token: TypeA }))).toThrow(/already in use/);
    expect(registry.getInstalled(TypeA)?.type).toBe(original);
    expect(registry.resolveExtensionType('kept')).toBe('a');
    registry.destroy();
  });

  test('keeps a shared factory alive until its last definition is gone', () => {
    const registry = new AssetTypeRegistry();
    const shared = { create: async (source: string) => source, destroy: vi.fn() };
    const createFactory = () => shared;
    registry.define(Object.assign(type({ id: 'a', token: TypeA }), { createFactory }));
    registry.define(Object.assign(type({ id: 'b', token: TypeB }), { createFactory }));

    registry.markUsed(TypeB);
    registry.define(type({ id: 'a', token: TypeA }));

    expect(registry.getInstalled(TypeB)?.factory).toBe(shared);
    expect(shared.destroy).not.toHaveBeenCalled();
    registry.destroy();
    expect(shared.destroy).toHaveBeenCalledOnce();
  });

  test('a factory teardown failure still destroys every factory and clears the registry once', () => {
    const registry = new AssetTypeRegistry();
    const failure = new Error('factory teardown failed');
    const first = vi.fn(() => {
      throw failure;
    });
    const second = vi.fn();

    registry.installAll([type({ id: 'first', destroy: first }), type({ id: 'second', destroy: second })]);

    expect(() => registry.destroy()).toThrow(failure);
    expect(second).toHaveBeenCalledTimes(1);
    expect(registry.hasAssetType('first')).toBe(false);
    expect(registry.hasAssetType('second')).toBe(false);
    expect(() => registry.destroy()).not.toThrow();
    expect(first).toHaveBeenCalledTimes(1);
  });

  test('installs a type under its id, its token and every suffix it claims', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'type-a', token: TypeA, extensions: ['ta'] })]);

    expect(registry.hasAssetType('type-a')).toBe(true);
    expect(registry.hasExtension('.ta')).toBe(true);
    expect(registry.hasLoadable(TypeA)).toBe(true);
    expect(registry.getInstalled(TypeA)).toBeDefined();
  });

  test('claimed suffixes, explicit overrides and lookups share one normalization rule', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'json', token: TypeA, extensions: ['..MiXeD'] })]);

    expect(registry.hasExtension('.mixed')).toBe(true);
    expect(registry.resolveExtensionType('...MIXED')).toBe('json');

    registry.registerType('....mixed', 'text');
    expect(registry.resolveExtensionType('.mixed')).toBe('text');
  });

  test('a type that heals in place answers with its adapter; one that does not answers with nothing', () => {
    const registry = new AssetTypeRegistry();
    const seamless = adapter();

    registry.installAll([type({ id: 'seamless', token: TypeA, leaf: seamless }), type({ id: 'plain', token: TypeB })]);

    expect(registry.hasSeamlessAdapter(TypeA)).toBe(true);
    expect(registry.getSeamlessAdapter(TypeA)).toBe(seamless);
    expect(registry.hasSeamlessAdapter(TypeB)).toBe(false);
    expect(registry.getSeamlessAdapter(TypeB)).toBeUndefined();
  });

  test('installing a second type under an id already taken leaves the registry untouched', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'type-a', token: TypeA })]);

    expect(() => registry.installAll([type({ id: 'type-a', token: TypeB, extensions: ['later'] })])).toThrow(/already installed/);
    expect(registry.hasLoadable(TypeB)).toBe(false);
    expect(registry.hasExtension('later')).toBe(false);
  });

  test.each([true, false])('shared classes resolve by suffix or explicit id (reverse=%s)', reverse => {
    const registry = new AssetTypeRegistry();
    const first = type({ id: 'first', token: TypeA, extensions: ['sheet.json'] });
    const second = type({ id: 'second', token: TypeA, extensions: ['ase'] });
    registry.installAll(reverse ? [second, first] : [first, second]);

    expect(registry._resolveReference(TypeA, 'a.SHEET.json?v=1')?.type).toBe(first);
    expect(registry._resolveReference(TypeA, 'a.ase#x')?.type).toBe(second);
    expect(registry._resolveReference(first, 'a.ase')?.type).toBe(first);
    expect(registry._resolveReference('second', 'a.sheet.json')?.type).toBe(second);
    expect(registry.resolveTypeName('first')).not.toBe(registry.resolveTypeName('second'));
    expect(() => registry._resolveReference(TypeA, 'a.unknown')).toThrow(/ambiguous.*first.*second/);
    expect(() => registry._resolveReference(TypeA)).toThrow(/ambiguous/);
  });

  test('a set that claims one suffix twice is rejected atomically', () => {
    const registry = new AssetTypeRegistry();

    expect(() =>
      registry.installAll([
        type({ id: 'json', token: TypeA, extensions: ['shared'] }),
        type({ id: 'text', token: TypeB, extensions: ['shared'] }),
      ]),
    ).toThrow(/already claimed by asset type/);
    expect(registry.hasAssetType('json')).toBe(false);
    expect(registry.hasLoadable(TypeB)).toBe(false);
  });

  test('one type declaring a suffix twice is rejected', () => {
    const registry = new AssetTypeRegistry();

    expect(() => registry.installAll([type({ id: 'json', token: TypeA, extensions: ['dup', 'DUP'] })])).toThrow(
      /declares the extension ".dup" twice/,
    );
  });

  test('an id must be a non-empty string', () => {
    const registry = new AssetTypeRegistry();

    expect(() => registry.installAll([type({ id: '' })])).toThrow(/non-empty string id/);
  });

  test('_typeIdentity answers with the type id, so a key means the same thing across reloads', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'com.example.world', token: TypeA }), type({ id: 'plain', token: TypeB })]);

    expect(registry._typeIdentity(TypeA)).toBe('com.example.world');
    expect(registry._typeIdentity(TypeB)).toBe('plain');
  });

  test('_typeIdentity fails loudly for a token no installed type dispatches on', () => {
    const registry = new AssetTypeRegistry();

    expect(() => registry._typeIdentity(TypeA)).toThrow(/No asset type is installed/);
  });

  test('_identityDiscriminator is undefined without a hook and forwards source + options with one', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([
      type({ id: 'plain', token: TypeB }),
      type({
        id: 'discriminated',
        token: TypeA,
        resourceIdentity: request => String((request.options as { format?: string } | undefined)?.format),
      }),
    ]);

    expect(registry._identityDiscriminator(TypeB, 'a.png', { format: 'x' })).toBeUndefined();
    expect(registry._identityDiscriminator(TypeA, 'a.png', { format: 'x' })).toBe('x');
    expect(registry._identityDiscriminator(TypeA, 'a.png', { format: 'y' })).toBe('y');
  });

  test('_identityDiscriminator never walks options a type has not declared identity-relevant', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([
      type({
        id: 'discriminated',
        token: TypeA,
        resourceIdentity: request => String((request.options as { format?: string } | undefined)?.format),
      }),
    ]);

    const hostile = {
      format: 'x',
      get unrelated(): never {
        throw new Error('must not be read during canonicalization');
      },
    };

    expect(() => registry._identityDiscriminator(TypeA, 'a.png', hostile)).not.toThrow();
  });

  test('_resolveTypeForPath matches the longest claimed dot-suffix first', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([
      type({ id: 'json', token: TypeA, extensions: ['json'] }),
      type({ id: 'text', token: TypeB, extensions: ['aseprite.json'] }),
    ]);

    expect(registry._resolveTypeForPath('hero.aseprite.json')).toBe('text');
    expect(registry._resolveTypeForPath('plain.json')).toBe('json');
    expect(registry._resolveTypeForPath('no-extension-match.xyz')).toBeUndefined();
  });

  test('a suffix nothing installed claims stays unresolved', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'bound', token: TypeA })]);

    expect(registry.hasExtension('bnd')).toBe(false);
    expect(registry._resolveTypeForPath('thing.bnd')).toBeUndefined();
  });

  test('_describeType falls back to a placeholder name for an anonymous constructor', () => {
    const registry = new AssetTypeRegistry();
    const Anonymous = (() => class {})();

    expect(registry._describeType(Anonymous)).toBe('(anonymous type)');
    expect(registry._describeType(TypeA)).toBe('TypeA');
  });

  test('destroy() destroys every installed factory and forgets every type', () => {
    const registry = new AssetTypeRegistry();
    const destroy = vi.fn();

    registry.installAll([type({ id: 'destroyable', token: TypeA, destroy })]);
    registry.destroy();

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(registry.hasLoadable(TypeA)).toBe(false);
  });

  test('a type that brought no constructor is still reachable through its minted token', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'anonymousType' })]);

    const token = registry.resolveTypeName('anonymousType')!;

    expect(registry.hasLoadable(token)).toBe(true);
    expect(registry._typeIdentity(token)).toBe('anonymousType');
    // The minted token carries the id as its name, so diagnostics can report it.
    expect(registry._describeType(token)).toBe('anonymousType');
  });
});

describe('AssetTypeRegistry.registerType', () => {
  it('an app-local override wins over the type that claimed the suffix', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'json', token: TypeA, extensions: ['json'] })]);
    registry.registerType('json', 'text');

    expect(registry.resolveExtensionType('json')).toBe('text');
    expect(registry._resolveTypeForPath('data/level.json')).toBe('text');
  });

  it('falls back to the claiming type when no app override exists', () => {
    const registry = new AssetTypeRegistry();

    registry.installAll([type({ id: 'json', token: TypeA, extensions: ['json'] })]);

    expect(registry.resolveExtensionType('json')).toBe('json');
  });

  it('an override registered BEFORE the type installs still wins', () => {
    const registry = new AssetTypeRegistry();

    registry.registerType('ldtk', 'text');

    expect(() => registry.installAll([type({ id: 'json', token: TypeA, extensions: ['ldtk'] })])).not.toThrow();
    expect(registry.hasLoadable(TypeA)).toBe(true);
    expect(registry.hasExtension('ldtk')).toBe(true);
    expect(registry.resolveExtensionType('ldtk')).toBe('text');
  });

  it('is idempotent for registering the same (extension, type) pair twice', () => {
    const registry = new AssetTypeRegistry();
    registry.registerType('json', 'text');

    expect(() => registry.registerType('json', 'text')).not.toThrow();
  });

  it('throws when a DIFFERENT override is registered for an already-overridden extension', () => {
    const registry = new AssetTypeRegistry();
    registry.registerType('json', 'text');

    expect(() => registry.registerType('json', 'json')).toThrow(/already registered/);
  });
});

describe('AssetTypeRegistry.installAll atomicity', () => {
  const factoryType = (id: string, createFactory: () => unknown, extensions: readonly string[] = []): never =>
    ({ id, extensions, leaf: 'ref', createFactory }) as never;

  test('a failed set never destroys a borrowed factory or destroys a new shared factory twice', () => {
    const registry = new AssetTypeRegistry();
    const existing = { create: async () => 1, destroy: vi.fn() };
    const pending = { create: async () => 2, destroy: vi.fn() };
    registry.installAll([factoryType('existing', () => existing)]);

    const failing = factoryType('failing', () => {
      throw new Error('factory failed');
    });

    expect(() =>
      registry.installAll([
        factoryType('other-existing', () => existing),
        factoryType('first', () => pending),
        factoryType('second', () => pending),
        failing,
      ]),
    ).toThrow('factory failed');
    expect(existing.destroy).not.toHaveBeenCalled();
    expect(pending.destroy).toHaveBeenCalledOnce();
    registry.installAll([factoryType('another-existing', () => existing)]);
    registry.destroy();
    expect(existing.destroy).toHaveBeenCalledOnce();
  });

  test('a throwing factory leaves the registry as it was and destroys the factories already created, once', () => {
    const registry = new AssetTypeRegistry();
    const existingDestroy = vi.fn();
    registry.installAll([type({ id: 'existing', extensions: ['ex'], destroy: existingDestroy })]);

    const firstDestroy = vi.fn();
    const secondDestroy = vi.fn();
    const order: string[] = [];
    const first = factoryType('first', () => ({ create: async () => 1, destroy: () => (firstDestroy(), order.push('first')) }), ['first']);
    const second = factoryType('second', () => ({ create: async () => 2, destroy: () => (secondDestroy(), order.push('second')) }), [
      'second',
    ]);
    const failing = factoryType('failing', () => {
      throw new Error('factory failed');
    });

    expect(() => registry.installAll([first, second, failing])).toThrow('factory failed');

    expect(registry.hasAssetType('first')).toBe(false);
    expect(registry.hasAssetType('second')).toBe(false);
    expect(registry.hasExtension('first')).toBe(false);
    expect(registry.hasAssetType('existing')).toBe(true);
    expect(registry.hasExtension('ex')).toBe(true);
    expect(firstDestroy).toHaveBeenCalledTimes(1);
    expect(secondDestroy).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['second', 'first']);
    expect(existingDestroy).not.toHaveBeenCalled();

    // The rollback a failed application construction runs destroys the
    // registry; the factories the rejected set created are not destroyed again.
    registry.destroy();

    expect(firstDestroy).toHaveBeenCalledTimes(1);
    expect(existingDestroy).toHaveBeenCalledTimes(1);
  });

  test('a factory whose teardown throws during rollback neither hides the creation error nor stops the rest', () => {
    const registry = new AssetTypeRegistry();
    const firstDestroy = vi.fn();
    const first = factoryType('first', () => ({ create: async () => 1, destroy: firstDestroy }));
    const second = factoryType('second', () => ({
      create: async () => 2,
      destroy: () => {
        throw new Error('teardown failed');
      },
    }));
    const failing = factoryType('failing', () => {
      throw new Error('factory failed');
    });

    expect(() => registry.installAll([first, second, failing])).toThrow('factory failed');
    expect(firstDestroy).toHaveBeenCalledTimes(1);
  });

  test('a throwing getter fails validation before any factory exists', () => {
    const registry = new AssetTypeRegistry();
    const createFactory = vi.fn(() => ({ create: async () => 1 }));
    const healthy = factoryType('healthy', createFactory);
    const broken = {
      id: 'broken',
      get extensions(): readonly string[] {
        throw new Error('extensions getter failed');
      },
      leaf: 'ref',
      createFactory,
    } as never;

    expect(() => registry.installAll([healthy, broken])).toThrow('extensions getter failed');
    expect(createFactory).not.toHaveBeenCalled();
    expect(registry.hasAssetType('healthy')).toBe(false);
  });

  test('a validation error creates no factory at all', () => {
    const registry = new AssetTypeRegistry();
    const createFactory = vi.fn(() => ({ create: async () => 1 }));

    expect(() => registry.installAll([factoryType('dup', createFactory), factoryType('dup', createFactory)])).toThrow(/already installed/);
    expect(createFactory).not.toHaveBeenCalled();
  });

  test('a factory that installs types on the same registry while its set installs is rejected', () => {
    const registry = new AssetTypeRegistry();
    const reentrant = factoryType('outer', () => {
      registry.installAll([factoryType('inner', () => ({ create: async () => 1 }))]);

      return { create: async () => 1 };
    });

    expect(() => registry.installAll([reentrant])).toThrow(/cannot be called from a createFactory/);
    expect(registry.hasAssetType('outer')).toBe(false);
    expect(registry.hasAssetType('inner')).toBe(false);

    registry.installAll([factoryType('later', () => ({ create: async () => 1 }))]);

    expect(registry.hasAssetType('later')).toBe(true);
  });
});
