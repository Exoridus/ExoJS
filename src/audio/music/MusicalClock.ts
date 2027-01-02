/** One authoritative authored musical clock reading. All positions are quarter-note beats. */
export interface MusicalClockSnapshot {
  authority: 'authored';
  revision: number;
  contextTime: number;
  state: 'idle' | 'playing' | 'paused' | 'ended' | 'destroyed';
  beat: number;
  /** Monotonic score position across loops; seeks can explicitly move it backward. */
  absoluteBeat: number;
  beatPhase: number;
  bar: number;
  barPhase: number;
  /** Authored quarter notes per minute, before playbackRate. */
  bpm: number;
  playbackRate: number;
}

/** A future boundary in the AudioContext clock. Revision changes invalidate retained boundaries. */
export interface MusicalBoundary {
  readonly authority: 'authored';
  readonly revision: number;
  readonly contextTime: number;
  readonly beat: number;
  readonly absoluteBeat: number;
}

/** Selects a musical boundary after a requested time and reserves lead time for scheduling. */
export interface MusicalQuantization {
  /** Quarter-note subdivision, or an authored notated bar. Default one quarter note. */
  readonly division?: number | 'beat' | 'bar';
  /** AudioContext seconds. Defaults to the current context time. */
  readonly after?: number;
  /** Scheduling safety in seconds. Default 0.02. Zero is useful for timestamp comparison. */
  readonly lead?: number;
}

/** Narrow synchronization contract for gameplay, animation, lighting and VFX. */
export interface MusicalClock {
  readonly revision: number;
  readonly beat: number;
  /** Reuses target when supplied, avoiding a snapshot allocation in render loops. */
  read(target?: MusicalClockSnapshot, contextTime?: number): MusicalClockSnapshot;
  quantize(options?: MusicalQuantization): MusicalBoundary;
  isCurrent(boundary: MusicalBoundary): boolean;
}
