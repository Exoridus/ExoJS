import { Signal } from '#core/Signal';
import type { Destroyable } from '#core/types';

import type { AudioEffect } from './AudioEffect';
import { AudioUnsupportedError } from './AudioUnsupportedError';

/** Options for {@link AudioInput.open}, forwarded as browser capture constraints. */
export interface AudioInputOptions {
  /** Device preference, or `{ exact: id }` to reject rather than fall back to another device. */
  deviceId?: ConstrainDOMString;
  /** Preferred or required capture rate; the AudioContext may subsequently resample it. */
  sampleRate?: ConstrainULong;
  /** Preferred or required number of capture channels. */
  channelCount?: ConstrainULong;
  /** Browser echo cancellation. Omitted options retain browser defaults. */
  echoCancellation?: ConstrainBoolean;
  /** Browser noise suppression. */
  noiseSuppression?: ConstrainBoolean;
  /** Browser automatic gain control. */
  autoGainControl?: ConstrainBoolean;
  /** Cancel acquisition; a stream granted after cancellation is immediately released. */
  signal?: AbortSignal;
}

/** Ownership of an existing stream passed to {@link AudioInput.constructor}. */
export interface AudioInputStreamOptions {
  /** Reusable insert defaults for newly opened input voices. */
  effects?: readonly AudioEffect[];
  /** Transfer responsibility for stopping every stream track. Default false (borrowed). */
  ownsTracks?: boolean;
}

/** Capture state of the input tracks. Muted means live tracks exist but none is both enabled and unmuted. Suspending the audio context does not change this state. */
export type AudioInputState = 'live' | 'muted' | 'ended' | 'destroyed';

/**
 * A live capture source, separate from a playing voice. Opening explicitly
 * requests permission; constructing from an existing stream requests none.
 * {@link AudioSystem.open} creates an analysis-only {@link InputVoice}.
 *
 * ```ts
 * const mic = await AudioInput.open({ echoCancellation: false });
 * const input = app.audio.open(mic);
 * const clip = await input.record(Time.seconds(2));
 * input.stop();
 * mic.destroy();
 * // The caller owns clip and destroys it when finished.
 * ```
 *
 * Track the input separately from the voice in the owning scene's DestroyScope.
 * A borrowed stream is never stopped unless ownership was explicitly transferred.
 */
export class AudioInput implements Destroyable {
  /** Track mute/end and explicit enabled/disposal changes. External writes to track.enabled have no browser event. */
  public readonly onStateChange = new Signal<[AudioInputState]>();
  public readonly ownsTracks: boolean;
  /** Reusable defaults; existing voices keep their own instances. */
  public effects: readonly AudioEffect[];

  private readonly _stream: MediaStream;
  private readonly _observedTracks = new Set<MediaStreamTrack>();
  private readonly _ownedTracks = new Set<MediaStreamTrack>();
  private _destroyed = false;
  private _lastState: AudioInputState;
  private readonly _onTrackState = (): void => {
    this._notifyState();
  };
  private readonly _onTracksChanged = (): void => {
    this._observeTracks();
    this._notifyState();
  };

  /** Wrap an existing stream. It must contain at least one audio track. */
  public constructor(stream: MediaStream, options: AudioInputStreamOptions = {}) {
    if (stream.getAudioTracks().length === 0) {
      throw new TypeError('AudioInput requires at least one audio track.');
    }

    this._stream = stream;
    this.ownsTracks = options.ownsTracks ?? false;
    this.effects = options.effects ?? [];
    this._lastState = this.state;
    this._observeTracks();
    stream.addEventListener('addtrack', this._onTracksChanged);
    stream.addEventListener('removetrack', this._onTracksChanged);
  }

  /** The underlying stream. Mutating its track set can invalidate active voices and recordings. */
  public get stream(): MediaStream {
    return this._stream;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Current capture state, independent of AudioContext suspension and voice routing. */
  public get state(): AudioInputState {
    if (this._destroyed) {
      return 'destroyed';
    }

    const live = this._stream.getAudioTracks().filter(track => track.readyState === 'live');

    if (live.length === 0) {
      return 'ended';
    }

    return live.some(track => track.enabled && !track.muted) ? 'live' : 'muted';
  }

  /** True when at least one live audio track is enabled; distinct from temporary device mute. */
  public get enabled(): boolean {
    return !this._destroyed && this._stream.getAudioTracks().some(track => track.readyState === 'live' && track.enabled);
  }

  /** Enable or silence all audio tracks, including tracks in a borrowed stream. Does not release the device. */
  public set enabled(value: boolean) {
    if (this._destroyed) {
      return;
    }

    for (const track of this._stream.getAudioTracks()) {
      track.enabled = value;
    }

    this._notifyState();
  }

  /** Fresh negotiated settings, in stream.getAudioTracks() order. These are not requested constraints. */
  public getSettings(): MediaTrackSettings[] {
    return this._stream.getAudioTracks().map(track => track.getSettings());
  }

  /** Fresh device capability ranges, or null where the browser cannot expose them. */
  public getCapabilities(): Array<MediaTrackCapabilities | null> {
    return this._stream.getAudioTracks().map(track => (typeof track.getCapabilities === 'function' ? track.getCapabilities() : null));
  }

  /** Enumerate available audio inputs without requesting permission. Labels/ids may be withheld until permission is granted. */
  public static async enumerateDevices(): Promise<MediaDeviceInfo[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      throw new AudioUnsupportedError('navigator.mediaDevices.enumerateDevices');
    }

    const devices = await navigator.mediaDevices.enumerateDevices();

    return devices.filter(device => device.kind === 'audioinput');
  }

  /**
   * Explicitly request capture permission. Browser DOMExceptions retain their
   * identity. An unanswered permission prompt may remain pending indefinitely;
   * cancellation rejects promptly but cannot dismiss the browser's prompt.
   * A late successful acquisition is stopped instead of being leaked.
   */
  public static async open(options: AudioInputOptions = {}): Promise<AudioInput> {
    const { signal, ...requested } = options;

    signal?.throwIfAborted();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new AudioUnsupportedError('navigator.mediaDevices.getUserMedia');
    }

    const constraints: MediaTrackConstraints = {};

    for (const key of ['deviceId', 'sampleRate', 'channelCount', 'echoCancellation', 'noiseSuppression', 'autoGainControl'] as const) {
      const value = requested[key];

      if (value !== undefined) {
        Object.assign(constraints, { [key]: value });
      }
    }

    return new Promise<AudioInput>((resolve, reject) => {
      let settled = false;

      const onAbort = (): void => {
        if (settled) {
          return;
        }

        settled = true;
        signal?.removeEventListener('abort', onAbort);
        const reason: unknown = signal?.reason;

        reject(
          reason instanceof Error || reason instanceof DOMException
            ? reason
            : new DOMException('Audio input acquisition was cancelled.', 'AbortError'),
        );
      };

      const fail = (error: unknown): void => {
        if (!settled) {
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(error instanceof Error || error instanceof DOMException ? error : new Error(String(error)));
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        void navigator.mediaDevices.getUserMedia({ audio: Object.keys(constraints).length === 0 || constraints }).then(source => {
          if (settled) {
            for (const track of source.getTracks()) {
              track.stop();
            }

            return;
          }

          try {
            const input = new AudioInput(source, { ownsTracks: true });
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            resolve(input);
          } catch (error) {
            for (const track of source.getTracks()) {
              track.stop();
            }

            fail(error);
          }
        }, fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  /** Release listeners and owned tracks exactly once. Borrowed tracks remain live. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._stream.removeEventListener('addtrack', this._onTracksChanged);
    this._stream.removeEventListener('removetrack', this._onTracksChanged);

    for (const track of this._observedTracks) {
      this._unobserveTrack(track);
    }

    this._observedTracks.clear();

    if (this.ownsTracks) {
      for (const track of this._stream.getTracks()) {
        this._ownedTracks.add(track);
      }

      for (const track of this._ownedTracks) {
        track.stop();
      }

      this._ownedTracks.clear();
    }

    try {
      this._notifyState();
    } finally {
      this.onStateChange.destroy();
    }
  }

  private _observeTracks(): void {
    if (this.ownsTracks) {
      for (const track of this._stream.getTracks()) {
        this._ownedTracks.add(track);
      }
    }

    const current = new Set(this._stream.getAudioTracks());

    for (const track of this._observedTracks) {
      if (!current.has(track)) {
        this._unobserveTrack(track);
        this._observedTracks.delete(track);
      }
    }

    for (const track of current) {
      if (!this._observedTracks.has(track)) {
        for (const event of ['mute', 'unmute', 'ended']) {
          track.addEventListener(event, this._onTrackState);
        }

        this._observedTracks.add(track);
      }
    }
  }

  private _unobserveTrack(track: MediaStreamTrack): void {
    for (const event of ['mute', 'unmute', 'ended']) {
      track.removeEventListener(event, this._onTrackState);
    }
  }

  private _notifyState(): void {
    const state = this.state;

    if (state !== this._lastState) {
      this._lastState = state;
      this.onStateChange.dispatch(state);
    }
  }
}
