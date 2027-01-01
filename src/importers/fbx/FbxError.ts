/** Failure raised for malformed, unsupported, or budget-exceeding FBX input. */
export class FbxError extends Error {
  public constructor(
    public readonly code: 'invalid' | 'unsupported' | 'limit',
    public readonly path: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`FBX ${path}: ${message}`, options);
    this.name = 'FbxError';
  }
}
