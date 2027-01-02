import { Scene } from '@codexo/exojs';
import { AssetCacheMissError, Assets } from '@codexo/exojs/assets';

const assets = Assets.from({ world: 'data/world.json' });

const showNotDownloadedYet = (): void => {
  document.body.append('Download the world while online before you play offline.');
};

class WorldScene extends Scene {
  public override async load(): Promise<void> {
    // #region guide:cache-miss
    try {
      const world = await this.loader.load(assets.world);
    } catch (error) {
      if (error instanceof AssetCacheMissError) {
        // Not "loading failed" - "this was never cached". A different message,
        // and often a different recovery.
        showNotDownloadedYet();

        return;
      }

      throw error;
    }
    // #endregion guide:cache-miss
  }
}

export { WorldScene };
