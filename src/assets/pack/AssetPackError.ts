import { AssetDecodeError } from '#assets/AssetDecodeError';

/** Failures that cannot safely fall back to another representation. */
export type AssetPackErrorCode = 'format' | 'limit' | 'integrity' | 'authentication' | 'source' | 'state' | 'unsupported';

/** A rejected ExoPack format, acquisition or protection contract. */
export class AssetPackError extends AssetDecodeError {
  public constructor(
    public readonly code: AssetPackErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super({ message: `ExoPack: ${message}`, assetType: 'pack', cause: options?.cause });

    this.name = 'AssetPackError';
  }
}
