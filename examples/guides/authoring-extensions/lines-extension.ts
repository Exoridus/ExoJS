// #region guide:lines-extension
import { Application } from '@codexo/exojs';
import { type AssetFactory, AssetType, textSourceCodec } from '@codexo/exojs/assets';
import type { Extension } from '@codexo/exojs/extensions';

class LinesAssetType extends AssetType<string, readonly string[]> {
  public readonly id = 'com.example.lines';
  public override readonly extensions = ['lines'];
  public override readonly codec = textSourceCodec;

  public createFactory(): AssetFactory<string, readonly string[]> {
    return { create: text => Promise.resolve(text.trim().split(/\r?\n/)) };
  }
}

export const linesType = new LinesAssetType();
export const linesExtension: Extension = { id: 'com.example.lines', assets: [linesType] };

const app = new Application({ extensions: [linesExtension] });

try {
  const lines = await app.loader.load({ type: linesType, source: 'data:text/plain,Ready%0AGo' });

  console.log(lines);
} finally {
  await app.destroy();
}
// #endregion guide:lines-extension
