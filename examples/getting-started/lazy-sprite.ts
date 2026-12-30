import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Sprite, Text, type Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

// #region guide:lazy-sprite-scene
class LazySpriteScene extends Scene {
  private readonly ships = [new Sprite(assets.textures.ship.source), new Sprite(assets.textures.spaceEnemyRed.source)];
  private readonly labels = this.ships.map(() => this.track(new Text('', { fillColor: Color.white, fontSize: 32 })).setAnchor(0.5));

  override init(): void {
    const { width, height } = this.app;

    for (const [index, sprite] of this.ships.entries()) {
      const x = width * (index === 0 ? 0.3 : 0.7);
      sprite
        .setAnchor(0.5)
        .setScale(2.5)
        .setPosition(x, height * 0.43);
      const label = this.labels[index]!;
      label.setPosition(x, height * 0.75);
      this.root.addChild(sprite, label);
    }
  }

  override update(delta: Seconds): void {
    for (let index = 0; index < this.ships.length; index++) {
      const sprite = this.ships[index]!;
      sprite.rotate(delta * (index === 0 ? 90 : -60));
      const texture = sprite.texture as Texture;
      this.labels[index]!.text = texture.loadState;
    }
  }
}
// #endregion guide:lazy-sprite-scene

const app = new Application({
  scenes: { LazySpriteScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(18, 24, 29),
});

await startExample(app, () => app.start(LazySpriteScene));
