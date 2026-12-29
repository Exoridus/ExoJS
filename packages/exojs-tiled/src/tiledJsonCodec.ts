import type { AssetSourceCodec } from '@codexo/exojs/assets';
import { jsonSourceCodec } from '@codexo/exojs/assets';

/** The JSON codec, narrowed to the two acquisition halves the Tiled source type reuses verbatim. @internal */
export const jsonStringCodec = jsonSourceCodec as Required<AssetSourceCodec<unknown, string>>;
