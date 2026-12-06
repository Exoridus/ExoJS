import type { AssetSourceCodec } from '@codexo/exojs';
import { jsonSourceCodec } from '@codexo/exojs';

/** The JSON codec, narrowed to the two acquisition halves this type reuses verbatim. @internal */
export const jsonStringCodec = jsonSourceCodec as Required<AssetSourceCodec<unknown, string>>;

export { TiledSourceAssetType, tiledSourceType } from './TiledMap';
