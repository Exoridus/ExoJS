import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics, RetainedContainer, Sprite, Texture } from '@codexo/exojs/rendering';

class DecorScene extends Scene {
  private readonly decor = new RetainedContainer();
  private readonly landmark = new Sprite(Texture.white);
  private readonly marker = new Graphics();
  private elapsed = 0;

  // #region guide:retained-layer
  override init(): void {
    for (let i = 0; i < 1000; i++) {
      const star = new Sprite(Texture.white);
      star.width = 2;
      star.height = 2;
      star.setPosition((i * 137) % 800, (i * 73) % 450);
      this.decor.addChild(star);
    }

    this.landmark.setTint(Color.cyan).setPosition(180, 120);
    this.landmark.width = 8;
    this.landmark.height = 8;
    this.decor.addChild(this.landmark);

    this.marker.fillColor = Color.yellow;
    this.marker.drawCircle(0, 0, 2);
    this.root.addChild(this.decor, this.marker);
  }
  // #endregion guide:retained-layer

  // #region guide:group-local-bounds
  override update(delta: Seconds): void {
    this.elapsed += delta;
    this.decor.x = 30 * Math.sin(this.elapsed);

    // The marker is a sibling of the group. Place it at the landmark's world position.
    const world = this.landmark.getWorldTransform();
    this.marker.setPosition(world.x, world.y);
  }
  // #endregion guide:group-local-bounds
}

export { DecorScene };
