import { Registry } from '#core/Registry';
import type { SceneNode } from '#core/SceneNode';
import type { SerializerBinding } from '#core/extensions/Extension';

import { ComponentTypeRegistry } from './ComponentTypeRegistry';
import type { NodeSerializer } from './NodeSerializer';

/**
 * Any abstract or concrete {@link SceneNode} constructor usable as a
 * serialization key.
 */
export type SceneNodeConstructor<T extends SceneNode = SceneNode> = abstract new (...args: any[]) => T;

/**
 * Resolved registry record pairing a type name with its constructor and
 * serializer.
 * @internal
 */
export interface SerializerEntry {
  readonly typeName: string;
  readonly ctor: SceneNodeConstructor;
  readonly serializer: NodeSerializer;
}

/** The binding a class declares as its OWN static `serializerBinding`, ignoring an inherited one and a binding for another class. */
const ownSerializerBinding = (ctor: SceneNodeConstructor): SerializerBinding | undefined => {
  const binding = Object.hasOwn(ctor, 'serializerBinding')
    ? (ctor as { readonly serializerBinding?: SerializerBinding }).serializerBinding
    : undefined;

  return binding?.target === ctor ? binding : undefined;
};

/** Walk one step up the constructor's prototype chain, or stop at the base. */
const walkPrototype = (ctor: SceneNodeConstructor): SceneNodeConstructor | null => {
  const parent = Object.getPrototypeOf(ctor) as unknown;

  return typeof parent === 'function' && parent !== Function.prototype ? (parent as SceneNodeConstructor) : null;
};

/**
 * Bidirectional name ↔ constructor ↔ {@link NodeSerializer} registry backing
 * the scene serializer.
 *
 * Serialize resolves a node to its serializer by walking the constructor's
 * prototype chain (so a subclass without its own registration inherits the
 * nearest registered base serializer - nearest across this registry *and* its
 * fallback, never the nearest one this registry happens to know);
 * deserialize resolves by type name.
 * A type name must identify one constructor across the fallback chain. Conflicts
 * introduced by later fallback registrations throw when that name or a matching
 * node is resolved.
 * Core registers the built-in node types; extensions contribute their own via
 * the {@link Extension.serializers} binding, and a node class can carry its own
 * as a static `serializerBinding` (see {@link SceneNode.serializerBinding}),
 * which a registry adopts the first time it serializes an instance.
 *
 * @see registerSerializer for the convenience entry point onto the
 * {@link defaultSerializationRegistry}.
 */
export class SerializationRegistry {
  /** Component serializers apply only to this registry, without fallback. */
  public readonly components = new ComponentTypeRegistry();

  // Exact-match store: the prototype-chain walk lives in `resolveByNode`, which
  // has to interleave it with the fallback chain rather than exhaust either one
  // first. See that method's doc comment.
  private readonly _byCtor = new Registry<SceneNodeConstructor, SerializerEntry>();
  private readonly _byName = new Map<string, SerializerEntry>();

  /**
   * @param _fallback Optional parent registry consulted when this registry has
   *   no own entry for a lookup. An {@link Application} owns its own registry
   *   chained to the {@link defaultSerializationRegistry}, so app-scoped
   *   extension serializers stay isolated per Application while core and
   *   globally-registered serializers remain shared.
   */
  public constructor(private readonly _fallback: SerializationRegistry | null = null) {}

  /**
   * Register `serializer` for `ctor` under `typeName`. Re-registering the same
   * `(typeName, ctor)` pair overwrites silently. A name already bound to a
   * different constructor in this registry or its fallback chain throws without
   * changing this registry.
   */
  public register<T extends SceneNode>(typeName: string, ctor: SceneNodeConstructor<T>, serializer: NodeSerializer<T>): void;
  /**
   * Register the serializer a node class declares as its static
   * `serializerBinding`. Needed only to read documents containing that type
   * before this registry has written one: serializing an instance registers
   * it on its own.
   *
   * @example
   * ```ts
   * app.serializers.register(TileMapNode);
   * await scene.deserialize(savedScene);
   * ```
   */
  public register(ctor: SceneNodeConstructor): void;
  public register<T extends SceneNode>(
    typeNameOrCtor: string | SceneNodeConstructor<T>,
    ctor?: SceneNodeConstructor<T>,
    serializer?: NodeSerializer<T>,
  ): void {
    if (typeof typeNameOrCtor !== 'string') {
      const binding = ownSerializerBinding(typeNameOrCtor);

      if (binding === undefined) {
        throw new Error(
          `${typeNameOrCtor.name} declares no static serializerBinding; register it with a type name and serializer instead.`,
        );
      }

      this._registerEntry(binding.typeName, binding.target, binding.serializer);

      return;
    }

    this._registerEntry(typeNameOrCtor, ctor!, serializer!);
  }

  private _registerEntry(typeName: string, ctor: SceneNodeConstructor, serializer: NodeSerializer): SerializerEntry {
    const existing = this.resolveByName(typeName);

    if (existing !== undefined && existing.ctor !== ctor) {
      throw new Error(`A serializer for type name "${typeName}" is already registered for a different constructor.`);
    }

    const entry: SerializerEntry = { typeName, ctor, serializer };

    this._byCtor.set(ctor, entry);
    this._byName.set(typeName, entry);

    return entry;
  }

  /**
   * Resolve the serializer for `node` by walking its constructor's prototype
   * chain. Returns `undefined` if no registration matches.
   *
   * Own and inherited registrations are ranked together by how specific the
   * registered constructor is, one prototype level at a time: the exact
   * constructor first, then its base, and so on, each level checked across the
   * whole fallback chain before moving up. Exhausting this registry's own
   * chain first would let a locally registered base class beat an exact match
   * that only the fallback knows about - an application that registers part of
   * a hierarchy would then silently serialize its subclasses as the base type.
   * Registries closer to this one still win ties at equal specificity.
   * @internal
   */
  public resolveByNode(node: SceneNode): SerializerEntry | undefined {
    let ctor: SceneNodeConstructor | null = node.constructor as SceneNodeConstructor;

    while (ctor !== null) {
      const binding = ownSerializerBinding(ctor);
      const entry =
        this._resolveExactCtor(ctor) ??
        (binding === undefined ? undefined : this._registerEntry(binding.typeName, ctor, binding.serializer));

      if (entry !== undefined) {
        this.resolveByName(entry.typeName);

        return entry;
      }

      ctor = walkPrototype(ctor);
    }

    return undefined;
  }

  /** The entry registered for exactly `ctor` - no prototype walk - searching this registry, then its fallback chain. */
  private _resolveExactCtor(ctor: SceneNodeConstructor): SerializerEntry | undefined {
    return this._byCtor.resolve(ctor) ?? this._fallback?._resolveExactCtor(ctor);
  }

  /**
   * Resolve the serializer registered under `typeName`, or `undefined`.
   * @internal
   */
  public resolveByName(typeName: string): SerializerEntry | undefined {
    const own = this._byName.get(typeName);
    const inherited = this._fallback?.resolveByName(typeName);

    if (own !== undefined && inherited !== undefined && own.ctor !== inherited.ctor) {
      throw new Error(`A serializer for type name "${typeName}" is already registered for a different constructor.`);
    }

    return own ?? inherited;
  }

  /** Returns `true` if a serializer is registered under `typeName`. */
  public hasType(typeName: string): boolean {
    return this._byName.has(typeName) || (this._fallback?.hasType(typeName) ?? false);
  }

  /**
   * Remove every own registration (both the name and constructor maps). The
   * fallback chain is left untouched. Test infrastructure only - used to reset
   * the {@link defaultSerializationRegistry} between suites so process-wide
   * registrations do not leak across them.
   * @internal
   */
  public clear(): void {
    this._byName.clear();
    this._byCtor.destroy();
    this.components._clear();
  }
}

/**
 * Process-wide default registry. Core node serializers register here lazily on
 * first use. Extension serializers are not registered here: each Application
 * materialises them into its own chained registry at construction, so they stay
 * isolated per application and resolve through this registry as the fallback.
 */
export const defaultSerializationRegistry = new SerializationRegistry();

/**
 * Register a custom {@link NodeSerializer}. Defaults to the
 * {@link defaultSerializationRegistry}; pass `app.serializers` to register the
 * type only for that {@link Application} (it stays isolated from other apps and
 * from the global registry, resolving through the fallback chain).
 *
 * Use this to make your own {@link SceneNode} subclasses serializable. Delegate
 * to a base type's behaviour by composing with the framework helpers, or
 * register a fully custom serializer.
 *
 * ```ts
 * registerSerializer('PowerUp', PowerUp, {
 *   write: (node) => ({ kind: node.kind }),
 *   read: (data) => new PowerUp(typeof data.kind === 'string' ? data.kind : ''),
 * });
 * ```
 */
export const registerSerializer = <T extends SceneNode>(
  typeName: string,
  ctor: SceneNodeConstructor<T>,
  serializer: NodeSerializer<T>,
  registry: SerializationRegistry = defaultSerializationRegistry,
): void => {
  registry.register(typeName, ctor, serializer);
};
