/** Invalid native VFX asset data, with a stable location for editors. */
export class EffectFormatError extends Error {
  public constructor(
    public readonly path: string,
    message: string,
  ) {
    super(`VFX ${path}: ${message}`);
    this.name = 'EffectFormatError';
  }
}
