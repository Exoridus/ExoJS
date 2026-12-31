/** A malformed or unsupported glTF feature, with its source JSON path. */
export class GltfError extends Error {
  public override readonly name = 'GltfError';

  public constructor(
    public readonly code: 'invalid' | 'unsupported' | 'limit',
    public readonly path: string,
    message: string,
  ) {
    super(`glTF ${path}: ${message}`);
  }
}
