import { Color, Scene, SceneAvailability } from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';
import { Keyboard } from '@codexo/exojs/input';
import { Sprite, type Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class DamageScene extends Scene {
  private texture!: Texture;

  override async load(): Promise<void> {
    this.texture = await this.loader.load(assets.textures.spaceBossRed);
  }

  // #region guide:damage-flash
  override init(): void {
    const player = new Sprite(this.texture).setAnchor(0.5).setPosition(this.app.width / 2, this.app.height / 2);
    const flash = Color.white.clone();
    const recover = this.tweens
      .create(flash, { when: SceneAvailability.Active })
      .to({ r: 255, g: 255, b: 255 }, 0.2)
      .onUpdate(() => player.setTint(flash));

    this.root.addChild(player);
    this.inputs.onStart(Keyboard.Space, () => {
      recover.stop();
      flash.set(255, 80, 80, 1);
      player.setTint(flash);
      recover.play();
    });
  }
  // #endregion guide:damage-flash
}

class PunchScene extends Scene {
  private sprite = new Sprite();
  private overlay = new Sprite();

  private punch(): void {
    // #region guide:tween-punch
    // Scale up and return to the starting scale.
    this.tweens.create(this.sprite.scale).to({ x: 1.4, y: 1.4 }, 0.08).yoyo().repeat(1).easing(Ease.cubicOut).play();

    // Tilt and return to the starting rotation.
    this.tweens.create(this.sprite).to({ rotation: 8 }, 0.06).easing(Ease.cubicOut).yoyo().repeat(1).play();

    // Fade an overlay and notify the renderer on every tint change.
    const tint = Color.white.clone();
    this.overlay.setTint(tint);
    this.tweens
      .create(tint)
      .to({ a: 0 }, 0.3)
      .onUpdate(() => this.overlay.setTint(tint))
      .play();
    // #endregion guide:tween-punch
  }
}

export { DamageScene, PunchScene };
