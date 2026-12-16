export type DesktopErrorCode = 'protocol' | 'invalid-path' | 'bounds' | 'closed' | 'busy' | 'unsupported' | 'host';

/** Errors never contain native absolute filesystem paths. Abort uses the ordinary AbortError. */
export class DesktopError extends Error {
  public readonly code: DesktopErrorCode;
  public readonly status: number | undefined;

  public constructor(code: DesktopErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DesktopError';
    this.code = code;
    this.status = status;
  }
}
