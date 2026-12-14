import type { AnimationSystem } from '#animation/AnimationSystem';
import type { CompletionOutcome } from '#core/Completion';
import { Component } from '#core/Component';
import type { ComponentNode } from '#core/ComponentNode';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { Signal } from '#core/Signal';

import type { AnimationEvent, AnimationSampler, AnimationSource } from './AnimationClip';
import { AnimationPlayback } from './AnimationPlayback';
import { AnimationPose, type AnimationTarget } from './AnimationPose';

export { AnimationPlayback } from './AnimationPlayback';

/** Values a controller's transition conditions read. Set them with {@link AnimationController.set}. */
export type AnimationParameters = Record<string, number | boolean>;

/** The constraint on a parameter type: every property is a number or a boolean. Interfaces satisfy it as well as type literals. */
export type AnimationParameterShape<P> = { readonly [K in keyof P]: number | boolean };

/** Parameter values as declared, with literal `true`/`false`/number types widened. */
export type AnimationParameterValues<P extends AnimationParameterShape<P>> = {
  readonly [K in keyof P]: P[K] extends boolean ? boolean : number;
};

/** Read-only view of the state a layer is playing, as conditions see it. */
export interface AnimationStateInfo {
  readonly name: string;
  /** Seconds into the current loop. */
  readonly time: number;
  /** `time / duration`, 0 for a source without a finite duration. */
  readonly progress: number;
  /** Whether a non-looping state has reached its end. */
  readonly completed: boolean;
  /** Loops completed since the state was entered. */
  readonly loops: number;
}

/** A transition condition: parameters plus the state the layer is in. */
export type AnimationCondition<P extends AnimationParameterShape<P>> = (
  parameters: AnimationParameterValues<P>,
  state: AnimationStateInfo,
) => boolean;

/**
 * Which channels a layer may drive: path prefixes (`'arm_l'` matches
 * `'arm_l/rotation'` and `'arm_l'` itself), or a function returning a weight
 * in 0..1 (or a boolean) per channel path.
 */
export type AnimationMask = readonly string[] | ((path: string) => number | boolean);

/** A state: what to play and how it may be interrupted. */
export interface AnimationStateOptions<P extends AnimationParameterShape<P>, S extends string, E extends AnimationEvent = AnimationEvent> {
  readonly clip: AnimationSource<E>;
  /** Defaults to the clip's own `loop`. */
  readonly loop?: boolean;
  /** Playback rate, constant or derived from the parameters every update. Negative rates are treated as 0. */
  readonly speed?: number | ((parameters: AnimationParameterValues<P>) => number);
  /** State to cross-fade into when this non-looping state completes. Bypasses priorities. */
  readonly next?: NoInfer<S>;
  /** Cross-fade duration in seconds into this state, unless the request names its own. */
  readonly fade?: number;
  /**
   * Requests to switch away from this state while it runs are refused unless
   * the requested state has a higher priority, or an equal one while this
   * state is {@link interruptible}. A completed state never blocks. Default 0.
   */
  readonly priority?: number;
  /** Whether states of equal priority may interrupt this one. Default `true`. */
  readonly interruptible?: boolean;
}

/**
 * An automatic transition, checked once per update in declaration order; the
 * first one that applies wins.
 */
export interface AnimationTransitionOptions<P extends AnimationParameterShape<P>, S extends string> {
  /** States this transition leaves from; omitted means any state, including an idle layer. */
  readonly from?: NoInfer<S> | ReadonlyArray<NoInfer<S>>;
  readonly to: NoInfer<S>;
  readonly when?: AnimationCondition<P>;
  /** Fire only while this trigger is pending, consuming it. See {@link AnimationController.trigger}. */
  readonly trigger?: string;
  /** Cross-fade seconds; defaults to the target state's `fade`, then the controller's. */
  readonly fade?: number;
}

/** A group of states evaluated together and blended over the layers below it. */
export interface AnimationLayerOptions<P extends AnimationParameterShape<P>, S extends string, E extends AnimationEvent = AnimationEvent> {
  readonly states: Readonly<Partial<Record<S, AnimationSource<E> | AnimationStateOptions<P, S, E>>>>;
  readonly transitions?: ReadonlyArray<AnimationTransitionOptions<P, S>>;
  /** State entered on the first update. The base layer defaults to its first state; other layers start idle. */
  readonly initial?: NoInfer<S> | null;
  /** Default 1. */
  readonly weight?: number;
  readonly mask?: AnimationMask;
  /**
   * `'override'` (default) replaces the layers below by the layer weight;
   * `'additive'` adds its values as offsets, for recoil, breathing or aim
   * adjustments authored as deltas. Discrete channels are never additive.
   */
  readonly blend?: 'override' | 'additive';
}

/** Options for an {@link AnimationController}. The top-level states form the base layer. */
export interface AnimationControllerOptions<
  P extends AnimationParameterShape<P>,
  S extends string,
  E extends AnimationEvent = AnimationEvent,
> extends AnimationLayerOptions<P, S, E> {
  readonly parameters?: P;
  /** Additional layers above the base, in evaluation order. State names are unique across all layers. */
  readonly layers?: Readonly<Record<string, AnimationLayerOptions<P, S, E>>>;
  /** Object animated; defaults to the node the controller is attached to. */
  readonly target?: object;
  /** Default cross-fade seconds. Default 0. */
  readonly fade?: number;
  /** Scene pause policy while attached. Default {@link SceneAvailability.Active}: a paused scene freezes the controller. */
  readonly when?: SceneAvailability;
  /** Frame playback is the default; `fixed` samples and dispatches events before every physics step. */
  readonly clock?: 'frame' | 'fixed';
}

/** Options for {@link AnimationController.play}. */
export interface AnimationPlayOptions {
  /** Cross-fade seconds; defaults to the state's `fade`, then the controller's. */
  readonly fade?: number;
  /** Restart the state when it is already playing. Default `false`: the running playback is returned. */
  readonly restart?: boolean;
  /** Ignore priorities. */
  readonly force?: boolean;
}

const completed: CompletionOutcome = Object.freeze({ status: 'completed', value: undefined });
const cancelled: CompletionOutcome = Object.freeze({ status: 'cancelled' });
const maxEntriesPerLayer = 8;
const maxChainedStates = 8;
const maxEventLoops = 64;

interface StateRuntime<E extends AnimationEvent> {
  readonly name: string;
  readonly layer: LayerRuntime<E>;
  readonly source: AnimationSource<E>;
  readonly loop: boolean;
  readonly speed: number | ((parameters: Readonly<AnimationParameters>) => number);
  readonly next: StateRuntime<E> | null;
  readonly fade: number | undefined;
  readonly priority: number;
  readonly interruptible: boolean;
  sampler: AnimationSampler | null;
}

interface Entry<E extends AnimationEvent> {
  readonly state: StateRuntime<E>;
  readonly playback: AnimationPlayback;
  readonly eventGeneration: number;
  time: number;
  weight: number;
  loops: number;
  completed: boolean;
  completionPending: boolean;
}

const cancelInterrupted = <E extends AnimationEvent>(entry: Entry<E>): void => {
  // A state crossed at the end of this update still awaits sampling/finalization.
  // Its complete notification retains the run even after a successor replaces it.
  if (!entry.completionPending) {
    entry.playback._settle(cancelled);
  }
};

interface TransitionRuntime<E extends AnimationEvent> {
  readonly from: ReadonlySet<StateRuntime<E>> | null;
  readonly to: StateRuntime<E>;
  readonly when: ((parameters: Readonly<AnimationParameters>, state: AnimationStateInfo) => boolean) | undefined;
  readonly trigger: string | undefined;
  readonly fade: number | undefined;
}

interface LayerRuntime<E extends AnimationEvent> {
  readonly name: string;
  readonly additive: boolean;
  readonly maskSpec: AnimationMask | undefined;
  readonly initial: StateRuntime<E> | null;
  readonly entries: Array<Entry<E>>;
  eventGeneration: number;
  transitions: Array<TransitionRuntime<E>>;
  weight: number;
  configuredWeight: number;
  targetWeight: number;
  weightRate: number;
  /** Cross-fade rate of the newest entry, in weight per second. */
  fadeRate: number;
  mask: Float32Array | null;
  maskSize: number;
}

type Notification<E extends AnimationEvent> =
  | { kind: 'enter' | 'exit' | 'complete'; state: string; entry: Entry<E> | null; event: null }
  | { kind: 'event'; state: string; entry: Entry<E>; event: E };

const isStateOptions = <E extends AnimationEvent>(
  value: AnimationSource<E> | AnimationStateOptions<AnimationParameters, string, E>,
): value is AnimationStateOptions<AnimationParameters, string, E> => !('bind' in value) && 'clip' in value;

const checkFade = (fade: number | undefined, where: string): number | undefined => {
  if (fade !== undefined && (!Number.isFinite(fade) || fade < 0)) {
    throw new Error(`${where} has an invalid fade (${fade}); use a finite number of seconds >= 0.`);
  }

  return fade;
};

const maskWeight = (mask: AnimationMask, path: string): number => {
  if (typeof mask === 'function') {
    const weight = mask(path);

    if (typeof weight === 'boolean') {
      return weight ? 1 : 0;
    }

    return Math.min(1, Math.max(0, weight));
  }

  for (const prefix of mask) {
    if (path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) {
      return 1;
    }
  }

  return 0;
};

/**
 * Plays named states built from {@link AnimationSource}s (clips, sprite
 * frame sequences, procedural sources) on one target, switches between them
 * on parameter-driven transitions, cross-fades and layers them, and reports
 * timeline events.
 *
 * `E` is the event union shared by the sources. A shared authored schema is
 * inferred; independently typed sources can be combined with an explicit
 * union. Untyped sources keep their payloads `unknown`. When supplying `P`
 * and `S` explicitly, also supply `E` to retain typed events.
 *
 * Attach it to a node with {@link SceneNode.addComponent}: the node becomes
 * the target, and the controller is advanced once per frame by the
 * application's {@link AnimationSystem} in the pre-frame phase - before fixed
 * steps, so physics and gameplay in the same frame observe the pose that
 * frame renders. Parameters set during a frame take effect on the next
 * update. A controller that is not attached is driven with {@link update}.
 *
 * Each update, per layer: the first applicable transition fires, playback
 * advances, cross-fades progress; then the pose is blended layer by layer and
 * written to the target, and only after that are state notifications and
 * timeline events dispatched, so handlers observe the pose of the frame that
 * crossed the event. A handler may play other states; events of a state that
 * a handler replaced are not dispatched any more.
 *
 * Numeric channels cross-fade; discrete channels (frames, attachments) switch
 * to the newly started state at once. Events fire only for the state a layer
 * is moving to, never for the one fading out, so a hit marker cannot fire
 * twice.
 *
 * @example
 * ```ts
 * const anim = hero.addComponent(new AnimationController({
 *   parameters: { speed: 0, grounded: true },
 *   states: {
 *     idle: idleClip,
 *     run: { clip: runClip, speed: p => 0.5 + p.speed / 200 },
 *     attack: { clip: attackClip, next: 'idle', priority: 1 },
 *   },
 *   transitions: [
 *     { from: 'idle', to: 'run', when: p => p.speed > 10 },
 *     { from: 'run', to: 'idle', when: p => p.speed <= 10 },
 *   ],
 *   fade: 0.1,
 * }));
 *
 * anim.set('speed', Math.abs(body.velocity.x));
 * anim.onEvent.add(event => event.name === 'hit' && dealDamage());
 * yield* context.waitFor(anim.play('attack'));
 * ```
 */
export class AnimationController<
  P extends AnimationParameterShape<P> = AnimationParameters,
  S extends string = string,
  const E extends AnimationEvent = AnimationEvent,
> extends Component<ComponentNode> {
  /** Dispatched for every timeline event the playing state crosses. */
  public readonly onEvent = new Signal<[event: E, state: S]>();
  public readonly onStateEnter = new Signal<[state: S]>();
  public readonly onStateExit = new Signal<[state: S]>();
  /** Dispatched when a non-looping state reaches its end. */
  public readonly onStateComplete = new Signal<[state: S]>();
  /** Multiplies every state's playback rate. */
  public speed = 1;
  /** A paused controller neither advances nor transitions; {@link evaluate} still writes the pose. */
  public paused = false;

  private readonly _parameters: P;
  private readonly _layers: Array<LayerRuntime<E>> = [];
  private readonly _states = new Map<string, StateRuntime<E>>();
  private readonly _triggers = new Set<string>();
  private readonly _notifications: Array<Notification<E>> = [];
  private readonly _pendingCompletions = new Set<Entry<E>>();
  private _completionHolds = 0;
  private _dispatching = false;
  private _notificationIndex = 0;
  private readonly _infos = new WeakMap<
    LayerRuntime<E>,
    { name: string; time: number; progress: number; completed: boolean; loops: number }
  >();
  private readonly _explicitTarget: object | null;
  private readonly _defaultFade: number;
  private readonly _when: SceneAvailability;
  private readonly _clock: 'frame' | 'fixed' | undefined;
  private _pose: AnimationPose | null = null;
  /** Seconds the layer being advanced still has to cover. A field, not an argument: non-inlined calls box their double arguments. */
  private _step = 0;
  private _started = false;
  private _system: AnimationSystem | null = null;
  private _scheduledSystem: AnimationSystem | null = null;

  /** @throws When states, transitions or layers reference unknown states, repeat a state name, or carry invalid numbers. */
  public constructor(options: AnimationControllerOptions<P, S, E>);
  /** Heterogeneous sources without a shared event schema keep the untyped event contract. */
  /* eslint-disable @typescript-eslint/unified-signatures -- A union signature infers E before falling back and rejects heterogeneous sources. */
  public constructor(options: AnimationControllerOptions<P, S> & (AnimationEvent extends NoInfer<E> ? unknown : never));
  /* eslint-enable @typescript-eslint/unified-signatures */
  public constructor(options: AnimationControllerOptions<P, S, E>) {
    super();

    const parameters: AnimationParameters = { ...options.parameters };

    this._parameters = parameters as P;
    this._explicitTarget = options.target ?? null;
    this._defaultFade = checkFade(options.fade, 'AnimationController') ?? 0;
    this._when = options.when ?? SceneAvailability.Active;
    this._clock = options.clock;

    const layerOptions: Array<[string, AnimationLayerOptions<P, S, E>]> = [['base', options], ...Object.entries(options.layers ?? {})];
    const pending: Array<[LayerRuntime<E>, AnimationLayerOptions<P, S, E>]> = [];

    for (const [name, layer] of layerOptions) {
      pending.push([this._createLayer(name, layer, name === 'base'), layer]);
    }

    // Transitions and `next` may point at states of any layer declared later.
    for (const [layer, config] of pending) {
      layer.transitions = (config.transitions ?? []).map((transition, index) => this._createTransition(layer, transition, index));
    }

    for (const [layer, config] of pending) {
      for (const [name, state] of Object.entries(config.states) as Array<[string, AnimationSource<E> | AnimationStateOptions<P, S, E>]>) {
        const entry = state as AnimationSource<E> | AnimationStateOptions<AnimationParameters, string, E>;
        const next = isStateOptions(entry) ? entry.next : undefined;

        if (next !== undefined) {
          const runtime = this._states.get(name)!;

          (runtime as { next: StateRuntime<E> | null }).next = this._requireState(next, `State "${name}" next`, layer);
        }
      }
    }
  }

  /** Current parameter values. Change them with {@link set}. */
  public get parameters(): AnimationParameterValues<P> {
    return this._parameters as AnimationParameterValues<P>;
  }

  /** The object the controller animates, or `null` before it has one. */
  public get target(): object | null {
    return this._explicitTarget ?? (this.attached ? this.node : null);
  }

  /** Clock of this controller; a target with its own finalizer must use the same clock. */
  public get animationClock(): 'frame' | 'fixed' {
    return this._resolveClock();
  }

  /** Names of the layers, base first. */
  public get layers(): readonly string[] {
    return this._layers.map(layer => layer.name);
  }

  /** @throws When `name` is not a declared parameter or `value` has another type. */
  public set<K extends keyof P & string>(name: K, value: AnimationParameterValues<P>[K]): this {
    const current = this._parameters[name] as unknown;

    if (current === undefined) {
      throw new Error(`AnimationController has no parameter "${name}"; declare it in options.parameters.`);
    }

    if (typeof current !== typeof value) {
      throw new Error(`AnimationController parameter "${name}" is a ${typeof current}, not a ${typeof value}.`);
    }

    (this._parameters as Record<string, number | boolean>)[name] = value;

    return this;
  }

  /**
   * Raise a one-shot trigger. It stays pending until the next update's
   * transitions have been checked; a transition naming it consumes it.
   */
  public trigger(name: string): this {
    this._triggers.add(name);

    return this;
  }

  /** The state a layer is playing or moving to, or `null` while the layer is idle. */
  public state(layer = 'base'): S | null {
    const entries = this._requireLayer(layer).entries;

    return entries.length > 0 ? (entries[entries.length - 1]!.state.name as S) : null;
  }

  /** A snapshot of the state a layer is playing, or `null` while it is idle. */
  public info(layer = 'base'): AnimationStateInfo | null {
    const runtime = this._requireLayer(layer);

    return runtime.entries.length > 0 ? { ...this._info(runtime) } : null;
  }

  /**
   * Switch the state's layer to `state`, cross-fading over `fade` seconds.
   * Requesting the state that is already playing returns its playback unless
   * `restart` is set. A request a running state's priority refuses returns a
   * playback that is already cancelled.
   */
  public play(state: S, options: AnimationPlayOptions = {}): AnimationPlayback {
    const runtime = this._requireState(state, 'play()');
    const layer = runtime.layer;
    const current = layer.entries[layer.entries.length - 1];
    const fade = checkFade(options.fade, `play("${state}")`);

    if (current?.state === runtime && options.restart !== true && layer.targetWeight > 0) {
      return current.playback;
    }

    if (options.force !== true && !this._canInterrupt(current, runtime)) {
      const refused = new AnimationPlayback(state, null);

      refused._settle(cancelled);

      return refused;
    }

    return this._enter(runtime, fade).playback;
  }

  /** Fade a layer out (an upper layer goes idle) or, for the base layer, return to its initial state. */
  public stop(layer = 'base', fade = this._defaultFade): this {
    const runtime = this._requireLayer(layer);

    checkFade(fade, `stop("${layer}")`);

    if (runtime === this._layers[0]) {
      if (runtime.initial !== null) {
        this._enter(runtime.initial, fade);
      }

      return this;
    }

    if (runtime.entries.length > 0) {
      runtime.eventGeneration++;
      runtime.targetWeight = 0;
      runtime.weightRate = fade > 0 ? runtime.weight / fade : Infinity;
    }

    return this;
  }

  /** Set a layer's weight, optionally fading to it over `fade` seconds. */
  public setLayerWeight(layer: string, weight: number, fade = 0): this {
    const runtime = this._requireLayer(layer);

    if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
      throw new Error(`Layer weight must be within 0..1 (got ${weight}).`);
    }

    checkFade(fade, `setLayerWeight("${layer}")`);
    runtime.configuredWeight = weight;
    runtime.targetWeight = weight;
    runtime.weightRate = fade > 0 ? Math.abs(weight - runtime.weight) / fade : Infinity;

    return this;
  }

  /**
   * Move the layer's current state to `time` seconds (wrapped for looping
   * states, clamped otherwise) without dispatching the events in between. An
   * event at exactly `time` is dispatched by the next update.
   */
  public seek(time: number, layer = 'base'): this {
    const runtime = this._requireLayer(layer);
    const entry = runtime.entries[runtime.entries.length - 1];

    if (!Number.isFinite(time) || time < 0) {
      throw new Error(`seek() needs a finite time >= 0 (got ${time}).`);
    }

    if (entry === undefined) {
      return this;
    }

    const duration = entry.state.source.duration;

    if (!Number.isFinite(duration)) {
      entry.time = time;
    } else if (entry.state.loop) {
      entry.time = duration > 0 ? time % duration : 0;
    } else {
      entry.time = Math.min(time, duration);
      entry.completed &&= entry.time >= duration;
    }

    return this;
  }

  /**
   * Advance by `delta` seconds and write the pose. Called by the
   * application while the controller is attached to a node of a running
   * scene; call it yourself for a detached controller.
   */
  public update(delta: number): this {
    if (this.destroyed) {
      return this;
    }

    if (this._system !== null && this._when !== SceneAvailability.Always) {
      const paused = this.scene?.paused ?? false;

      if ((this._when === SceneAvailability.Active) === paused) {
        return this;
      }
    }

    let deferred: boolean;

    this._completionHolds++;

    try {
      this._start();

      if (!this.paused) {
        this._transition();
        this._triggers.clear();

        if (delta > 0) {
          for (const layer of this._layers) {
            this._step = delta * Math.max(0, this.speed);
            this._advance(layer);
          }
        }
      }

      deferred = this._scheduledSystem?._deferCompletion(this, this._pose!.target) ?? false;
      this._evaluate(!deferred);
    } catch (error) {
      this._failAnimation(error);

      throw error;
    } finally {
      this._completionHolds--;
    }

    if (!deferred) {
      this._settleCompletions(completed);
      this._dispatch();
    }

    return this;
  }

  /** @internal A scheduled update defers target finalization and notifications to its system. */
  public _updateAnimation(delta: number, system: AnimationSystem): this {
    const previous = this._scheduledSystem;

    this._scheduledSystem = system;

    try {
      return this.update(delta);
    } finally {
      this._scheduledSystem = previous;
    }
  }

  /** Write the current pose without advancing time, e.g. right after {@link play} or {@link seek}. */
  public evaluate(): this {
    if (!this.destroyed) {
      this._completionHolds++;

      try {
        this._start();
        this._evaluate();
      } catch (error) {
        this._failAnimation(error);

        throw error;
      } finally {
        this._completionHolds--;
      }

      this._settleCompletions(completed);
      this._dispatch();
    }

    return this;
  }

  /** @internal Complete, or cancel, the notifications from a system-driven update. */
  public _completeAnimationPass(notify: boolean): void {
    this._settleAnimationPass(notify);

    if (notify) {
      this._dispatch();
    } else {
      this._notifications.length = 0;
      this._notificationIndex = 0;
    }
  }

  /** @internal Settle the finalized pass before any participant dispatches listeners. */
  public _settleAnimationPass(notify: boolean): void {
    this._settleCompletions(notify ? completed : cancelled);
  }

  /** @internal Nested execution cannot commit success before its owning pass finalizes. */
  public _holdAnimationCompletion(hold: boolean): void {
    this._completionHolds += hold ? 1 : -1;
  }

  /** @internal Report execution failure without changing native retry/event delivery. */
  public _failAnimation(error: unknown): void {
    const outcome: CompletionOutcome = Object.freeze({ status: 'failed', error });

    for (const layer of this._layers) {
      for (const entry of layer.entries) {
        entry.playback._settle(outcome);
      }
    }

    this._settleCompletions(outcome);
  }

  private _settleCompletions(outcome: CompletionOutcome): void {
    if (outcome.status === 'completed' && this._completionHolds > 0) {
      return;
    }

    // Explicit nested evaluations may drain notifications before their
    // enclosing finalizer returns. Settlement ownership outlives that drain.
    for (const entry of this._pendingCompletions) {
      entry.completionPending = false;
      entry.playback._settle(outcome);
    }

    this._pendingCompletions.clear();
  }

  /** @internal */
  protected override onEnable(): void {
    this._system = this.scene?.app.animations ?? null;
    this._system?.add(this);
  }

  /** @internal */
  protected override onDisable(): void {
    this._system?.remove(this);
    this._system = null;
  }

  /** @internal */
  protected override onDetach(): void {
    if (this._explicitTarget === null) {
      this._pose = null;

      for (const state of this._states.values()) {
        state.sampler = null;
      }
    }
  }

  /** @internal */
  protected override onDestroy(): void {
    this._system?.remove(this);
    this._system = null;
    this._settleCompletions(cancelled);

    for (const layer of this._layers) {
      for (const entry of layer.entries) {
        entry.playback._settle(cancelled);
      }

      layer.entries.length = 0;
    }

    this._notifications.length = 0;
    this.onEvent.destroy();
    this.onStateEnter.destroy();
    this.onStateExit.destroy();
    this.onStateComplete.destroy();
  }

  private _createLayer(name: string, options: AnimationLayerOptions<P, S, E>, base: boolean): LayerRuntime<E> {
    const weight = options.weight ?? 1;

    if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
      throw new Error(`Layer "${name}" weight must be within 0..1 (got ${weight}).`);
    }

    const layer: LayerRuntime<E> = {
      name,
      additive: options.blend === 'additive',
      maskSpec: options.mask,
      initial: null,
      entries: [],
      eventGeneration: 0,
      transitions: [],
      weight,
      configuredWeight: weight,
      targetWeight: weight,
      weightRate: Infinity,
      fadeRate: Infinity,
      mask: null,
      maskSize: -1,
    };
    const states = Object.entries(options.states) as Array<[string, AnimationSource<E> | AnimationStateOptions<P, S, E>]>;

    if (base && states.length === 0) {
      throw new Error('AnimationController needs at least one state.');
    }

    if (base && layer.additive) {
      throw new Error('The base layer of an AnimationController cannot be additive.');
    }

    for (const [stateName, state] of states) {
      this._createState(layer, stateName, state as AnimationSource<E> | AnimationStateOptions<AnimationParameters, string, E>);
    }

    let initial: string | null = options.initial ?? null;

    if (options.initial === undefined && base) {
      initial = states[0]![0];
    }

    if (initial !== null) {
      const runtime = this._requireState(initial, `Layer "${name}" initial`, layer);

      (layer as { initial: StateRuntime<E> | null }).initial = runtime;
    }

    this._layers.push(layer);

    return layer;
  }

  private _createState(
    layer: LayerRuntime<E>,
    name: string,
    state: AnimationSource<E> | AnimationStateOptions<AnimationParameters, string, E>,
  ): void {
    if (this._states.has(name)) {
      throw new Error(`AnimationController state "${name}" is declared twice; state names are unique across layers.`);
    }

    const config: AnimationStateOptions<AnimationParameters, string, E> = isStateOptions(state) ? state : { clip: state };
    const where = `State "${name}"`;

    if (typeof (config.clip as Partial<AnimationSource<E>> | undefined)?.bind !== 'function') {
      throw new Error(`${where} needs a clip (an AnimationClip or another AnimationSource).`);
    }

    if (typeof config.speed === 'number' && (!Number.isFinite(config.speed) || config.speed < 0)) {
      throw new Error(`${where} has an invalid speed (${config.speed}).`);
    }

    this._states.set(name, {
      name,
      layer,
      source: config.clip,
      loop: config.loop ?? config.clip.loop,
      speed: (config.speed ?? 1) as StateRuntime<E>['speed'],
      next: null,
      fade: checkFade(config.fade, where),
      priority: config.priority ?? 0,
      interruptible: config.interruptible ?? true,
      sampler: null,
    });
  }

  private _createTransition(layer: LayerRuntime<E>, options: AnimationTransitionOptions<P, S>, index: number): TransitionRuntime<E> {
    const where = `Layer "${layer.name}" transition ${index}`;
    const from: readonly string[] | null = typeof options.from === 'string' ? [options.from] : (options.from ?? null);

    return {
      from: from === null ? null : new Set(from.map(name => this._requireState(name, `${where} from`, layer))),
      to: this._requireState(options.to, `${where} to`, layer),
      when: options.when as TransitionRuntime<E>['when'],
      trigger: options.trigger,
      fade: checkFade(options.fade, where),
    };
  }

  private _requireState(name: string, where: string, layer?: LayerRuntime<E>): StateRuntime<E> {
    const state = this._states.get(name);

    if (state === undefined) {
      throw new Error(`${where}: unknown state "${name}". Known states: ${[...this._states.keys()].join(', ')}.`);
    }

    if (layer !== undefined && state.layer !== layer) {
      throw new Error(`${where}: state "${name}" belongs to layer "${state.layer.name}", not "${layer.name}".`);
    }

    return state;
  }

  private _requireLayer(name: string): LayerRuntime<E> {
    const layer = this._layers.find(candidate => candidate.name === name);

    if (layer === undefined) {
      throw new Error(`AnimationController has no layer "${name}". Layers: ${this.layers.join(', ')}.`);
    }

    return layer;
  }

  private _resolveClock(): 'frame' | 'fixed' {
    const target = this.target as Partial<AnimationTarget> | null;
    const targetClock = typeof target?.resolveAnimationChannel === 'function' ? target.animationClock : undefined;

    if (this._clock !== undefined && targetClock !== undefined && this._clock !== targetClock) {
      throw new Error('AnimationController clock must match the target clock.');
    }

    return this._clock ?? targetClock ?? 'frame';
  }

  /** Bind every state once, so every channel's rest value is read from the untouched target. */
  private _start(): void {
    if (this._pose === null) {
      const target = this.target;

      if (target === null) {
        throw new Error('AnimationController has no target: attach it to a node or pass options.target.');
      }

      // Validate the clock even when a detached controller is evaluated manually.
      this._resolveClock();
      const pose = new AnimationPose(target);

      for (const state of this._states.values()) {
        state.sampler = state.source.bind(pose);
      }

      this._pose = pose;
    }

    if (!this._started) {
      this._started = true;

      for (const layer of this._layers) {
        if (layer.initial !== null && layer.entries.length === 0) {
          this._enter(layer.initial, 0);
        }
      }
    }
  }

  private _canInterrupt(current: Entry<E> | undefined, next: StateRuntime<E>): boolean {
    if (current === undefined || current.completed || next.layer.targetWeight === 0) {
      return true;
    }

    const state = current.state;

    return next.priority > state.priority || (next.priority === state.priority && state.interruptible);
  }

  private _enter(state: StateRuntime<E>, fade: number | undefined, continueEvents = false): Entry<E> {
    const layer = state.layer;
    const entries = layer.entries;
    const previous = entries[entries.length - 1];
    const seconds = fade ?? state.fade ?? this._defaultFade;
    const playback = new AnimationPlayback(state.name, () => {
      playback._settle(cancelled);

      if (entries[entries.length - 1]?.playback === playback) {
        this.stop(layer.name);
      }
    });
    const eventGeneration = continueEvents ? layer.eventGeneration : ++layer.eventGeneration;
    const entry: Entry<E> = { state, playback, eventGeneration, time: 0, weight: 0, loops: 0, completed: false, completionPending: false };
    const idle = previous === undefined || layer.targetWeight === 0;

    if (previous !== undefined) {
      cancelInterrupted(previous);
      this._notify('exit', previous.state.name, previous);
    }

    if (idle) {
      // An idle layer fades in as a whole rather than from its own stale entries.
      for (const stale of entries) {
        cancelInterrupted(stale);
      }

      entries.length = 0;
      entry.weight = 1;
      layer.fadeRate = Infinity;
      layer.targetWeight = layer.configuredWeight;

      if (layer !== this._layers[0]) {
        layer.weight = seconds > 0 ? 0 : layer.configuredWeight;
      }

      layer.weightRate = seconds > 0 ? layer.configuredWeight / seconds : Infinity;
    } else {
      layer.fadeRate = seconds > 0 ? 1 / seconds : Infinity;

      if (seconds === 0) {
        for (const old of entries) {
          cancelInterrupted(old);
        }

        entries.length = 0;
        entry.weight = 1;
      } else if (entries.length >= maxEntriesPerLayer) {
        cancelInterrupted(entries.shift()!);
      }
    }

    entries.push(entry);
    this._notify('enter', state.name, entry);

    return entry;
  }

  private _transition(): void {
    for (const layer of this._layers) {
      const current = layer.entries[layer.entries.length - 1];
      const active = current !== undefined && layer.targetWeight > 0;

      for (const transition of layer.transitions) {
        if (transition.from !== null && (!active || !transition.from.has(current.state))) {
          continue;
        }

        if (active && transition.to === current.state) {
          continue;
        }

        if (transition.trigger !== undefined && !this._triggers.has(transition.trigger)) {
          continue;
        }

        if (transition.when !== undefined) {
          const info = active ? this._info(layer) : idleInfo;

          if (!transition.when(this._parameters, info)) {
            continue;
          }
        }

        if (!this._canInterrupt(active ? current : undefined, transition.to)) {
          continue;
        }

        if (transition.trigger !== undefined) {
          this._triggers.delete(transition.trigger);
        }

        this._enter(transition.to, transition.fade);
        break;
      }
    }
  }

  private _advance(layer: LayerRuntime<E>): void {
    const entries = layer.entries;
    const total = this._step;

    for (let chain = 0; chain < maxChainedStates && entries.length > 0; chain++) {
      const newest = entries[entries.length - 1]!;
      const delta = this._step;
      let carry = -1;

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;

        this._step = delta;
        this._advanceEntry(entry, entry === newest && entry.eventGeneration === layer.eventGeneration);

        if (entry === newest) {
          carry = this._step;
        }
      }

      // A completed state with a successor hands it the time left over, so a long frame does not stall the chain.
      if (
        newest.completed &&
        newest.state.next !== null &&
        entries[entries.length - 1] === newest &&
        carry >= 0 &&
        layer.targetWeight > 0
      ) {
        this._enter(newest.state.next, undefined, true);
        this._step = carry;
        continue;
      }

      break;
    }

    this._step = total;
    this._fade(layer);
  }

  /**
   * Advance one entry by {@link _step}. Leaves the unused time in `_step`
   * when the entry completed during this call, otherwise -1.
   */
  private _advanceEntry(entry: Entry<E>, current: boolean): void {
    const state = entry.state;
    const rate = typeof state.speed === 'number' ? state.speed : Math.max(0, state.speed(this._parameters) || 0);
    const step = this._step * rate;
    const duration = state.source.duration;
    const events = current ? state.source.events : null;
    // Checked before calling: a call that passes doubles boxes them even when nothing is collected.
    const hasEvents = events !== null && events.length > 0;
    const from = entry.time;

    if (entry.completed) {
      this._step = -1;

      return;
    }

    if (!Number.isFinite(duration)) {
      entry.time += step;

      if (hasEvents) {
        this._collectEvents(entry, events, from, entry.time, false);
      }

      this._step = -1;

      return;
    }

    if (state.loop) {
      if (duration <= 0) {
        this._step = -1;

        return;
      }

      let time = from + step;
      let start = from;
      let loops = 0;

      while (time >= duration && loops < maxEventLoops) {
        if (hasEvents) {
          this._collectEvents(entry, events, start, duration, true);
        }

        time -= duration;
        start = 0;
        loops++;
        entry.loops++;
      }

      if (time >= duration) {
        // Beyond the event budget: keep the phase, drop the surplus loops' events.
        entry.loops += Math.floor(time / duration);
        time %= duration;
      }

      if (hasEvents) {
        this._collectEvents(entry, events, start, time, false);
      }

      entry.time = time;

      this._step = -1;

      return;
    }

    const end = from + step;

    if (end < duration) {
      entry.time = end;

      if (hasEvents) {
        this._collectEvents(entry, events, from, end, false);
      }

      this._step = -1;

      return;
    }

    entry.time = duration;
    entry.completed = true;

    if (hasEvents) {
      this._collectEvents(entry, events, from, duration, true);
    }

    if (current) {
      entry.completionPending = true;
      this._pendingCompletions.add(entry);
      this._notify('complete', state.name, entry);
    }

    this._step = rate > 0 ? (end - duration) / rate : 0;
  }

  private _collectEvents(entry: Entry<E>, events: readonly E[] | null, from: number, to: number, inclusiveEnd: boolean): void {
    if (events === null || events.length === 0) {
      return;
    }

    for (const event of events) {
      const time = event.time;

      if (time >= from && (time < to || (inclusiveEnd && time === to))) {
        this._notifications.push({ kind: 'event', state: entry.state.name, entry, event });
      }
    }
  }

  private _fade(layer: LayerRuntime<E>): void {
    const entries = layer.entries;
    const delta = this._step;

    if (layer.weight !== layer.targetWeight) {
      const step = layer.weightRate * delta;

      layer.weight =
        layer.weight < layer.targetWeight
          ? Math.min(layer.targetWeight, layer.weight + step)
          : Math.max(layer.targetWeight, layer.weight - step);

      if (layer.weight === 0 && layer.targetWeight === 0) {
        for (const entry of entries) {
          cancelInterrupted(entry);
        }

        entries.length = 0;
        layer.targetWeight = layer.configuredWeight;
        layer.weight = 0;

        return;
      }
    }

    const newest = entries[entries.length - 1];

    if (newest === undefined || newest.weight >= 1) {
      return;
    }

    newest.weight = Math.min(1, newest.weight + layer.fadeRate * delta);

    if (newest.weight >= 1) {
      for (let i = 0; i < entries.length - 1; i++) {
        cancelInterrupted(entries[i]!);
      }

      entries.splice(0, entries.length - 1);

      return;
    }

    let older = 0;

    for (let i = 0; i < entries.length - 1; i++) {
      older += entries[i]!.weight;
    }

    if (older > 0) {
      const scale = (1 - newest.weight) / older;

      for (let i = 0; i < entries.length - 1; i++) {
        entries[i]!.weight *= scale;
      }
    }
  }

  private _evaluate(finalize = true): void {
    const pose = this._pose!;

    pose._begin();

    for (const layer of this._layers) {
      if (layer.entries.length === 0 || layer.weight <= 0) {
        continue;
      }

      pose._beginLayer(layer.additive);

      for (const entry of layer.entries) {
        const duration = entry.state.source.duration;

        entry.state.sampler!.sample(Number.isFinite(duration) ? Math.min(entry.time, duration) : entry.time, entry.weight);
      }

      pose._endLayer(layer.weight, this._mask(layer, pose));
    }

    pose._apply(finalize);
  }

  private _mask(layer: LayerRuntime<E>, pose: AnimationPose): Float32Array | null {
    if (layer.maskSpec === undefined) {
      return null;
    }

    if (layer.maskSize !== pose.size) {
      const mask = new Float32Array(pose.size);

      for (let i = 0; i < mask.length; i++) {
        mask[i] = maskWeight(layer.maskSpec, pose.path(i));
      }

      layer.mask = mask;
      layer.maskSize = pose.size;
    }

    return layer.mask;
  }

  private _notify(kind: 'enter' | 'exit' | 'complete', state: string, entry: Entry<E> | null): void {
    this._notifications.push({ kind, state, entry, event: null });
  }

  private _dispatch(): void {
    if (this._dispatching) {
      return;
    }

    const queue = this._notifications;

    this._dispatching = true;

    try {
      // Nested evaluation may append notifications; only this drain dispatches them.
      while (this._notificationIndex < queue.length && !this.destroyed) {
        const notification = queue[this._notificationIndex++]!;
        const state = notification.state as S;

        switch (notification.kind) {
          case 'enter':
            this.onStateEnter.dispatch(state);
            break;
          case 'exit':
            this.onStateExit.dispatch(state);
            break;
          case 'complete':
            this.onStateComplete.dispatch(state);
            break;
          case 'event': {
            const entry = notification.entry;

            // Automatic successors preserve crossed events; an interruption invalidates the old chain.
            if (entry.eventGeneration === entry.state.layer.eventGeneration) {
              this.onEvent.dispatch(notification.event, state);
            }

            break;
          }
        }
      }
    } finally {
      // A throwing handler consumed its notification; preserve only those still waiting.
      if (this._notificationIndex >= queue.length || this.destroyed) {
        queue.length = 0;
      } else {
        queue.splice(0, this._notificationIndex);
      }

      this._notificationIndex = 0;
      this._dispatching = false;
    }
  }

  private _info(layer: LayerRuntime<E>): AnimationStateInfo {
    const entry = layer.entries[layer.entries.length - 1]!;
    let info = this._infos.get(layer);

    if (info === undefined) {
      info = { name: '', time: 0, progress: 0, completed: false, loops: 0 };
      this._infos.set(layer, info);
    }

    const duration = entry.state.source.duration;

    info.name = entry.state.name;
    info.time = entry.time;
    info.progress = Number.isFinite(duration) && duration > 0 ? Math.min(1, entry.time / duration) : 0;
    info.completed = entry.completed;
    info.loops = entry.loops;

    return info;
  }
}

const idleInfo: AnimationStateInfo = Object.freeze({ name: '', time: 0, progress: 0, completed: false, loops: 0 });
