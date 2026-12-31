import type { SceneNode } from '#core/SceneNode';
import type { Seconds } from '#core/units';
import type { SystemContext } from '#core/System';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { Container } from '#rendering/Container';

import type { EffectParameterDeclarations } from './effectDefinition';
import { EffectScheduler } from './EffectScheduler';
import type { VisualEffect } from './VisualEffect';
import { VisualEffectInstance, type VisualEffectPlayOptions } from './VisualEffectInstance';

/** Options for a manually driven system, or an explicit scene subtree. */
export interface VisualEffectSystemOptions {
  readonly root?: Container;
  /** Capacity bounds concurrent effect instances. Default 1024. */
  readonly capacity?: number;
  /**
   * Resolves a persistent object reference, such as the stable id of a spawned map object
   * (`id => session.get(id)` of a `MapObjectSpawner` session), for `{ object }` attachments.
   */
  readonly resolveObject?: (id: string) => SceneNode | null | undefined;
  /**
   * Live objects for `external` effect resources by name, such as the level's FluidField. Each
   * playback borrows the ones its document declares, unless its play options supply them, so
   * placed {@link VisualEffectComponent}s need no per-instance wiring.
   */
  readonly resources?: Readonly<Record<string, object>>;
}

/**
 * Optional scene-bound scheduling. Native nodes render through the existing scene
 * tree; the system neither replaces Rendering nor owns borrowed attachments.
 */
export class VisualEffectSystem {
  private readonly _instances = new EffectScheduler<VisualEffectInstance>();
  private readonly _configuredRoot: Container | undefined;
  private readonly _capacity: number;
  private readonly _resolveObject: ((id: string) => SceneNode | null | undefined) | undefined;
  private readonly _resources: Readonly<Record<string, object>>;
  private _root: Container | null;
  private _destroyed = false;
  private _detaching = false;

  public constructor(options: VisualEffectSystemOptions = {}) {
    this._configuredRoot = options.root;
    this._root = options.root ?? null;
    this._capacity = options.capacity ?? 1024;
    this._resolveObject = options.resolveObject;
    this._resources = { ...options.resources };

    if (!Number.isInteger(this._capacity) || this._capacity < 1 || this._capacity > 65536) {
      throw new RangeError('VisualEffectSystem capacity must be an integer in [1, 65536].');
    }
  }

  /** The node a persistent object reference names now, or `null` when it is unknown or destroyed. */
  public resolveObject(id: string): SceneNode | null {
    const node = this._resolveObject?.(id) ?? null;

    return node === null || node.destroyed ? null : node;
  }

  public get activeCount(): number {
    return this._instances.size;
  }

  public onAttach(context: SystemContext): void {
    if (this._destroyed || this._detaching || (context.scene === null && this._configuredRoot === undefined)) {
      throw new Error('VisualEffectSystem requires a scene registry or an explicit root.');
    }

    this._root = this._configuredRoot ?? context.scene?.root ?? null;
  }

  /** Registry suspension only stops phases; detachment releases owned live instances. */
  public onDetach(): void {
    if (this._destroyed || this._detaching) {
      return;
    }

    this._detaching = true;
    this._root = null;

    try {
      this.cancelAll();
    } finally {
      this._finishDetach();
    }
  }

  public play<D extends EffectParameterDeclarations>(
    definition: VisualEffect<D>,
    options: VisualEffectPlayOptions<D> = {},
  ): VisualEffectInstance<D> {
    this._requireAvailable();
    const resources = Object.fromEntries(
      Object.entries(this._resources).filter(([name]) => Object.hasOwn(definition.document.resources, name)),
    );
    const instance = new VisualEffectInstance(definition, { ...options, resources: { ...resources, ...options.resources } });
    const erased = instance as unknown as VisualEffectInstance;

    const activate = (): void => {
      try {
        const root = this._requireAvailable();
        this._instances.add(erased);
        root.addChild(instance);
        instance.update(0);
      } catch (error) {
        this._instances.delete(erased);
        instance.cancel();

        throw error;
      }
    };

    instance._bindOwner(
      activate,
      () => {
        this._instances.delete(erased);
        instance.parent?.removeChild(instance);
      },
      () => {
        this._requireRoot();
      },
    );
    activate();

    return instance;
  }

  public update(delta: Seconds): void {
    if (!this._destroyed && !this._detaching) {
      this._instances.update(delta);
    }
  }

  /** {@link VisualEffectInstance.execute} for every active instance. */
  public execute(backend: RenderBackend): void {
    this._instances.execute(backend);
  }

  public stopAll(): void {
    this._instances.stopAll();
  }

  public cancelAll(): void {
    this._instances.cancelAll();
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      this._instances.destroy();
    } finally {
      this._root = null;
    }
  }

  private _finishDetach(): void {
    // A teardown hook may have permanently destroyed the system.
    this._root = this._destroyed ? null : (this._configuredRoot ?? null);
    this._detaching = false;
  }

  private _requireRoot(): Container {
    if (this._destroyed || this._detaching || this._root === null || this._root.destroyed) {
      throw new Error('Attach VisualEffectSystem to a live scene before playback.');
    }

    return this._root;
  }

  private _requireAvailable(): Container {
    const root = this._requireRoot();

    if (this._instances.size >= this._capacity) {
      throw new RangeError('VisualEffectSystem instance capacity is exhausted.');
    }

    return root;
  }
}
