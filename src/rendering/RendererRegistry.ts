import { Registry } from '#core/Registry';
import type { RendererBinding } from '#core/extensions/Extension';

import type { Drawable } from './Drawable';
import type { RenderBackend } from './RenderBackend';
import type { DrawableConstructor, Renderer } from './Renderer';

/** Climbs one step up the prototype chain, returning the parent constructor. */
const parentConstructor = (type: DrawableConstructor): DrawableConstructor | null => {
  const prototype = Object.getPrototypeOf(type.prototype) as { constructor?: DrawableConstructor } | null;

  return prototype?.constructor ?? null;
};

/**
 * Instance-based renderer registry.
 *
 * Maps drawable constructors to renderer instances. Each drawable type
 * has exactly one renderer. The registry manages connect/disconnect
 * lifecycle for all registered renderers.
 *
 * Resolution walks the prototype chain so sprite-backed subclasses such
 * as Text and Video can intentionally reuse the Sprite renderer.
 *
 * A drawable class can carry its own default renderer as a static
 * `rendererBinding` (see {@link Drawable.rendererBinding}). The first time a
 * connected registry resolves an instance whose nearest registered or
 * self-describing class is such a type, it creates that renderer for this
 * backend and binds it like an explicit registration. An explicit registration
 * for the same class, made before first use, takes precedence.
 *
 * Used internally by backend managers. Exposed publicly for advanced
 * custom renderer registration.
 * @advanced
 */
export class RendererRegistry<Runtime extends RenderBackend> {
  private readonly _renderers = new Registry<DrawableConstructor, Renderer<Runtime>>({
    walk: parentConstructor,
    dispose: renderer => {
      renderer.disconnect();

      renderer.destroy?.();
    },
  });
  private readonly _resolved = new Map<DrawableConstructor, Renderer<Runtime>>();
  private _backend: Runtime | null = null;

  /**
   * Register a renderer for a specific drawable type.
   *
   * If the registry is already connected to a backend, the renderer
   * is connected immediately. Registration must happen before the
   * first draw call for the given drawable type.
   *
   * @throws Error if a renderer is already registered for this drawable type.
   */
  public registerRenderer<Target extends Drawable>(drawableType: DrawableConstructor<Target>, renderer: Renderer<Runtime, Target>): void {
    if (this._renderers.hasOwn(drawableType)) {
      throw new Error(`A renderer is already registered for ${drawableType.name}.`);
    }

    // Widen TDrawable to Drawable for storage. Safe because the map key
    // guarantees the correct drawable type is always paired at lookup.
    this._renderers.set(drawableType, renderer);
    this._resolved.clear();

    if (this._backend !== null) {
      (renderer as Renderer<Runtime>).connect(this._backend);
    }
  }

  /**
   * Atomically bind all `targets` to `renderer`.
   * Validates every target before mutating any map entry.
   * Clears the resolution cache exactly once after all entries are written.
   * @internal
   */
  public bindRenderer(targets: readonly DrawableConstructor[], renderer: Renderer<Runtime>): void {
    if (targets.length === 0) {
      throw new Error('A RendererBinding must declare at least one target.');
    }

    // Validate: no duplicate targets within this call
    const seen = new Set<DrawableConstructor>();

    for (const target of targets) {
      if (seen.has(target)) {
        throw new Error(`A RendererBinding declares the same target ${target.name} more than once.`);
      }

      seen.add(target);
    }

    // Validate: no target already registered - throw before any mutation
    for (const target of targets) {
      if (this._renderers.hasOwn(target)) {
        throw new Error(`A renderer is already registered for ${target.name}.`);
      }
    }

    // All validation passed - atomically install all mappings
    for (const target of targets) {
      this._renderers.set(target, renderer);
    }

    // Invalidate resolution cache once
    this._resolved.clear();

    // Connect renderer if already connected
    if (this._backend !== null) {
      renderer.connect(this._backend);
    }
  }

  /**
   * Iterate all registered renderers, deduplicated by instance.
   * Used by managers to dispatch lifecycle hooks (e.g. WebGPU pipeline
   * pre-warmup) to whichever renderers expose them.
   */
  public renderers(): Iterable<Renderer<Runtime>> {
    return this._renderers.uniqueValues();
  }

  /**
   * Find the renderer responsible for `drawable`.
   * Uses a first-resolution cache - after warm-up, a single Map.get.
   * Falls back to prototype-chain walk on cache miss.
   *
   * @throws Error if no renderer is found for the drawable's type.
   */
  public resolve(drawable: Drawable): Renderer<Runtime> {
    const ctor = drawable.constructor as DrawableConstructor;
    const cached = this._resolved.get(ctor);

    if (cached !== undefined) {
      return cached;
    }

    this._installDefaultRenderer(ctor);

    const renderer = this._renderers.resolve(ctor);

    if (!renderer) {
      if (this._backend === null) {
        throw new Error(`No renderer is available for ${drawable.constructor.name} while the registry is not connected to a backend.`);
      }

      throw new Error(
        `No renderer registered for ${drawable.constructor.name}. ` +
          'Give the class a static rendererBinding, or register a renderer for it through an extension in ApplicationOptions.extensions.',
      );
    }

    this._resolved.set(ctor, renderer);

    return renderer;
  }

  /**
   * Install the default renderer of the most specific class in `ctor`'s chain
   * that declares one, unless a registration at that level or below already
   * answers. Runs only on a resolution-cache miss, never per draw.
   */
  private _installDefaultRenderer(ctor: DrawableConstructor): void {
    const backend = this._backend;

    if (backend === null) {
      return;
    }

    for (let type: DrawableConstructor | null = ctor; type !== null; type = parentConstructor(type)) {
      if (this._renderers.hasOwn(type)) {
        return;
      }

      // Own property only: an inherited static would make every subclass a
      // second installation site for its base's binding.
      const binding = Object.hasOwn(type, 'rendererBinding')
        ? (type as { readonly rendererBinding?: RendererBinding }).rendererBinding
        : undefined;

      if (binding === undefined) {
        continue;
      }

      const targets = binding.targets.filter(target => !this._renderers.hasOwn(target));
      const renderer = targets.length === 0 ? undefined : binding.create(backend);

      if (renderer !== undefined) {
        this.bindRenderer(targets, renderer);
      }

      return;
    }
  }

  /**
   * Connect all registered renderers to the given backend.
   * A renderer bound to several targets is connected exactly once.
   */
  public connect(backend: Runtime): void {
    this._backend = backend;

    for (const renderer of this._renderers.uniqueValues()) {
      renderer.connect(backend);
    }
  }

  /**
   * Disconnect all registered renderers from the current backend.
   * A renderer bound to several targets is disconnected exactly once.
   */
  public disconnect(): void {
    this._backend = null;
    const failures: unknown[] = [];

    for (const renderer of this._renderers.uniqueValues()) {
      try {
        renderer.disconnect();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Failed to disconnect renderers.');
    }
  }

  /**
   * Disconnect all registered renderers and clear the registry.
   * Deduplicates across multi-target bindings so each shared renderer
   * instance is disconnected and destroyed exactly once.
   */
  public destroy(): void {
    this._renderers.destroy();
    this._resolved.clear();
    this._backend = null;
  }
}
