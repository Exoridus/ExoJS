/** Invalid declarative musical metadata or a missing sample dependency. */
export class MusicalAssetError extends Error {
  public constructor(
    public readonly source: string,
    message: string,
  ) {
    super(`Musical asset ${source || '(inline)'}: ${message}`);
    this.name = 'MusicalAssetError';
  }
}
