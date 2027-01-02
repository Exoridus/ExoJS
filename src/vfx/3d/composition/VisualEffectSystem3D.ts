import type { SystemContext } from '#core/System';
import type { Seconds } from '#core/units';
import { Node3D } from '#rendering/3d/Node3D';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { EffectParameterDeclarations } from '#vfx/composition/effectDefinition';
import { EffectScheduler } from '#vfx/composition/EffectScheduler';

import type { VisualEffect3D } from './VisualEffect3D';
import { VisualEffectInstance3D, type VisualEffectPlayOptions3D } from './VisualEffectInstance3D';

/** Selects the parent node, effect capacity and shared resources for spatial effect playback. */
export interface VisualEffectSystemOptions3D {
  /** Borrowed spatial root, already rendered through the application's native View3D. */
  readonly root: Node3D;
  readonly capacity?: number;
  readonly resources?: Readonly<Record<string, object>>;
}

/** Optional bounded spatial playback scheduling, using the same lifecycle dispatcher as 2D effects. */
export class VisualEffectSystem3D {
  private readonly _instances = new EffectScheduler<VisualEffectInstance3D>();
  private readonly _root: Node3D;
  private readonly _capacity: number;
  private readonly _resources: Readonly<Record<string, object>>;
  private _destroyed = false;
  private _detaching = false;

  public constructor(options: VisualEffectSystemOptions3D) {
    if (!(options.root instanceof Node3D) || options.root.destroyed) {
      throw new TypeError('VisualEffectSystem3D requires a live native spatial root.');
    }

    this._root = options.root;
    this._capacity = options.capacity ?? 1024;
    this._resources = { ...options.resources };

    if (!Number.isInteger(this._capacity) || this._capacity < 1 || this._capacity > 65536) {
      throw new RangeError('VisualEffectSystem3D capacity must be an integer in [1, 65536].');
    }
  }

  public get activeCount(): number {
    return this._instances.size;
  }

  public onAttach(_context: SystemContext): void {
    this._requireRoot();
  }

  /** Registry suspension only stops phases; detachment cancels owned live instances. */
  public onDetach(): void {
    if (this._destroyed || this._detaching) {
      return;
    }

    this._detaching = true;

    try {
      this.cancelAll();
    } finally {
      this._detaching = false;
    }
  }

  public play<D extends EffectParameterDeclarations>(
    definition: VisualEffect3D<D>,
    options: VisualEffectPlayOptions3D<D> = {},
  ): VisualEffectInstance3D<D> {
    this._requireAvailable();
    const resources = Object.fromEntries(
      Object.entries(this._resources).filter(([name]) => Object.hasOwn(definition.document.resources, name)),
    );
    const instance = new VisualEffectInstance3D(definition, { ...options, resources: { ...resources, ...options.resources } });
    const erased = instance as unknown as VisualEffectInstance3D;

    const activate = (): void => {
      try {
        this._requireAvailable();
        this._instances.add(erased);
        this._root.addChild(instance);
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
        instance.removeFromParent();
      },
      () => this._requireRoot(),
    );
    activate();

    return instance;
  }

  public update(delta: Seconds): void {
    if (!this._destroyed && !this._detaching) {
      this._instances.update(delta);
    }
  }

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
    this._instances.destroy();
  }

  private _requireRoot(): void {
    if (this._destroyed || this._detaching || this._root.destroyed) {
      throw new Error('Spatial visual effects need a live system and spatial root.');
    }
  }

  private _requireAvailable(): void {
    this._requireRoot();

    if (this._instances.size >= this._capacity) {
      throw new RangeError('VisualEffectSystem3D instance capacity is exhausted.');
    }
  }
}
