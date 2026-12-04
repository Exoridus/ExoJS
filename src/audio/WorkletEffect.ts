import type { AudioBus } from '#audio/AudioBus';
import { AudioEffect } from '#audio/AudioEffect';
import { registerAudioWorkletProcessor } from '#audio/worklet/registerWorklet';
import { logger } from '#core/Logger';

/**
 * Base class for filters implemented as AudioWorkletProcessors. Subclasses
 * declare the worklet's name, source code, and node options; this class owns
 * the async lifecycle AND the dry/wet gain staging.
 *
 * Stable input/output nodes are created immediately. The worklet emits a pure
 * wet signal; the base mixes it against the dry signal via `_dryGain`/`_wetGain`
 * (`dryGain = 1 - wet`, `wetGain = wet * _wetMakeupGain`). An optional
 * `_dryDelay` time-aligns the dry path with the worklet's algorithmic latency.
 * While the worklet loads, the wet path is silent and dry passes at unity, so
 * the effect is a clean passthrough (no volume dip) until it is ready.
 * @advanced
 */
export abstract class WorkletEffect extends AudioEffect {
  protected _inputGain: GainNode | null = null;
  protected _outputGain: GainNode | null = null;
  protected _dryGain: GainNode | null = null;
  protected _wetGain: GainNode | null = null;
  protected _dryDelay: DelayNode | null = null;
  protected _workletNode: AudioWorkletNode | null = null;
  protected _wet = 1;
  private _active = false;
  // Edges into extra worklet inputs (a sidechain, a modulator). The worklet's
  // own disconnect() only cuts its outgoing edges, so these are cut from the
  // source side on destroy, together with any setup callback still waiting.
  private readonly _auxInputs: Array<{ output: AudioNode; input: number }> = [];
  private readonly _pendingAuxSetups: Array<() => void> = [];

  /**
   * The processor name registered via `registerProcessor()` in the worklet source.
   *
   * Read synchronously while this base class's constructor runs, so it must not
   * depend on subclass field initializers - return a constant.
   */
  protected abstract get _workletName(): string;
  /**
   * The full worklet source code as a JavaScript string.
   *
   * Read synchronously while this base class's constructor runs, so it must not
   * depend on subclass field initializers - return a constant or a module-level
   * import.
   */
  protected abstract get _workletSource(): string;
  /** AudioWorkletNode constructor options. Default: 1 input, 1 output. */
  protected get _workletOptions(): AudioWorkletNodeOptions {
    return { numberOfInputs: 1, numberOfOutputs: 1 };
  }

  /**
   * Dry-path delay in seconds, time-aligning the dry signal with the worklet's
   * algorithmic latency so intermediate `wet` values do not comb-filter.
   * Default 0 (no delay). Override in subclasses with buffering latency.
   */
  protected get _dryLatencySeconds(): number {
    return 0;
  }

  /** Static makeup multiplier folded into the wet path (`wetGain = wet * this`). Default 1. */
  protected get _wetMakeupGain(): number {
    return 1;
  }

  /**
   * The audio context's sample rate in Hz, or 48000 if the context is not yet
   * available. Populated as soon as the audio context is ready (i.e. once
   * `_setup` runs). Safe to read from `_dryLatencySeconds`.
   */
  protected get _sampleRate(): number {
    return this._outputGain?.context.sampleRate ?? 48000;
  }

  public constructor() {
    super();
    // Deliberately from this base constructor: setup runs as soon as the shared
    // AudioContext is ready, which can be before the subclass constructor body
    // has run. It therefore reads only the constant worklet name/source here and
    // defers every other subclass property read to the worklet-ready callback
    // below, which always settles after the subclass constructor.
    this._deferSetup(context => this._setup(context));
  }

  public get inputNode(): AudioNode {
    if (!this._inputGain) {
      throw new Error(`${this.constructor.name}: input node accessed before audio context is ready.`);
    }

    return this._inputGain;
  }

  public get outputNode(): AudioNode {
    if (!this._outputGain) {
      throw new Error(`${this.constructor.name}: output node accessed before audio context is ready.`);
    }

    return this._outputGain;
  }

  /** Wet (processed) mix level, 0..1. The dry level is automatically `1 - wet`. Ramped smoothly. */
  public get wet(): number {
    return this._wet;
  }

  public set wet(value: number) {
    this._wet = Math.max(0, Math.min(1, value));

    if (this._active && this._dryGain && this._wetGain) {
      const ctx = this._wetGain.context;
      this._dryGain.gain.setTargetAtTime(1 - this._wet, ctx.currentTime, 0.01);
      this._wetGain.gain.setTargetAtTime(this._wet * this._wetMakeupGain, ctx.currentTime, 0.01);
    }
  }

  /** Disconnects all nodes, cancels any pending worklet load, and releases resources. */
  public override destroy(): void {
    this._teardown();
    this._releaseWorklet();
    this._inputGain?.disconnect();
    this._outputGain?.disconnect();
    this._dryGain?.disconnect();
    this._wetGain?.disconnect();
    this._dryDelay?.disconnect();
    this._inputGain = null;
    this._outputGain = null;
    this._dryGain = null;
    this._wetGain = null;
    this._dryDelay = null;
  }

  private _releaseWorklet(): void {
    this._active = false;

    for (const cancel of this._pendingAuxSetups.splice(0)) {
      cancel();
    }

    for (const { output, input } of this._auxInputs.splice(0)) {
      if (this._workletNode) {
        try {
          output.disconnect(this._workletNode, 0, input);
        } catch {
          // A borrowed bus may already have disconnected its output. Retire
          // the processor and remaining graph even when this edge is gone.
        }
      }
    }

    // Disconnecting alone leaves the processor rendering every quantum until
    // the AudioContext closes; the message lets it return false and be released.
    if (this._workletNode) {
      try {
        this._inputGain?.disconnect(this._workletNode);
      } catch {
        // A setup failure can precede this connection, or the caller may have cut it.
      }

      this._workletNode.onprocessorerror = null;
      this._workletNode.port.postMessage({ type: 'destroy' });
      this._workletNode.disconnect();
    }

    this._workletNode = null;
  }

  /**
   * Subclass hook - called once the worklet is loaded and inserted into the
   * wet path. Use for additional wiring (e.g. a sidechain input).
   */
  protected _onWorkletReady?(audioContext: AudioContext): void;

  /**
   * Feeds `source`'s output into the worklet's input `input` (a sidechain or
   * modulator), waiting for the bus to build its nodes when it has not yet.
   * Call from {@link WorkletEffect._onWorkletReady}. The edge and any pending
   * wait are released by `destroy()`; the bus itself stays the caller's.
   *
   * Part of the effect SDK contract for extension audio effects.
   */
  protected _connectAuxInput(source: AudioBus, input: number): void {
    const connect = (): void => {
      const output = source.getOutputNode();
      const node = this._workletNode;

      if (!output || !node) {
        return;
      }

      output.connect(node, 0, input);
      this._auxInputs.push({ output, input });
    };

    if (source.getOutputNode()) {
      connect();

      return;
    }

    // A bus that is already set up runs the callback synchronously, before
    // onceSetup() returns its canceller; nothing is left to cancel then.
    let ran = false;
    let cancel: (() => void) | null = null;

    const pending = (): void => {
      ran = true;

      if (cancel !== null) {
        this._pendingAuxSetups.splice(this._pendingAuxSetups.indexOf(cancel), 1);
        cancel = null;
      }

      connect();
    };

    const dispose = source.onceSetup(pending);

    if (!ran) {
      cancel = dispose;
      this._pendingAuxSetups.push(dispose);
    }
  }

  /**
   * Ramps an `AudioParam` on the underlying `AudioWorkletNode` to `value` using
   * a short exponential ramp. No-ops if the worklet is not yet loaded.
   *
   * Part of the effect SDK contract for extension audio effects.
   */
  protected _setAudioParam(name: string, value: number): void {
    if (!this._workletNode) {
      return;
    }

    const audioParam = this._workletNode.parameters.get(name);

    if (audioParam) {
      audioParam.setTargetAtTime(value, this._workletNode.context.currentTime, 0.01);
    }
  }

  /**
   * Resolves once the worklet is loaded and inserted into the wet path. A failed
   * load rejects, which rejects {@link AudioEffect.ready}; the effect then stays
   * a clean passthrough.
   */
  private _setup(audioContext: AudioContext): Promise<void> {
    const inputGain = audioContext.createGain();
    const outputGain = audioContext.createGain();
    const dryGain = audioContext.createGain();
    const wetGain = audioContext.createGain();

    // Assign gain references immediately so inputNode/outputNode are accessible
    // and _sampleRate (which reads this._outputGain.context.sampleRate) returns
    // the real context rate for subclass use in _dryLatencySeconds.
    this._inputGain = inputGain;
    this._outputGain = outputGain;

    // Dry path: input → dryGain → output. A time-alignment DelayNode is
    // inserted in the worklet-ready callback below once _dryLatencySeconds is
    // safe to read. The addModule Promise always settles asynchronously, so the
    // subclass constructor is fully done by then (post-super() fields such as
    // PitchShiftEffect._grainSize are guaranteed initialized).
    inputGain.connect(dryGain);
    dryGain.connect(outputGain);

    // Wet path output stage exists immediately but is silent until the worklet
    // loads. Dry passes at unity meanwhile → clean passthrough, no volume dip.
    dryGain.gain.setValueAtTime(1, audioContext.currentTime);
    wetGain.gain.setValueAtTime(0, audioContext.currentTime);
    wetGain.connect(outputGain);

    this._dryGain = dryGain;
    this._wetGain = wetGain;

    const ready = registerAudioWorkletProcessor(audioContext, this._workletName, this._workletSource).then(() => {
      if (!this._inputGain || !this._dryGain || !this._wetGain) {
        return;
      } // destroyed during load

      // Read _dryLatencySeconds here, not in _setup(), because the addModule
      // Promise always resolves asynchronously - by this point the subclass
      // constructor has fully run and any post-super() fields are valid.
      const dryLatency = this._dryLatencySeconds;

      if (dryLatency > 0) {
        const dryDelay = audioContext.createDelay(Math.max(1, dryLatency * 2));
        dryDelay.delayTime.setValueAtTime(dryLatency, audioContext.currentTime);
        this._dryDelay = dryDelay;
        // Re-route dry path to insert the delay: inputGain → dryDelay → dryGain.
        // Use the destination-argument form of disconnect so only this edge is
        // moved; the inputGain → worklet connection (added below) is unaffected.
        this._inputGain.disconnect(this._dryGain);
        this._inputGain.connect(dryDelay);
        dryDelay.connect(this._dryGain);
      }

      const node = new AudioWorkletNode(audioContext, this._workletName, this._workletOptions);
      this._workletNode = node;

      // A processor that throws goes silent for good; without this the wet path
      // just stops with nothing reported.
      node.onprocessorerror = (): void => {
        logger.warn(`${this.constructor.name}: the audio worklet "${this._workletName}" stopped after a processor error.`, {
          source: 'WorkletEffect',
          once: `workleteffect-processor-error:${this._workletName}`,
        });
      };

      // Wet path: input → worklet → wetGain.
      this._inputGain.connect(node);
      node.connect(this._wetGain);

      this._onWorkletReady?.(audioContext);

      if (!this.destroyed) {
        // A subclass can configure wet during construction or its setup hook.
        // Keep the dry bypass until every part of that setup has succeeded.
        this._active = true;
        this.wet = this._wet;
      }
    });

    // A blocked `addModule` (a Content-Security-Policy that forbids `blob:`
    // worker sources is the realistic case) is logged here as well: the wet path
    // is already silent, so the effect stays a passthrough, and most callers
    // never await `ready` to learn about it. The base class consumes the
    // rejection, so it only surfaces through a `ready` someone asked for.
    return ready.catch((error: unknown) => {
      if (!this.destroyed) {
        this._releaseWorklet();

        if (this._dryDelay && this._inputGain && this._dryGain) {
          this._inputGain.disconnect(this._dryDelay);
          this._dryDelay.disconnect();
          this._dryDelay = null;
          this._inputGain.connect(this._dryGain);
        }

        this._dryGain?.gain.cancelScheduledValues(audioContext.currentTime);
        this._wetGain?.gain.cancelScheduledValues(audioContext.currentTime);
        this._dryGain?.gain.setValueAtTime(1, audioContext.currentTime);
        this._wetGain?.gain.setValueAtTime(0, audioContext.currentTime);

        try {
          logger.warn(
            `${this.constructor.name}: the audio worklet "${this._workletName}" failed to initialize; the effect stays a passthrough.`,
            {
              source: 'WorkletEffect',
              once: `workleteffect-load-failed:${this._workletName}`,
              ...(error instanceof Error && { error }),
            },
          );
        } catch {
          // A log sink must not replace the setup failure reported by ready.
        }
      }

      throw error;
    });
  }
}
