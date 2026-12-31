import { Color } from '#core/Color';
import { Component } from '#core/Component';
import type { SceneNode } from '#core/SceneNode';
import type { ComponentTypeDefinition } from '#core/serialization/ComponentTypeRegistry';
import type { SerializedAssetRef } from '#core/serialization/types';
import { Container } from '#rendering/Container';

import type { EffectParameterDeclarations, EffectParameterValue, EffectParameterValues } from './effectDefinition';
import { EffectFormatError } from './EffectFormatError';
import { EffectParameters } from './EffectParameters';
import { VisualEffect } from './VisualEffect';
import type { VisualEffectInstance } from './VisualEffectInstance';
import { VisualEffectSystem } from './VisualEffectSystem';

/** A persistent reference to an object resolved by the playing {@link VisualEffectSystem}. */
export interface VisualEffectObjectReference {
  /** Stable object id, for example a map object's id; see `VisualEffectSystemOptions.resolveObject`. */
  readonly object: string;
}

/** Placement of a {@link VisualEffectComponent}. Everything except `system` is persisted. */
export interface VisualEffectComponentOptions<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly parameters?: Partial<EffectParameterValues<D>>;
  readonly seed?: number;
  readonly inheritRotation?: boolean;
  readonly inheritScale?: boolean;
  /** Replays the effect after each natural completion while the component stays active. */
  readonly loop?: boolean;
  /**
   * Attaches to a named node instead of the component's node, resolved each time the component
   * enables: every `/`-separated name selects the first descendant with that name (in
   * {@link Container.find} order) of the previous match, starting at the component's node, or at
   * the scene root with a leading `/`. An `{ object }` reference instead names a persistent object
   * that the system's `resolveObject` maps to a node, such as a spawned map object, so a saved
   * placement finds the same object again after a level reload. Enabling fails when the attachment
   * does not resolve; destroying the target later follows the attachment policy of
   * {@link VisualEffectInstance.attachTo}.
   */
  readonly attachment?: string | VisualEffectObjectReference;
  /** Plays through this system instead of the first VisualEffectSystem of the node's scene. */
  readonly system?: VisualEffectSystem;
}

/** The persisted body of a {@link VisualEffectComponent}; colors are hex strings. */
export interface VisualEffectComponentDocument {
  /** The reference the definition was loaded under. */
  readonly effect: SerializedAssetRef;
  readonly parameters?: Readonly<Record<string, number | boolean | string>>;
  readonly seed?: number;
  readonly inheritRotation?: boolean;
  readonly inheritScale?: boolean;
  readonly loop?: boolean;
  readonly attachment?: string | VisualEffectObjectReference;
}

/**
 * Plays a definition attached to its node while the component is active, with the attachment
 * semantics of {@link VisualEffectInstance.attachTo}. Disabling or removing the component, its node
 * leaving the scene, or destroying the node stops emission; residual output drains at the node's
 * last sampled transform. Re-enabling plays a fresh instance. The definition stays borrowed.
 *
 * Register {@link visualEffectComponentType} on a serialization registry to persist the component
 * in scenes and prefabs.
 *
 * @example
 * ```ts
 * scene.systems.add(new VisualEffectSystem());
 * torch.addComponent(new VisualEffectComponent(campfire, { seed: 3, parameters: { intensity: 0.6 } }));
 * ```
 */
export class VisualEffectComponent<D extends EffectParameterDeclarations = EffectParameterDeclarations> extends Component {
  public readonly definition: VisualEffect<D>;
  public readonly options: VisualEffectComponentOptions<D>;
  private _instance: VisualEffectInstance<D> | null = null;

  public constructor(definition: VisualEffect<D>, options: VisualEffectComponentOptions<D> = {}) {
    super();
    this.definition = definition;
    this.options = { ...options };
  }

  /** The current run while the component is active; owned by the component. */
  public get instance(): VisualEffectInstance<D> | null {
    return this._instance;
  }

  protected override onEnable(): void {
    const {
      system = this.scene?.systems.find(VisualEffectSystem),
      parameters = {},
      seed = 0,
      inheritRotation = true,
      inheritScale = true,
      attachment,
    } = this.options;

    if (system === undefined || system === null) {
      throw new Error('VisualEffectComponent needs a VisualEffectSystem in its scene, or options.system.');
    }

    this._watch(
      (this._instance = system.play(this.definition, {
        attachment: this._target(system, attachment),
        attachmentOptions: { inheritRotation, inheritScale },
        parameters,
        seed,
      })),
    );
  }

  protected override onDisable(): void {
    const instance = this._instance;
    this._instance = null;

    if (instance === null) {
      return;
    }

    if (instance.outcome === undefined) {
      instance.detachAttachment().stop();
    }

    // A draining run is destroyed by its watcher once it settles.
    if (instance.outcome !== undefined) {
      instance.destroy();
    }
  }

  private _target(system: VisualEffectSystem, attachment: VisualEffectComponentOptions['attachment']): SceneNode {
    if (attachment === undefined) {
      return this.node;
    }

    return typeof attachment === 'string' ? this._resolve(attachment) : this._object(system, attachment.object);
  }

  private _object(system: VisualEffectSystem, id: string): SceneNode {
    const target = system.resolveObject(id);

    if (target === null) {
      throw new Error(`VisualEffectComponent attachment object "${id}" does not resolve.`);
    }

    return target;
  }

  private _resolve(path: string): SceneNode {
    const absolute = path.startsWith('/');
    const names = (absolute ? path.slice(1) : path).split('/');

    if (names.some(name => name.length === 0)) {
      throw new EffectFormatError('attachment', `"${path}" has an empty path segment`);
    }

    let target: SceneNode | null | undefined = absolute ? this.scene?.root : this.node;

    // Each segment names a direct child, so a same-named node in another branch never matches.
    for (const name of names) {
      target = target instanceof Container ? (target.children.find(child => child.name === name) ?? null) : null;
    }

    if (target === null || target === undefined) {
      throw new Error(`VisualEffectComponent attachment "${path}" does not resolve.`);
    }

    return target;
  }

  private _watch(instance: VisualEffectInstance<D>): void {
    void instance.finished.then(outcome => {
      if (this._instance !== instance) {
        instance.destroy();
      } else if (outcome.status === 'completed' && this.options.loop === true) {
        try {
          instance.replay();
          this._watch(instance);
        } catch {
          // Replay fails only once the system can no longer play; the component then stays idle.
          this._instance = null;
          instance.destroy();
        }
      }
    });
  }
}

const hexColor = /^#(?:[\da-f]{6}|[\da-f]{8})$/i;

const fail = (path: string): never => {
  throw new TypeError(`VisualEffectComponent data: invalid ${path}.`);
};

const parseParameters = (parameters: unknown): object => {
  if (parameters === undefined) {
    return {};
  }

  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return fail('parameters');
  }

  for (const [name, value] of Object.entries(parameters)) {
    if (
      !(
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && hexColor.test(value))
      )
    ) {
      fail(`parameters.${name}`);
    }
  }

  return { parameters: { ...parameters } };
};

const validText = (value: unknown): boolean => typeof value === 'string' && value.length > 0 && value.length <= 4096;

const validAttachment = (value: unknown): boolean =>
  validText(value) ||
  (typeof value === 'object' && value !== null && Object.keys(value).length === 1 && validText((value as Record<string, unknown>).object));

const optionalBoolean = (input: Record<string, unknown>, key: string): object =>
  input[key] === undefined ? {} : { [key]: typeof input[key] === 'boolean' ? input[key] : fail(key) };

/**
 * Opt-in persistence for {@link VisualEffectComponent}, under the type id `exojs.vfx.effect`:
 * `registry.components.register(VisualEffectComponent, visualEffectComponentType)`. Only a
 * definition loaded through the loader can be written. Reading resolves the reference through the
 * deserialization context's `resolveAsset`, so preload the effect asset with the same loader, and
 * validates parameters against the definition before the component is created.
 */
export const visualEffectComponentType: ComponentTypeDefinition<VisualEffectComponent, VisualEffectComponentDocument> = {
  type: 'exojs.vfx.effect',
  parser: {
    parse(input: unknown): VisualEffectComponentDocument {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        return fail('body');
      }

      const record = input as Record<string, unknown>;
      const { effect, parameters, seed, attachment } = record;

      if (typeof effect !== 'string' && (typeof effect !== 'object' || effect === null)) {
        return fail('effect');
      }

      if (seed !== undefined && !(Number.isInteger(seed) && (seed as number) >= 0 && (seed as number) <= 0xffffffff)) {
        return fail('seed');
      }

      if (attachment !== undefined && !validAttachment(attachment)) {
        return fail('attachment');
      }

      return {
        effect: effect as SerializedAssetRef,
        ...parseParameters(parameters),
        ...(seed !== undefined && { seed: seed as number }),
        ...optionalBoolean(record, 'inheritRotation'),
        ...optionalBoolean(record, 'inheritScale'),
        ...optionalBoolean(record, 'loop'),
        ...(attachment !== undefined && {
          attachment: typeof attachment === 'string' ? attachment : { object: (attachment as VisualEffectObjectReference).object },
        }),
      };
    },
  },
  create(document, context) {
    const definition = context.resolveAsset(document.effect, VisualEffect);

    if (definition === null) {
      throw new Error('Preload the visual effect asset before reading a VisualEffectComponent.');
    }

    const parameters: Record<string, EffectParameterValue> = {};

    for (const [name, value] of Object.entries(document.parameters ?? {})) {
      parameters[name] = typeof value === 'string' ? Color.fromHex(value) : value;
    }

    new EffectParameters(definition.document.parameters, parameters);
    const { effect: _effect, ...options } = document;

    return new VisualEffectComponent(definition, { ...options, parameters });
  },
  serializer: {
    serialize(component, context): VisualEffectComponentDocument {
      const effect = context.keyFor(component.definition);

      if (effect === null) {
        throw new Error('Only a VisualEffectComponent whose definition was loaded through the loader can be serialized.');
      }

      const { system: _system, parameters, ...options } = component.options;
      const values: Record<string, number | boolean | string> = {};

      for (const [name, value] of Object.entries(parameters ?? {})) {
        if (value !== undefined) {
          values[name] = value instanceof Color ? value.toHex(value.a < 1) : value;
        }
      }

      return { effect, ...options, ...(parameters !== undefined && { parameters: values }) };
    },
  },
};
