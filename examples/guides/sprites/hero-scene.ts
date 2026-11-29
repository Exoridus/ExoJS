import { Scene, Sprite, type Texture } from '@codexo/exojs';
import { demoAssets } from '@codexo/exojs-demo-assets';

// #region guide:hero-scene
class HeroScene extends Scene {
  private texture!: Texture;

  override async load(): Promise<void> {
    this.texture = await this.assets.load(demoAssets.spaceShipBlue);
  }

  override init(): void {
    const hero = new Sprite(this.texture);
    // #region guide:anchor-center
    hero.setAnchor(0.5).setPosition(this.app.width / 2, this.app.height / 2);
    // #endregion guide:anchor-center
    // #region guide:size-from-scale
    hero.width = 64;
    hero.height = 64;
    // #endregion guide:size-from-scale
    this.root.addChild(hero);
  }
}
// #endregion guide:hero-scene

export { HeroScene };
