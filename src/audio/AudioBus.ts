import { assert } from '#core/dev';
import { logger } from '#core/Logger';
import { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';
import { clamp } from '#math/utils';

import { getAudioContext, isAudioContextReady, onAudioContextReady } from './audioContext';
import type { AudioEffect } from './AudioEffect';
import { AudioEffectChain } from './AudioEffectChain';
import { rampGain } from './rampGain';

/** Construction options for {@link AudioBus}. */
export interface AudioBusOptions {
  parent?: AudioBus | null;
  volume?: number;
  muted?: boolean;
  pan?: number;
  effects?: readonly AudioEffect[];
}

interface AudioBusSetup {
  readonly audioContext: AudioContext;
  readonly inputNode: GainNode; // bus input — sounds connect here
  readonly outputNode: GainNode; // bus output — connects to parent's input or destination
  readonly panNode: StereoPannerNode;
}

/**
 * Hierarchical mixer node in the engine's audio routing graph. Each bus
 * owns three Web Audio nodes (input gain, optional effect chain, stereo
 * pan, output gain) and routes its output into its parent's input - the
 * root bus connects to the destination.
 *
 * The three engine-built-in busses are constructed by {@link AudioSystem}:
 * `master` (root), `music` (child of master), `sound` (child of master).
 * User code creates additional busses via `new AudioBus(name, { parent })`
 * and registers them via {@link AudioSystem.registerBus}.
 *
 * Volume is in 0..2 (1 = unity), pan is -1..1, mute is a boolean override.
 * {@link AudioBus.fadeIn} / {@link AudioBus.fadeOut} produce smooth ramps
 * over the output gain. Effect changes via {@link AudioBus.addEffect} /
 * {@link AudioBus.removeEffect} rebuild the chain in place.
 *
 * Setup is deferred until the global `AudioContext` is unlocked
 * (browser autoplay policy); operations that need live nodes are no-ops
 * until that happens.
 */
export class AudioBus {
  public readonly name: string;
  private _parent: AudioBus | null;
  private _volume: number;
  private _muted: boolean;
  private _pan: number;
  public readonly onEffectError = new Signal<[effect: AudioEffect, error: Error]>();
  /** Fires once before this bus releases its graph. */
  public readonly onDestroy = new Signal();
  private readonly _effectChain = new AudioEffectChain(
    () => this._rebuildEffectChain(),
    (effect, error) => this.onEffectError.dispatch(effect, error),
  );
  private readonly _effectConnections: Array<readonly [AudioNode, AudioNode]> = [];
  private _setup: AudioBusSetup | null = null;
  private _destroyed = false;
  private _scheduledStopId: ReturnType<typeof setTimeout> | null = null;
  /**
   * Callbacks queued via {@link AudioBus.onceSetup} while the context is still
   * locked, flushed once this bus's nodes exist. Kept on the bus (not the global
   * unlock signal) so pre-gesture deferrals don't accumulate there and are
   * dropped on {@link AudioBus.destroy} (AU3).
   */
  private _pendingSetup: Array<() => void> | null = null;
  /** Unsubscribe for this bus's deferred connect to a not-yet-ready parent. */
  private _parentSetupDispose: (() => void) | null = null;
  private readonly _onAudioContextReady = (ctx: AudioContext): void => {
    onAudioContextReady.remove(this._onAudioContextReady);
    this._setupAudio(ctx);
  };

  public constructor(name: string, options: AudioBusOptions = {}) {
    if (!name || typeof name !== 'string') {
      throw new Error('AudioBus requires a non-empty string name.');
    }

    this.name = name;
    this._parent = options.parent ?? null;
    this._volume = clamp(options.volume ?? 1, 0, 2);
    this._muted = options.muted ?? false;
    this._pan = clamp(options.pan ?? 0, -1, 1);

    try {
      for (const effect of options.effects ?? []) {
        this.addEffect(effect);
      }

      if (isAudioContextReady()) {
        this._setupAudio(getAudioContext());
      } else {
        onAudioContextReady.add(this._onAudioContextReady);
      }
    } catch (error) {
      try {
        this.destroy();
      } catch {
        // Preserve the construction failure after releasing borrowed inserts.
      }

      throw error;
    }
  }

  public get parent(): AudioBus | null {
    return this._parent;
  }

  public get volume(): number {
    return this._volume;
  }

  public set volume(value: number) {
    const clamped = clamp(value, 0, 2);

    if (this._volume === clamped) {
      return;
    }

    this._volume = clamped;
    this._applyVolume();
  }

  public get muted(): boolean {
    return this._muted;
  }

  public set muted(value: boolean) {
    if (this._muted === value) {
      return;
    }

    this._muted = value;
    this._applyVolume();
  }

  public get pan(): number {
    return this._pan;
  }

  public set pan(value: number) {
    const clamped = clamp(value, -1, 1);

    if (this._pan === clamped) {
      return;
    }

    this._pan = clamped;

    if (this._setup) {
      this._setup.panNode.pan.setTargetAtTime(clamped, this._setup.audioContext.currentTime, 0.01);
    }
  }

  public get inputNode(): GainNode | null {
    return this._setup?.inputNode ?? null;
  }

  /**
   * Append a effect to the end of the chain (before the pan stage). The
   * chain is rebuilt in place; existing audio routes through the new
   * effect on the next frame.
   *
   * Attaching does not transfer ownership: the caller keeps it and must
   * `destroy()` the effect once it is no longer used anywhere. Neither
   * {@link AudioBus.removeEffect} nor {@link AudioBus.destroy} destroys it.
   *
   * A no-op once the bus has been {@link AudioBus.destroy}ed - without this
   * guard the effect would silently accumulate in the (otherwise unused)
   * internal list forever.
   *
   * Attaching the same effect twice is a caller error: the rebuilt chain would
   * wire the effect's output back into its own input, producing a feedback
   * loop. The dev build asserts; production ignores the second attach.
   */
  public addEffect(effect: AudioEffect): this {
    if (this._destroyed) {
      return this;
    }

    if (this.effects.includes(effect)) {
      assert(false, 'AudioBus.addEffect: this effect is already attached to the bus.');

      return this;
    }

    this._effectChain.add(effect);

    return this;
  }

  /**
   * Remove `effect` from the chain. No-op if not present. The caller still
   * owns it and must `destroy()` it - the same contract {@link AudioBus.destroy}
   * follows for whatever is still attached when the bus goes away.
   */
  public removeEffect(effect: AudioEffect): this {
    this._effectChain.remove(effect);

    return this;
  }

  /** Caller-owned runtime inserts in processing order, including pending slots. */
  public get effects(): readonly AudioEffect[] {
    return this._effectChain.effects;
  }

  /** Resolves once nodes and all inserts are installed on this bus. */
  public get effectsReady(): Promise<void> {
    this._effectChain.refresh();

    return this._effectChain.ready;
  }

  /** @internal Used to validate the actual output route at prepared start. */
  public get _effectsInstalled(): boolean {
    return this._effectChain.installed;
  }

  /** Whether this bus has released its graph. */
  public get destroyed(): boolean {
    return this._destroyed;
  }

  /**
   * Linearly ramp the output gain from 0 to the current volume over
   * `duration`. Cancels any in-flight ramps on the same gain node.
   */
  public fadeIn(duration: Seconds): this {
    this._clearScheduledStop();

    if (duration <= 0 || !this._setup) {
      return this;
    }

    const ctx = this._setup.audioContext;
    const node = this._setup.outputNode;
    const target = this._muted ? 0 : this._volume;
    node.gain.cancelScheduledValues(ctx.currentTime);
    node.gain.setValueAtTime(0, ctx.currentTime);
    node.gain.linearRampToValueAtTime(target, ctx.currentTime + duration);

    return this;
  }

  /**
   * Linearly ramp the output gain to 0 over `duration`. By default mutes the
   * bus once the ramp completes (`stopAfter: true`); pass `stopAfter: false`
   * to let the ramp finish silently while leaving `muted` unchanged.
   */
  public fadeOut(duration: Seconds, options: { stopAfter?: boolean } = {}): this {
    const stopAfter = options.stopAfter ?? true;
    this._clearScheduledStop();

    if (duration <= 0 || !this._setup) {
      if (stopAfter) {
        this.muted = true;
      }

      return this;
    }

    const ctx = this._setup.audioContext;
    const node = this._setup.outputNode;
    rampGain(node.gain, 0, ctx.currentTime, duration);

    if (stopAfter) {
      this._scheduledStopId = setTimeout(() => {
        this._scheduledStopId = null;
        this.muted = true;
      }, duration * 1000);
    }

    return this;
  }

  /**
   * Tear the bus down: drop pending setup work, detach every attached effect
   * and disconnect this bus's own nodes from the graph.
   *
   * Attached effects are detached, **not** destroyed - a bus never owns them
   * (see {@link AudioBus.addEffect}), and are available for attachment elsewhere after teardown. Destroy each
   * effect yourself once it is no longer needed.
   */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    onAudioContextReady.remove(this._onAudioContextReady);
    this._parentSetupDispose?.();
    this._parentSetupDispose = null;
    // Drop any setup callbacks still queued on this bus so they neither fire nor
    // linger after teardown (AU3).
    this._pendingSetup = null;
    this._clearScheduledStop();

    let failure: Error | undefined;

    const release = (cleanup: () => void): void => {
      try {
        cleanup();
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
      }
    };

    release(() => this._disconnectEffectEdges());
    release(() => this._effectChain.destroy());
    release(() => this.onEffectError.destroy());
    release(() => this.onDestroy.dispatch());
    release(() => this.onDestroy.destroy());

    const setup = this._setup;
    this._setup = null;

    if (setup !== null) {
      release(() => setup.inputNode.disconnect());
      release(() => setup.outputNode.disconnect());
      release(() => setup.panNode.disconnect());
    }

    if (failure !== undefined) {
      throw failure;
    }
  }

  /**
   * The `GainNode` a source connects to in order to feed this bus. `null` until
   * the `AudioContext` is unlocked and the bus has built its node chain, and
   * again after {@link destroy}. The nodes are built once and survive a
   * suspend/resume of the context, so a node read after setup stays valid for
   * the bus's lifetime - only a `null` has to be re-read.
   *
   * Part of the audio extension contract for custom effects and analysers.
   * @advanced
   */
  public getInputNode(): GainNode | null {
    return this._setup?.inputNode ?? null;
  }

  /**
   * The `GainNode` carrying this bus's post-effect, post-pan signal, for taps
   * that read the bus without altering it (analysers, sidechain sources).
   * `null` under the same conditions as {@link getInputNode}, and stable for the
   * bus's lifetime once it is not `null`.
   *
   * Part of the audio extension contract for custom effects and analysers.
   * @advanced
   */
  public getOutputNode(): GainNode | null {
    return this._setup?.outputNode ?? null;
  }

  private _setupAudio(audioContext: AudioContext): void {
    if (this._destroyed) {
      return;
    }

    const inputNode = audioContext.createGain();
    const panNode = audioContext.createStereoPanner();
    const outputNode = audioContext.createGain();

    // Internal chain: input → [effects...] → pan → output
    // Set, not ramped: the node is new and nothing flows through it yet. A
    // ramp from the GainNode default of unity would play the first sound
    // after the unlock gesture at full level until it settled.
    outputNode.gain.setValueAtTime(this._muted ? 0 : this._volume, audioContext.currentTime);
    panNode.pan.setTargetAtTime(this._pan, audioContext.currentTime, 0.01);

    this._setup = { audioContext, inputNode, outputNode, panNode };
    this._effectChain.refresh();
    this._connectUpstream();
    this._flushPendingSetup();
  }

  private _connectUpstream(): void {
    if (!this._setup) {
      return;
    }

    if (this._parent) {
      const parentInput = this._parent.getInputNode();

      if (parentInput) {
        this._setup.outputNode.connect(parentInput);
      } else {
        // Parent not yet ready - subscribe to parent's setup, keeping the
        // disposer so a teardown before the parent unlocks unsubscribes (AU3).
        this._parentSetupDispose = this._parent.onceSetup(() => {
          this._parentSetupDispose = null;

          if (this._setup && this._parent) {
            const node = this._parent.getInputNode();

            if (node) {
              this._setup.outputNode.connect(node);
            }
          }
        });
      }
    } else {
      this._setup.outputNode.connect(this._setup.audioContext.destination);
    }
  }

  /** Run every callback queued via {@link AudioBus.onceSetup} now that the nodes exist. */
  private _flushPendingSetup(): void {
    const pending = this._pendingSetup;

    if (pending === null) {
      return;
    }

    this._pendingSetup = null;

    // One callback's failure must not skip the rest, nor abort the unlock
    // dispatch this runs inside.
    for (const callback of pending) {
      try {
        callback();
      } catch (error: unknown) {
        logger.error('An AudioBus setup callback threw.', {
          source: 'AudioBus',
          ...(error instanceof Error && { error }),
        });
      }
    }
  }

  /**
   * Run `callback` the moment this bus's audio nodes are ready: immediately if it
   * is already set up, otherwise queued on the bus and flushed when the context
   * unlocks. Returns an unsubscribe function that removes the still-pending
   * callback (a no-op once it has fired). Internal use.
   *
   * The queue lives on the bus rather than the global unlock signal, so many
   * voices deferring a reconnect before the first user gesture do not pile
   * listeners onto that singleton, and anything torn down pre-unlock drops its
   * own pending callback (AU3).
   */
  public onceSetup(callback: () => void): () => void {
    if (this._destroyed) {
      return (): void => undefined;
    }

    if (this._setup) {
      callback();

      return (): void => undefined;
    }

    const pending = (this._pendingSetup ??= []);
    pending.push(callback);

    return (): void => {
      if (this._pendingSetup === null) {
        return;
      }

      const index = this._pendingSetup.indexOf(callback);

      if (index !== -1) {
        this._pendingSetup.splice(index, 1);
      }
    };
  }

  private _disconnectEffectEdges(): void {
    for (const [source, target] of this._effectConnections) {
      try {
        source.disconnect(target);
      } catch {
        // A caller-owned effect may already have disconnected its nodes.
      }
    }

    this._effectConnections.length = 0;
  }

  private _rebuildEffectChain(): boolean {
    if (this._setup === null || this._destroyed) {
      return false;
    }

    this._disconnectEffectEdges();

    const connect = (source: AudioNode, target: AudioNode): void => {
      source.connect(target);
      this._effectConnections.push([source, target]);
    };

    let previous: AudioNode = this._setup.inputNode;

    for (const effect of this.effects) {
      if (this._effectChain.isActive(effect)) {
        connect(previous, effect.inputNode);
        previous = effect.outputNode;
      }
    }

    connect(previous, this._setup.panNode);
    connect(this._setup.panNode, this._setup.outputNode);

    return true;
  }

  private _applyVolume(): void {
    if (!this._setup) {
      return;
    }

    const target = this._muted ? 0 : this._volume;
    rampGain(this._setup.outputNode.gain, target, this._setup.audioContext.currentTime, 0.02);
  }

  private _clearScheduledStop(): void {
    if (this._scheduledStopId !== null) {
      clearTimeout(this._scheduledStopId);
      this._scheduledStopId = null;
    }
  }
}
