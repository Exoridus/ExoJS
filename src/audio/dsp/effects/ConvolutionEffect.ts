import { getAudioContext } from '#audio/audioContext';
import { AudioEffect, type AudioEffectDefinition } from '#audio/AudioEffect';
import { Sound } from '#audio/Sound';
import { logger } from '#core/Logger';

/** Construction options for {@link ConvolutionEffect}. */
export interface ConvolutionEffectOptions {
  /**
   * Impulse response. Accepts a decoded `AudioBuffer` or a `Sound` (its
   * `audioBuffer` is used); a `Sound` set before the effect is set up is
   * resolved when the graph is built. A `Sound` still undecoded at that point
   * is treated as absent and is not applied later, and with no impulse the wet
   * path is silent while the dry path runs at `1 - wet`.
   */
  impulse?: AudioBuffer | Sound;
  /**
   * Dry/wet mix, 0..1. The dry level is automatically `1 - wet`. Default 1.0.
   */
  wet?: number;
  /**
   * Maps to `ConvolverNode.normalize`. When `true` the browser applies an
   * equal-power normalization pass on the IR so different IRs play at a
   * consistent perceived loudness. Default `true` (the Web Audio spec default).
   *
   * **Note:** the Web Audio spec only respects `normalize` if it is set
   * *before* `buffer` is assigned. This class always writes `normalize` first.
   * Changing `normalize` at runtime while an IR is loaded re-assigns the
   * buffer so the new value takes effect.
   */
  normalize?: boolean;
  /**
   * Optional makeup gain multiplier applied to the wet path. Useful when the
   * IR is very quiet or very loud and `normalize` is off. Range 0..4,
   * default 1.
   */
  gain?: number;
}

/**
 * Render `buffer` at `sampleRate`. Used for impulse responses, which a
 * `ConvolverNode` only accepts at its own context's rate.
 */
const resampleBuffer = async (buffer: AudioBuffer, sampleRate: number): Promise<AudioBuffer> => {
  const frames = Math.max(1, Math.ceil((buffer.length / buffer.sampleRate) * sampleRate));
  const offline = new OfflineAudioContext(buffer.numberOfChannels, frames, sampleRate);
  const source = offline.createBufferSource();

  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();

  return offline.startRendering();
};

interface ConvolutionEffectSetup {
  readonly inputGain: GainNode;
  readonly outputGain: GainNode;
  readonly convolver: ConvolverNode;
  readonly dryGain: GainNode;
  readonly wetGain: GainNode;
}

/**
 * Convolution effect that convolves the input signal with a user-supplied
 * impulse response (IR). Unlike {@link ReverbEffect}, which generates a
 * procedural noise-based IR, `ConvolutionEffect` accepts a *real* decoded IR -
 * enabling convolution reverb from acoustic-space captures, cabinet/speaker
 * simulations, telephone/pipe character filtering, and any other linear
 * time-invariant transformation.
 *
 * Pass the IR as an `AudioBuffer` (typically decoded via
 * `AudioContext.decodeAudioData`) or as a `Sound` (its `audioBuffer` is used).
 * Omitting the IR leaves `convolver.buffer` as `null`, making the wet path
 * silent. The dry path keeps its `1 - wet` gain, so `wet: 1` produces silence
 * until {@link setImpulse} supplies an IR.
 *
 * Node graph:
 * ```
 * input(GainNode) → dryGain → output(GainNode)
 * input           → convolver → wetGain → output
 * ```
 * Gains: `dryGain.gain = 1 - wet`; `wetGain.gain = wet × gain`.
 *
 * @example
 * ```ts
 * const hall = await loader.load({ type: 'sound', source: 'hall.wav' });
 * const reverb = new ConvolutionEffect({ impulse: hall, wet: 0.6 });
 * bus.addEffect(reverb);
 * ```
 */
export class ConvolutionEffect extends AudioEffect {
  private _setup: ConvolutionEffectSetup | null = null;
  private _wet: number;
  private _normalize: boolean;
  private _gain: number;
  private _pendingImpulse: AudioBuffer | Sound | null;
  private _impulse: AudioBuffer | null = null;
  private _processingReady = false;
  private _resolveImpulseReady: (() => void) | null = null;
  private _rejectImpulseReady: ((error: unknown) => void) | null = null;

  /** Bumped per impulse request so a slow resample cannot overwrite a newer IR. */
  private _impulseGeneration = 0;

  public constructor(options: ConvolutionEffectOptions = {}) {
    super();
    this._wet = Math.max(0, Math.min(1, options.wet ?? 1));
    this._normalize = options.normalize ?? true;
    this._gain = Math.max(0, Math.min(4, options.gain ?? 1));
    this._pendingImpulse = options.impulse ?? null;
    this._deferSetup(context => this._setupNodes(context));
  }

  /**
   * Capture parameters and copy impulse samples now. This costs one sample-data
   * copy per accepted play request; fresh runtimes share only the private buffer
   * built from that copy, while each owns its convolver and remaining nodes.
   */
  public override snapshot(): AudioEffectDefinition {
    if (this.destroyed || this.constructor !== ConvolutionEffect) {
      return super.snapshot();
    }

    const source = this._setup ? this._impulse : this._resolveBuffer(this._pendingImpulse);
    this._validateImpulse(source);
    const options = { wet: this._wet, normalize: this._normalize, gain: this._gain };
    const sampleRate = source?.sampleRate ?? 44100;
    const length = source?.length ?? 0;
    let channels =
      source === null ? null : Array.from({ length: source.numberOfChannels }, (_, i) => new Float32Array(source.getChannelData(i)));
    let impulse: AudioBuffer | null = null;

    return {
      instantiate: () => {
        if (channels !== null) {
          impulse = getAudioContext().createBuffer(channels.length, length, sampleRate);

          for (let i = 0; i < channels.length; i++) {
            impulse.getChannelData(i).set(channels[i]!);
          }

          channels = null;
        }

        return new ConvolutionEffect({ ...options, ...(impulse !== null && { impulse }) });
      },
    };
  }

  /**
   * The node where audio enters this effect. Throws if the audio context is
   * not yet initialized.
   */
  public get inputNode(): AudioNode {
    if (!this._setup) {
      throw new Error('ConvolutionEffect not yet initialized.');
    }

    return this._setup.inputGain;
  }

  /**
   * The node where audio exits this effect. Throws if the audio context is
   * not yet initialized.
   */
  public get outputNode(): AudioNode {
    if (!this._setup) {
      throw new Error('ConvolutionEffect not yet initialized.');
    }

    return this._setup.outputGain;
  }

  /**
   * Wet (convolved) mix level, 0..1. The dry level is automatically `1 - wet`.
   * Changes are ramped smoothly via `setTargetAtTime`. Default 1.0.
   */
  public get wet(): number {
    return this._wet;
  }

  public set wet(value: number) {
    this._wet = Math.max(0, Math.min(1, value));

    if (this._setup && this._processingReady) {
      const ctx = this._setup.wetGain.context;
      this._setup.wetGain.gain.setTargetAtTime(this._wet * this._gain, ctx.currentTime, 0.01);
      this._setup.dryGain.gain.setTargetAtTime(1 - this._wet, ctx.currentTime, 0.01);
    }
  }

  /**
   * Whether the browser normalizes the IR for equal-power loudness. Mirrors
   * `ConvolverNode.normalize`. Default `true`.
   *
   * Changing this at runtime re-assigns the current buffer so the new value
   * takes effect (a Web Audio requirement: `normalize` is only applied on
   * buffer assignment).
   */
  public get normalize(): boolean {
    return this._normalize;
  }

  public set normalize(value: boolean) {
    this._normalize = value;

    if (this._setup) {
      const { convolver } = this._setup;
      convolver.normalize = this._normalize;

      if (convolver.buffer !== null) {
        // Re-assign so the new normalize value takes effect immediately.
        // (The Web Audio spec only applies normalize on buffer assignment.)
        const current = convolver.buffer;
        convolver.buffer = current;
      }
    }
  }

  /**
   * Makeup gain multiplier applied to the wet path. Range 0..4, default 1.
   * Adjusting this changes the wet-path amplitude without altering the
   * dry/wet balance ratio.
   */
  public get gain(): number {
    return this._gain;
  }

  public set gain(value: number) {
    this._gain = Math.max(0, Math.min(4, value));

    if (this._setup && this._processingReady) {
      const ctx = this._setup.wetGain.context;
      this._setup.wetGain.gain.setTargetAtTime(this._wet * this._gain, ctx.currentTime, 0.01);
    }
  }

  /**
   * Set or replace the impulse response. Accepts a decoded `AudioBuffer`, a
   * `Sound` (its `audioBuffer` is read immediately, so the `Sound` must already
   * be decoded), or `null` to clear the IR (wet path goes silent). Safe to call
   * before the audio context is ready - the impulse is stored and applied once
   * nodes are created.
   *
   * **Web Audio note:** `normalize` is written to the convolver *before*
   * `buffer` is assigned, as required by the spec for the value to take effect.
   * Only mono, stereo and four-channel impulses are accepted. Conversion
   * failures are logged and leave the previous impulse in place.
   */
  public setImpulse(ir: AudioBuffer | Sound | null): void {
    if (this.destroyed) {
      return;
    }

    if (!this._setup) {
      // Store for application in _setupNodes once the context is ready.
      this._pendingImpulse = ir;

      return;
    }

    this._requestImpulse(ir);
  }

  private _validateImpulse(buffer: AudioBuffer | null): void {
    if (buffer !== null && buffer.numberOfChannels !== 1 && buffer.numberOfChannels !== 2 && buffer.numberOfChannels !== 4) {
      throw new RangeError('ConvolutionEffect requires a mono, stereo or four-channel impulse response.');
    }
  }

  /** Return whether applying this request requires an asynchronous conversion. */
  private _requestImpulse(ir: AudioBuffer | Sound | null): boolean {
    const resolved = this._resolveBuffer(ir);
    this._validateImpulse(resolved);

    const generation = ++this._impulseGeneration;
    const rate = this._setup!.convolver.context.sampleRate;
    this._impulse = resolved;

    if (resolved === null || resolved.sampleRate === rate) {
      this._applyImpulse(resolved);

      return false;
    }

    // A `ConvolverNode` rejects any buffer that is not already at the
    // context's sample rate - unlike an `AudioBufferSourceNode`, which
    // resamples as it plays. Assets decoded before a live context exists land
    // at the default rate, so an IR routinely needs a conversion pass first.
    // The wet path keeps the previous IR until the new one is converted.
    void resampleBuffer(resolved, rate)
      .then(converted => {
        // A newer impulse may have been requested while this one converted.
        if (this._impulseGeneration === generation && this._setup) {
          this._applyImpulse(converted);
        }
      })
      .catch((error: unknown) => {
        if (this._impulseGeneration === generation && this._setup) {
          this._impulse = this._setup.convolver.buffer;
          this._rejectImpulseReady?.(error);
          this._resolveImpulseReady = null;
          this._rejectImpulseReady = null;

          try {
            logger.error('ConvolutionEffect could not convert the impulse response; the previous impulse remains active.', {
              source: 'ConvolutionEffect',
              ...(error instanceof Error && { error }),
            });
          } catch {
            // A failed log sink must not turn a handled conversion failure into an unhandled rejection.
          }
        }
      });

    return true;
  }

  /** Assign an IR that is known to match the context rate. */
  private _applyImpulse(buffer: AudioBuffer | null): void {
    if (!this._setup) {
      return;
    }

    const { convolver } = this._setup;

    // Web Audio requirement: set normalize BEFORE assigning buffer.
    convolver.normalize = this._normalize;
    convolver.buffer = buffer;

    if (!this._processingReady) {
      this._processingReady = true;
      const { dryGain, wetGain } = this._setup;
      const time = convolver.context.currentTime;
      dryGain.gain.setValueAtTime(1 - this._wet, time);
      wetGain.gain.setValueAtTime(this._wet * this._gain, time);
    }

    this._resolveImpulseReady?.();
    this._resolveImpulseReady = null;
    this._rejectImpulseReady = null;
  }

  public override destroy(): void {
    this._teardown();
    this._impulseGeneration++;
    this._rejectImpulseReady?.(new DOMException('The convolution effect was destroyed before its impulse was ready.', 'AbortError'));
    this._resolveImpulseReady = null;
    this._rejectImpulseReady = null;
    this._pendingImpulse = null;
    this._impulse = null;
    this._processingReady = false;

    if (this._setup) {
      this._setup.inputGain.disconnect();
      this._setup.convolver.disconnect();
      this._setup.dryGain.disconnect();
      this._setup.wetGain.disconnect();
      this._setup.outputGain.disconnect();
      this._setup = null;
    }
  }

  private _resolveBuffer(ir: AudioBuffer | Sound | null): AudioBuffer | null {
    if (ir === null) {
      return null;
    }

    if (ir instanceof Sound) {
      return ir.audioBuffer;
    }

    return ir;
  }

  private _setupNodes(ctx: AudioContext): void | Promise<void> {
    const impulse = this._resolveBuffer(this._pendingImpulse);
    this._validateImpulse(impulse);
    this._processingReady = impulse === null || impulse.sampleRate === ctx.sampleRate;
    const inputGain = ctx.createGain();
    const outputGain = ctx.createGain();
    const convolver = ctx.createConvolver();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();

    inputGain.gain.setValueAtTime(1, ctx.currentTime);
    outputGain.gain.setValueAtTime(1, ctx.currentTime);
    dryGain.gain.setValueAtTime(this._processingReady ? 1 - this._wet : 1, ctx.currentTime);
    wetGain.gain.setValueAtTime(this._processingReady ? this._wet * this._gain : 0, ctx.currentTime);

    // Web Audio requirement: set normalize BEFORE assigning buffer.
    convolver.normalize = this._normalize;

    // Dry path: input → dryGain → output
    inputGain.connect(dryGain);
    dryGain.connect(outputGain);

    // Wet path: input → convolver → wetGain → output
    inputGain.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(outputGain);

    this._setup = { inputGain, outputGain, convolver, dryGain, wetGain };

    // Now that a context exists, route any IR supplied earlier through the
    // same path as a runtime change - including the resample it may need.
    this._pendingImpulse = null;

    if (impulse !== null && this._requestImpulse(impulse)) {
      return new Promise<void>((resolve, reject) => {
        this._resolveImpulseReady = resolve;
        this._rejectImpulseReady = reject;
      });
    }
  }
}
