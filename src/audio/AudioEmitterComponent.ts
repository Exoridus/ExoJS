import { Component } from '#core/Component';
import type { Scene } from '#core/scene/Scene';
import type { SceneAudio, SceneAudioPlayOptions } from '#core/scene/SceneAudio';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import type { SceneNode } from '#core/SceneNode';
import type { Seconds } from '#core/units';

import type { AudioGenerator } from './AudioGenerator';
import type { MediaAudio } from './MediaAudio';
import type { Loopable, Pausable, Playable, RatePitched, Seekable, Voice } from './Playable';
import { snapshotPlayOptions } from './playbackEffects';
import type { Sound, SoundPlayOptions } from './Sound';

/** Defaults and per-call overrides accepted by {@link AudioEmitterComponent}. */
export interface AudioEmitterOptions extends SceneAudioPlayOptions, SoundPlayOptions {}

type EmitterVoice<S extends Playable> = S extends MediaAudio
  ? Voice & Seekable & Pausable & Loopable & RatePitched
  : S extends Sound
    ? Voice | (Voice & Seekable & Pausable & Loopable & RatePitched)
    : S extends AudioGenerator
      ? Voice | (Voice & Pausable & RatePitched)
      : Voice;

const cancelVoice = (voice: Voice): void => {
  const cancellable = voice as Voice & { _cancelImmediately?(): void };

  if (cancellable._cancelImmediately !== undefined) {
    cancellable._cancelImmediately();

    return;
  }

  try {
    if ('pause' in voice) {
      (voice as Voice & Pausable).pause();
    }
  } finally {
    voice.stop();
  }
};

/**
 * Spatial playback owned by a node. Each {@link play} returns the native scene
 * voice and follows this component's node, including its current world position
 * when a deferred scene request starts. Calls may overlap; the source remains
 * caller-owned and is never destroyed by this component.
 *
 * Disabling, removing, destroying or moving the component out of its scene
 * stops every owned voice and cancels pending requests. Re-enabling never
 * restarts old requests. Scene pause uses {@link SceneAvailability.Active} by
 * default; set `when` to choose another native scene policy.
 *
 * No playback starts automatically. The component accepts {@link Playable}
 * sources and never requests a microphone or opens input monitoring.
 */
export class AudioEmitterComponent<S extends Playable = Playable> extends Component {
  /** Borrowed default source. Replacing it affects subsequent requests only. */
  public source: S | null;
  /** Defaults for subsequent requests. Defined play options override these. */
  public options: AudioEmitterOptions;

  private readonly _voices = new Map<Voice, () => void>();
  private _generation = 0;
  private _stopping = false;
  private _stoppingAudio: SceneAudio | null = null;

  public constructor(source: S | null = null, options: AudioEmitterOptions = {}) {
    super();
    this.source = source;
    this.options = { ...options };
  }

  public override get enabled(): boolean {
    return super.enabled;
  }

  public override set enabled(value: boolean) {
    if (value === super.enabled) {
      return;
    }

    super.enabled = value;

    // A component queued before scene activation has never run onEnable, so
    // its dormant requests need the same cancellation as active playback.
    if (!value) {
      this._stopOwned(undefined, true);
    }
  }

  /**
   * Play the default source, or a source supplied for this call. Options and
   * source defaults are captured now; node position is read when playback
   * starts and on subsequent audio frames. `effects` selects one whole chain:
   * play override, emitter default, then source default; `[]` suppresses it.
   *
   * Requires a source and an attached scene. A disabled component returns an
   * already-ended native handle without starting playback.
   */
  public play(options?: AudioEmitterOptions): EmitterVoice<S>;
  public play<T extends Playable>(source: T, options?: AudioEmitterOptions): EmitterVoice<T>;
  public play(sourceOrOptions: Playable | AudioEmitterOptions = {}, options: AudioEmitterOptions = {}): Voice {
    const explicitSource = 'createVoice' in sourceOrOptions;
    const source = explicitSource ? sourceOrOptions : this.source;
    const audio = this.scene?.audio ?? this._stoppingAudio;

    if (source === null) {
      throw new Error('AudioEmitterComponent.play() requires a default source or a source for this call.');
    }

    if (audio === null || (!this._stopping && (!this.attached || this.destroyed))) {
      throw new Error('AudioEmitterComponent.play() requires a component attached to a scene.');
    }

    const resolved = this._resolveOptions(explicitSource ? options : sourceOrOptions);

    if (!this.enabled || this._stopping) {
      return audio._createDeadVoice(source, resolved);
    }

    const generation = this._generation;
    const node = this.node;
    const captured = snapshotPlayOptions(source, resolved);

    if (generation !== this._generation) {
      return audio._createDeadVoice(source, captured);
    }

    const voice = audio.play(source, captured);

    if (generation !== this._generation || !this.enabled || !this.attached || this.destroyed) {
      cancelVoice(voice);

      return voice;
    }

    this._trackVoice(voice, node);

    return voice;
  }

  private _resolveOptions(overrides: AudioEmitterOptions): AudioEmitterOptions {
    const merged: Record<string, unknown> = { ...this.options };

    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }

    const resolved = merged as AudioEmitterOptions;

    resolved.when ??= SceneAvailability.Active;

    return resolved;
  }

  private _trackVoice(voice: Voice, node: SceneNode): void {
    // An earlier source listener may throw before our ending notification.
    // Bound retention to the next accepted play even when dispatch stops early.
    for (const [tracked, ended] of this._voices) {
      if (tracked.ended) {
        this._voices.delete(tracked);
        tracked.onEnd.remove(ended);
      }
    }

    if (voice.ended) {
      return;
    }

    const ended = (): void => {
      this._voices.delete(voice);
    };

    this._voices.set(voice, ended);
    voice.onEnd.add(ended);

    try {
      voice.follow(node);
    } catch (error) {
      this._voices.delete(voice);
      voice.onEnd.remove(ended);

      try {
        cancelVoice(voice);
      } catch {
        // Preserve the spatial setup error if an ending listener also fails.
      }

      throw error;
    }
  }

  /** Stop all owned plays, optionally fading. The source remains reusable. */
  public stopAll(fade?: Seconds): this {
    this._stopOwned(fade, false);

    return this;
  }

  protected override onDisable(): void {
    this._stopOwned(undefined, true);
  }

  protected override onDetach(): void {
    this._stopOwned(undefined, true);
  }

  protected override onDestroy(): void {
    this._stopOwned(undefined, true);
  }

  protected override onSceneChange(previous: Scene | null): void {
    this._generation++;

    if (previous !== null) {
      this._stopOwned(undefined, true, previous.audio);
    }
  }

  private _stopOwned(fade: Seconds | undefined, cancel: boolean, audio: SceneAudio | null = this.scene?.audio ?? null): void {
    this._generation++;

    if (this._stopping) {
      return;
    }

    this._stopping = true;
    this._stoppingAudio = audio;
    let failed = false;
    let failure: unknown;

    try {
      for (const [voice, ended] of this._voices) {
        try {
          if (cancel) {
            cancelVoice(voice);
          } else {
            voice.stop(fade);
          }
        } catch (error) {
          this._voices.delete(voice);
          voice.onEnd.remove(ended);

          if (!failed) {
            failed = true;
            failure = error;
          }
        }

        if (cancel || voice.ended) {
          this._voices.delete(voice);
          voice.onEnd.remove(ended);
        }
      }
    } finally {
      this._stoppingAudio = null;
      this._stopping = false;
    }

    if (failed) {
      throw failure;
    }
  }
}
