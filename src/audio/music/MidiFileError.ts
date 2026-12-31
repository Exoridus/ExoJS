/** A malformed or unsupported Standard MIDI File, with a byte offset for diagnostics. */
export class MidiFileError extends Error {
  public constructor(
    message: string,
    public readonly offset: number,
  ) {
    super(`MIDI byte ${offset}: ${message}`);
    this.name = 'MidiFileError';
  }
}
