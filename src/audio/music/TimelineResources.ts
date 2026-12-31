import type { AudioInstrument } from '#audio/AudioInstrument';
import { Sound } from '#audio/Sound';

import type { MusicalTrackBinding } from './MusicalSequencePlayer';
import { TimelineCleanup } from './TimelineCleanup';

interface RetainedSample {
  readonly root: Sound;
  readonly sound: Sound;
}

/** @internal Per-playback ownership of existing PCM references, with no decoding, copies, or global cache. */
export class TimelineResources {
  private readonly _instruments = new Map<AudioInstrument, AudioInstrument>();
  private readonly _samples = new Map<Sound, RetainedSample>();

  public retain(bindings: readonly MusicalTrackBinding[]): MusicalTrackBinding[] {
    return bindings.map(binding => ({
      ...binding,
      instrument: this._instrument(binding.instrument),
      ...(binding.sound ? { sound: this._sound(binding.sound) } : {}),
    }));
  }

  /** Release retired descriptors after their last native voice, while live bindings retain future samples. */
  public prune(bindings: readonly MusicalTrackBinding[], active: (source: AudioInstrument | Sound) => boolean): void {
    const cleanup = new TimelineCleanup();
    const instruments = new Set(bindings.map(binding => binding.instrument));
    const samples = new Set(bindings.flatMap(binding => (binding.sound ? [binding.sound] : [])));

    for (const [source, retained] of this._instruments) {
      if (!instruments.has(retained) && !active(retained)) {
        this._instruments.delete(source);
        cleanup.release(() => retained.destroy());
      } else {
        for (const region of retained.regions) {
          samples.add(region.sound);
        }
      }
    }

    for (const [source, retained] of this._samples) {
      if (!samples.has(retained.sound) && !active(retained.sound)) {
        this._samples.delete(source);
        cleanup.release(() => retained.sound.destroy());

        if (retained.root !== retained.sound) {
          cleanup.release(() => retained.root.destroy());
        }
      }
    }

    cleanup.finish();
  }

  public destroy(): void {
    const cleanup = new TimelineCleanup();
    const instruments = [...this._instruments.values()];
    const samples = [...this._samples.values()];
    this._instruments.clear();
    this._samples.clear();

    for (const instrument of instruments) {
      cleanup.release(() => instrument.destroy());
    }

    for (const { root, sound } of samples) {
      cleanup.release(() => sound.destroy());

      if (root !== sound) {
        cleanup.release(() => root.destroy());
      }
    }

    cleanup.finish();
  }

  private _instrument(source: AudioInstrument): AudioInstrument {
    let retained = this._instruments.get(source);

    if (!retained) {
      retained = source._withRegions(source.regions.map(region => region._withSound(this._sound(region.sound))));
      this._instruments.set(source, retained);
    }

    return retained;
  }

  private _sound(source: Sound): Sound {
    const existing = this._samples.get(source);

    if (existing) {
      return existing.sound;
    }

    const sample = source._instrumentSample();

    if (!sample) {
      throw new Error(
        'A musical timeline needs every sample loaded with a nonempty playback window. Await timeline.prepare() before playing.',
      );
    }

    const root = new Sound(sample.buffer, {
      sourceSampleRate: source.sourceSampleRate,
      volume: source.volume,
      loop: source.loop,
      playbackRate: source.playbackRate,
      muted: source.muted,
      effects: source.effects,
      poolSize: source.poolSize,
      poolStrategy: source.poolStrategy,
      priority: source.priority,
    });
    const sound = sample.base === 0 && sample.end === sample.buffer.duration ? root : root.clip(sample.base, sample.end - sample.base);
    this._samples.set(source, { root, sound });

    return sound;
  }
}
