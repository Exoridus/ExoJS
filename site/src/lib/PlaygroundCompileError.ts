/** A project run failure associated with a source file and diagnostic channel. */
export class PlaygroundCompileError extends Error {
  public constructor(
    public readonly path: string,
    message: string,
    public readonly source: 'module' | 'compile' = 'module',
    public readonly range?: { start: number; length: number },
  ) {
    super(`${path}: ${message}`);
    this.name = 'PlaygroundCompileError';
  }
}
