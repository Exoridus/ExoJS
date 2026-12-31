import { TiledFormatError } from './validate';

// At most three UTF-8 bytes per UTF-16 code unit, including a leading BOM.
export const XML_BYTES = 3 * 32 * 1024 * 1024;

// Response.text() replaces malformed sequences with U+FFFD, which is itself legal XML.
// Preserve the BOM so the scanner consumes exactly one, also for already decoded input.
export const tiledUtf8 = (bytes: ArrayBuffer | Uint8Array, source: string, kind: 'map' | 'tileset' | 'template'): string => {
  if (bytes.byteLength > XML_BYTES) {
    throw new TiledFormatError(source, kind, 'XML document exceeds 32 Mi characters');
  }

  try {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Web API option.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new TiledFormatError(source, kind, 'invalid UTF-8');
  }
};
