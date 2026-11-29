// #region guide:level-scene
import { Application, Color, Scene } from '@codexo/exojs';
import { TileMapNode } from '@codexo/exojs/tilemap';
import { ldtkExtension } from '@codexo/exojs-ldtk';

class HarborScene extends Scene {
  public override async load(): Promise<void> {
    const world = await this.assets.load({ type: 'ldtkMap', source: 'levels/world.ldtk' });
    const level = world.getLevelByName('Level_Harbor');

    if (!level) {
      throw new Error('Export an LDtk level named Level_Harbor');
    }

    this.addChild(new TileMapNode(level));
  }
}

const app = new Application({
  extensions: [ldtkExtension],
  scenes: [HarborScene],
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: new Color(21, 35, 52),
});
await app.start(HarborScene);
// #endregion guide:level-scene
