import { describe, expect, it } from 'vitest';

import type { NodeSerializer } from '#core/serialization/NodeSerializer';
import { SerializationRegistry } from '#core/serialization/SerializationRegistry';
import { Container } from '#rendering/Container';

const stub = <T extends Container>(create: () => T): NodeSerializer<T> => ({ write: () => ({}), read: () => create() });

class Bound extends Container {
  public static override readonly serializerBinding = { typeName: 'Bound', target: Bound, serializer: stub(() => new Bound()) };
}

class BoundChild extends Bound {}

class Unbound extends Container {}

describe('static serializerBinding', () => {
  it('is adopted by the registry that first serializes an instance, and only there', () => {
    const global = new SerializationRegistry();
    const app = new SerializationRegistry(global);
    const other = new SerializationRegistry(global);

    expect(app.hasType('Bound')).toBe(false);
    expect(app.resolveByNode(new Bound())?.typeName).toBe('Bound');
    expect(app.resolveByName('Bound')?.ctor).toBe(Bound);
    expect(global.hasType('Bound')).toBe(false);
    expect(other.hasType('Bound')).toBe(false);
  });

  it('serves subclasses without a binding through the base, like any registration', () => {
    const registry = new SerializationRegistry();

    expect(registry.resolveByNode(new BoundChild())?.ctor).toBe(Bound);
    expect(registry.hasType('Bound')).toBe(true);
  });

  it('an explicit registration for the class wins', () => {
    const registry = new SerializationRegistry();
    const explicit = stub(() => new Bound());

    registry.register('Bound', Bound, explicit);

    expect(registry.resolveByNode(new Bound())?.serializer).toBe(explicit);
  });

  it('register(Class) makes a type readable before any instance was written', () => {
    const registry = new SerializationRegistry();

    registry.register(Bound);

    expect(registry.resolveByName('Bound')?.ctor).toBe(Bound);
  });

  it('register(Class) rejects a class without a binding of its own', () => {
    const registry = new SerializationRegistry();

    expect(() => registry.register(Unbound)).toThrow('Unbound declares no static serializerBinding');
    expect(() => registry.register(BoundChild)).toThrow('BoundChild declares no static serializerBinding');
  });
});
