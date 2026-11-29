import { type AnimatedSprite, Ease, type ObservableVector, Scene, SceneAvailability, Sprite, type Tween } from '@codexo/exojs';
import { demoAssets } from '@codexo/exojs-demo-assets';

class Level extends Scene {
  private sprite!: Sprite;
  private activeTween: Tween<ObservableVector> | null = null;

  // #region guide:tween-init
  override init(): void {
    this.sprite = new Sprite(demoAssets.spaceShipBlue.source).setAnchor(0.5).setPosition(100, 300);
    this.root.addChild(this.sprite);

    this.activeTween = this.tweens
      .create(this.sprite.position, { when: SceneAvailability.Active })
      .to({ x: 700 }, 1.5)
      .easing(Ease.cubicInOut)
      .play();
  }
  // #endregion guide:tween-init

  private describeCallbacks(): void {
    // #region guide:tween-callbacks
    this.tweens
      .create(this.sprite, { when: SceneAvailability.Active })
      .to({ rotation: 360 }, 2)
      .onStart(() => console.log('started'))
      .onUpdate(t => console.log(`progress: ${t}`))
      .onComplete(() => console.log('finished'))
      .onRepeat(() => console.log('cycled'))
      .repeat(2)
      .play();
    // #endregion guide:tween-callbacks
  }

  // #region guide:tween-interrupt
  retarget(x: number): void {
    this.activeTween?.stop();
    this.activeTween = this.tweens
      .create(this.sprite.position, { when: SceneAvailability.Active })
      .to({ x }, 0.3)
      .easing(Ease.cubicOut)
      .play();
  }
  // #endregion guide:tween-interrupt
}

class AnimationScene extends Scene {
  // #region guide:animated-sprite-scene
  addPlayer(player: AnimatedSprite): void {
    this.animations.add(player, { when: SceneAvailability.Active });
    this.root.addChild(player);
    player.play('walk');
  }
  // #endregion guide:animated-sprite-scene
}

export { AnimationScene, Level };
