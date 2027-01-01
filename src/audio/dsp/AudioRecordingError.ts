/** Explains an interrupted recording. A source ending, a gap in the stream, a context interruption and a timeout have separate outcomes. */
export type AudioRecordingFailure = 'source-ended' | 'discontinuity' | 'context-interrupted' | 'timeout';

/** A recording that cannot produce the complete, contiguous PCM window requested by its caller. */
export class AudioRecordingError extends Error {
  public constructor(
    public readonly reason: AudioRecordingFailure,
    public readonly capturedFrames: number,
    public readonly droppedFrames = 0,
  ) {
    super(`Audio recording failed: ${reason}.`);
    this.name = 'AudioRecordingError';
  }
}
