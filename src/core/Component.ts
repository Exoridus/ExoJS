import type { Scene } from '#core/scene/Scene';

import type { ComponentNode, ComponentNodeRuntime } from './ComponentNode';
import type { ComponentRuntime } from './ComponentRuntime';
import type { SceneNode } from './SceneNode';
import { hookOwnerName, requireSynchronousHook } from './syncHooks';
import type { Synchronous } from './types';

const hookRemedy =
  'Component hooks run synchronously and are never awaited; start asynchronous work from them and keep its handle instead.';

/** The thenable guard every component hook result passes through. @internal */
export const requireSynchronousComponentHook = (component: object, hook: string, result: unknown): void => {
  if (result !== undefined) {
    requireSynchronousHook(result, `${hookOwnerName(component, 'Component')}.${hook}()`, hookRemedy);
  }
};

/**
 * Any concrete or abstract component class: the token {@link SceneNode.getComponent}
 * and {@link Scene.query} look components up by. Matching is by exact class
 * identity - a subclass is a different token.
 */
export type ComponentClass<C extends Component<ComponentNode> = Component> = abstract new (...args: never[]) => C;

/** Class token accepted by dimension-neutral queries and native component hosts. */
export type ComponentToken = ComponentClass<Component<ComponentNode>>;

/** The declared host type of a component, used to retain dimensional query inference. */
export type ComponentNodeOf<C extends Component<ComponentNode>> = C[typeof componentHost];

/**
 * The node type a component requires as its host - what a compile error names
 * when {@link SceneNode.addComponent} is given a component for another kind of
 * node. No value has this shape; it only appears in diagnostics.
 */
export interface ComponentHost<H> {
  readonly [componentHostRequirement]: H;
}

/**
 * Accepts a component of type `C` on a node of type `H` when `H` is the
 * component's declared host type or a subtype of it, and otherwise requires a
 * {@link ComponentHost} no component carries. A conditional rather than a
 * contravariant function member, so the check also holds for consumers that
 * compile without `strictFunctionTypes`.
 */
export type ComponentHostCheck<H, C extends Component<ComponentNode>> = H extends C[typeof componentHost]
  ? unknown
  : ComponentHost<C[typeof componentHost]>;

/**
 * Any component a node of type `H` accepts: one whose declared host type is
 * `H` or a supertype of it, the rule {@link SceneNode.addComponent} applies.
 * Types a list of components for one kind of node, such as the JSX
 * `components` prop, where each element is checked on its own. The check
 * also holds for consumers that compile without `strictFunctionTypes`.
 *
 * It has the public members of {@link Component} but no declared host type,
 * so `addComponent` does not accept a value of this type; keep the
 * component's own type for that.
 */
// `in H`: two ComponentFor types compare by their host types alone, never structurally, where the
// branded parameters below would also match in the unsound direction.
export interface ComponentFor<in H> extends Omit<Component<ComponentNode>, typeof componentHost | typeof componentHostSink> {
  // The host is intersected with a ComponentHost no value carries, so even a bivariant parameter
  // comparison with a component's carrier holds in one direction only: H must extend its host type.
  readonly [componentHostSink]: { readonly accept: (host: H & ComponentHost<H>) => void };
}

/** Errors raised by teardown steps that must not stop the steps after them. */
const rethrowFirst = (errors: readonly unknown[]): void => {
  if (errors.length > 0) {
    throw errors[0];
  }
};

/**
 * A unit of state or capability attached to a {@link SceneNode}: a tag, a
 * stat block, an event-driven helper. A component is constructed by the caller
 * and attached with {@link SceneNode.addComponent}; the node keeps at most one
 * instance per exact component class.
 *
 * A plain component is never called per frame. Behaviour that must run every
 * frame derives from {@link BehaviorComponent} instead, or is written as a
 * system over a {@link Scene.query}.
 *
 * Lifecycle, as seen from the hooks:
 *
 * - {@link onAttach} when the component is attached to a node, and
 *   {@link onDetach} when it is removed from it. They concern the node alone:
 *   `onAttach` can run while the node is not in any scene yet.
 * - {@link onEnable} once the component is attached, {@link enabled}, and its
 *   node belongs to the root or UI layer of an active scene; {@link onDisable}
 *   when any of that stops being true - the component is disabled, its node
 *   leaves the scene, the scene is retained or ends. Pausing the scene is not
 *   one of them: a paused scene's components stay enabled.
 * - {@link onSceneChange} whenever the node enters or leaves a scene, including
 *   while dormant. This notification runs immediately after ownership changes,
 *   so resources queued before activation can be released when the node leaves.
 * - {@link onDestroy} once, after {@link destroy}.
 *
 * Every hook must be synchronous, exactly like {@link Scene.update}.
 *
 * `N` is the node type this component may be attached to: a component written
 * for sprites declares `Component<Sprite>`, and attaching it to a plain
 * container is a compile error.
 *
 * @example
 * ```ts
 * class Health extends Component {
 *   public current = 100;
 * }
 *
 * const health = enemy.addComponent(new Health());
 * enemy.getComponent(Health)?.current; // 100
 * ```
 */
export abstract class Component<N extends ComponentNode = SceneNode> {
  /** Type-only carrier of the accepted host type, read by {@link ComponentHostCheck}. Never present at runtime. */
  declare public readonly [componentHost]: N;
  /** Type-only carrier of the accepted host type, read by {@link ComponentFor}. Never present at runtime. */
  // A method, whose parameter compares bivariantly, so this carrier leaves Component covariant in N.
  declare public readonly [componentHostSink]: { accept(host: N): void };

  private _node: N | null = null;
  private _enabled = true;
  private _active = false;
  private _destroyed = false;

  /**
   * The runtime of the scene this component belongs to, while its node is under
   * that scene's root or UI layer. Owned by that runtime.
   * @internal
   */
  public _runtime: ComponentRuntime | null = null;
  /** Distinguish an attachment from a later one, even on the same node. @internal */
  public _attachment = 0;
  /** Whether {@link _runtime} has published this component to its index. @internal */
  public _member = false;
  /** Monotonic stamp of the publication; iterations started earlier skip it. @internal */
  public _joinStamp = 0;
  /** Stamp of the last {@link markChanged} in {@link _runtime}'s clock, or `0`. @internal */
  public _changeStamp = 0;
  /** Whether a frame dispatch list may call this component this frame. @internal */
  public _ticking = false;
  /**
   * The runtime whose update list holds this component's entry. The entry may be stale, left behind
   * while that runtime's frame is open, so the owner is not necessarily {@link _runtime}. @internal
   */
  public _updateListOwner: ComponentRuntime | null = null;
  /** Like {@link _updateListOwner}, for the fixed-update list. @internal */
  public _fixedListOwner: ComponentRuntime | null = null;

  /**
   * The node this component is attached to.
   *
   * @throws If the component is not attached - before {@link SceneNode.addComponent},
   *   after {@link SceneNode.removeComponent}, or once destroyed.
   */
  public get node(): N {
    if (this._node === null) {
      throw new Error(
        `${this.constructor.name || 'Component'}.node was read while the component is not attached to a node. ` +
          'Attach it with node.addComponent(...) first, and check `attached` where it may have been removed.',
      );
    }

    return this._node;
  }

  /** Whether the component is attached to a node. */
  public get attached(): boolean {
    return this._node !== null;
  }

  /**
   * The component's own switch. `true` by default. Turning it off disables
   * an active component (and stops a {@link BehaviorComponent}'s frame hooks)
   * without detaching it: it stays on its node and in {@link Scene.query}
   * results. Turning it back on enables it again once its node is in an active
   * scene - during a frame, from the next frame on.
   */
  public get enabled(): boolean {
    return this._enabled;
  }

  public set enabled(value: boolean) {
    if (this._enabled === value) {
      return;
    }

    this._enabled = value;
    this._runtime?.onEnabledChanged(this);
  }

  /**
   * Whether the component is enabled in an active scene right now: between its
   * {@link onEnable} and {@link onDisable}. Stays `true` while the scene is
   * paused.
   */
  public get active(): boolean {
    return this._active;
  }

  /** Whether {@link destroy} has run. A destroyed component cannot be attached again. */
  public get destroyed(): boolean {
    return this._destroyed;
  }

  /**
   * The scene whose root or UI layer the component's node belongs to, or
   * `null` while it belongs to none. A retained scene still counts.
   */
  public get scene(): Scene | null {
    return this._runtime?.scene ?? null;
  }

  /**
   * Report that this component's state changed, so every change observer
   * ({@link ComponentQuery.changed}) over a query that matches it lists its
   * node once in its next pass. Nothing is tracked automatically: call it after
   * the writes other code should react to.
   *
   * Cheap and idempotent within a pass: it stores one number, whatever the
   * number of observers. A component outside any scene has nothing to report
   * to; joining a scene counts as a change on its own.
   */
  public markChanged(): void {
    this._runtime?.markChanged(this);
  }

  /**
   * End the component for good: disable it if active, detach it from its node
   * if attached, then run {@link onDestroy}. Idempotent. Destroying a node
   * destroys every component still attached to it.
   *
   * Every step runs even when a hook throws; the first error is rethrown
   * afterwards.
   */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    const errors: unknown[] = [];

    if (this._node !== null) {
      try {
        this._node.removeComponent(this);
      } catch (error) {
        errors.push(error);
      }
    }

    try {
      requireSynchronousComponentHook(this, 'onDestroy', this.onDestroy());
    } catch (error) {
      errors.push(error);
    }

    rethrowFirst(errors);
  }

  /** Called after the component was attached to {@link node}. The node may not be in any scene yet. */
  protected onAttach(): Synchronous {
    // Override in subclass.
  }

  /** Called after the component was removed from its node; {@link node} is no longer readable. */
  protected onDetach(): Synchronous {
    // Override in subclass.
  }

  /** Called when the component becomes {@link active}. Release in {@link onDisable} what this acquires. */
  protected onEnable(): Synchronous {
    // Override in subclass.
  }

  /** Called when the component stops being {@link active}. */
  protected onDisable(): Synchronous {
    // Override in subclass.
  }

  /**
   * Called after {@link scene} changes, including while inactive. `previous`
   * is the scene just left, or `null` on entry. Runs during the ownership
   * change itself; a hook that moves the node can trigger another notification.
   */
  protected onSceneChange(_previous: Scene | null): Synchronous {
    // Override in subclass.
  }

  /** Called once, at the end of {@link destroy}. */
  protected onDestroy(): Synchronous {
    // Override in subclass.
  }

  /** Bind to `node` and run {@link onAttach}; rolls the binding back if the hook throws. @internal */
  public _attachTo(node: ComponentNodeRuntime, rollback: () => void): void {
    const attachment = this._attachment;
    this._node = node as unknown as N;

    try {
      requireSynchronousComponentHook(this, 'onAttach', this.onAttach());
    } catch (error) {
      if (this._attachment === attachment) {
        this._node = null;
        rollback();
      }

      throw error;
    }
  }

  /** Unbind from the node and run {@link onDetach}. @internal */
  public _detachFromNode(releaseSlot: () => void): void {
    const attachment = this._attachment;
    const errors: unknown[] = [];

    try {
      this._runtime?.leave(this);
    } catch (error) {
      errors.push(error);
    }

    // A disable or scene-change hook may already have removed this binding.
    if (this._attachment === attachment) {
      this._attachment++;
      releaseSlot();
      this._node = null;

      try {
        requireSynchronousComponentHook(this, 'onDetach', this.onDetach());
      } catch (error) {
        errors.push(error);
      }
    }

    rethrowFirst(errors);
  }

  /** A sibling teardown may already have transferred this component. @internal */
  public _destroyIfAttachedTo(node: ComponentNode): void {
    if (this._node === node) {
      this.destroy();
    }
  }

  /** Mark active and run {@link onEnable}; a throwing hook leaves it inactive. @internal */
  public _enable(): void {
    const attachment = this._attachment;
    const runtime = this._runtime;
    this._active = true;

    try {
      requireSynchronousComponentHook(this, 'onEnable', this.onEnable());
    } catch (error) {
      if (attachment === this._attachment && runtime === this._runtime) {
        this._active = false;
      }

      throw error;
    }
  }

  /** Mark inactive and run {@link onDisable}. @internal */
  public _disable(): void {
    this._active = false;
    requireSynchronousComponentHook(this, 'onDisable', this.onDisable());
  }

  /** Change scene ownership and notify even a dormant component. @internal */
  public _setRuntime(runtime: ComponentRuntime | null): void {
    const previous = this.scene;

    this._runtime = runtime;

    if (previous !== this.scene) {
      requireSynchronousComponentHook(this, 'onSceneChange', this.onSceneChange(previous));
    }
  }
}

/**
 * Key for {@link Component}'s host-type carrier. Deliberately not exported:
 * nothing outside the component contract can fabricate a matching key, so an
 * object only satisfies a component type by actually being one.
 */
declare const componentHost: unique symbol;

/** Key of {@link Component}'s parameter-position host carrier; not exported for the same reason. */
declare const componentHostSink: unique symbol;

/** Key of {@link ComponentHost}; never carried by any value. */
declare const componentHostRequirement: unique symbol;
