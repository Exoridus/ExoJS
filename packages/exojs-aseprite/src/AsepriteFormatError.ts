/**
 * An invalid or unsupported Aseprite document. The loader reports this as the
 * load failure's `cause`. Invalid JSON syntax raises a `SyntaxError` instead.
 */
export class AsepriteFormatError extends Error {
  /** Locator of the document being parsed. */
  public readonly source: string;

  public constructor(source: string, message: string) {
    super(`[AsepriteFormatError] ${source}: ${message}`);
    this.name = 'AsepriteFormatError';
    this.source = source;
  }
}
