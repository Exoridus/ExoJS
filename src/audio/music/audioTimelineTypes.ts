import type { AudioBus } from '#audio/AudioBus';
import type { AudioInstrument } from '#audio/AudioInstrument';
import type { AudioRegion } from '#audio/AudioRegion';
import type { Pausable, PlayOptions, Voice } from '#audio/Playable';
import type { Sound } from '#audio/Sound';
import type { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';

import type { AudioTimeline, AudioTimelineSnapshot } from './AudioTimeline';
import type { MusicalBoundary, MusicalClock, MusicalQuantization } from './MusicalClock';
import type { MusicalSequenceLoop } from './MusicalSequencePlayer';
import type { TempoMap } from './TempoMap';
import type { TimeSignatureMap } from './TimeSignatureMap';

/** A track can play a whole sound, a selected region or an instrument that chooses regions per note. */
export type AudioTimelineSource = Sound | AudioRegion | AudioInstrument;

/** Sets the musical clock and length of a timeline. Supply tempo and time signature changes when a single BPM is insufficient. */
export interface AudioTimelineOptions {
  /** Used when tempo is omitted. Defaults to 120 quarter notes per minute. */
  readonly bpm?: number;
  readonly tempo?: TempoMap;
  readonly timeSignatures?: TimeSignatureMap;
  /** Quarter-note length, including trailing rest. Omit to derive the next whole beat after the events. */
  readonly length?: number;
  readonly loop?: boolean | MusicalSequenceLoop;
  /** Repeatable per-note variation selection; no shared instrument random state. */
  readonly seed?: number;
}

/** Sets a track's gain, mute and solo state. Give it a stable id to match updates after rebuilding an authored score. */
export interface AudioTimelineTrackOptions {
  /** Optional stable identity for serialized scores and updates from rebuilt authoring objects. */
  readonly id?: string;
  readonly name?: string;
  readonly volume?: number;
  readonly muted?: boolean;
  readonly solo?: boolean;
}

/** Choose a starting beat and an AudioContext time in seconds. Seeking skips held notes by default. Set `seekPolicy` to `'retrigger'` to give those notes a new attack. */
export interface AudioTimelinePlayOptions extends PlayOptions {
  /** @internal Captured when the AudioSystem accepts this playback request. */
  readonly _timeline?: AudioTimelineSnapshot;
  /** AudioContext seconds; defaults to a short scheduling lead. */
  readonly startAt?: number;
  /** Initial authored position, in quarter-note beats. */
  readonly beat?: number;
  /** 'retrigger' starts held authored notes with a fresh envelope; default 'next-attack' skips them. */
  readonly seekPolicy?: 'next-attack' | 'retrigger';
  readonly lookAhead?: number;
  readonly seed?: number;
  /** Explicit safety bound. Exceeding it fails playback instead of silently dropping a dense chord. */
  readonly maxEventsPerRefill?: number;
}

/** Applies a gain change immediately or on a musical division. The fade length is measured in quarter-note beats. */
export interface MusicalMixTransition extends MusicalQuantization {
  /** Omit to apply immediately. A division quantizes the start. */
  readonly division?: number | 'beat' | 'bar';
  /** Linear gain transition in quarter-note beats. */
  readonly fadeBeats?: number;
}

/** An independent native voice with an authoritative authored transport. */
export interface AudioTimelinePlayback extends Voice, Pausable, MusicalClock {
  readonly state: 'idle' | 'playing' | 'paused' | 'ended' | 'destroyed';
  readonly onScheduleError: Signal<[error: Error]>;
  /** Quarter notes per minute at the playhead; assigning replaces future tempo changes with this tempo. */
  bpm: number;
  /** Tempo multiplier. Musical pitch remains unchanged. */
  playbackRate: number;
  readonly duration: Seconds;
  time: number;
  seekBeat(beat: number, policy?: 'next-attack' | 'retrigger'): void;
  seek(seconds: number): void;
  setTempo(tempo: TempoMap): void;
  /** Apply future authored edits. Already sounding voices retain their original notes and release tails. */
  update(timeline: AudioTimeline): void;
  setTrackVolume(index: number, volume: number, transition?: MusicalMixTransition): MusicalBoundary | null;
  setTrackMute(index: number, muted: boolean, transition?: MusicalMixTransition): MusicalBoundary | null;
  setTrackSolo(index: number, solo: boolean, transition?: MusicalMixTransition): MusicalBoundary | null;
  /** Read-only access to a track's native audio bus for metering or analysis while playback is active. */
  getTrackBus(index: number): AudioBus | undefined;
  /** Route a cue through the native audio graph on a retained authored boundary. */
  cue(
    source: AudioTimelineSource,
    options?: MusicalQuantization & {
      readonly note?: number;
      readonly bus?: AudioBus;
      readonly volume?: number;
      readonly duration?: number;
    },
  ): Voice;
  destroy(): void;
}
