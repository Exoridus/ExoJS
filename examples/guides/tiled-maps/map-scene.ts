// #region guide:map-scene
import { Application, Color, Scene } from '@codexo/exojs';
import { TileMapNode } from '@codexo/exojs/tilemap';
import { tiledExtension } from '@codexo/exojs-tiled';

class ForestScene extends Scene {
  public override async load(): Promise<void> {
    const map = await this.assets.load({ type: 'tileMap', source: 'levels/forest.tmj' });
    this.addChild(new TileMapNode(map));
  }
}

const app = new Application({
  extensions: [tiledExtension],
  scenes: [ForestScene],
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: new Color(21, 35, 52),
});
await app.start(ForestScene);
// #endregion guide:map-scene
