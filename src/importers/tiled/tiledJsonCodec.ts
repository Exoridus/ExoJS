import type { AssetSourceCodec } from '#assets/AssetSourceCodec';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';

/** The JSON codec, narrowed to the two acquisition halves the Tiled source type reuses verbatim. @internal */
export const jsonStringCodec = jsonSourceCodec as Required<AssetSourceCodec<unknown, string>>;
