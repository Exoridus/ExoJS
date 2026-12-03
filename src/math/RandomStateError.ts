/** A random stream snapshot is unsupported, malformed or not JSON-serializable. */
export class RandomStateError extends Error {
  public constructor(message: string) {
    super(message);

    this.name = 'RandomStateError';
  }
}
