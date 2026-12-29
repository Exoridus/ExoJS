import { Scene, SceneNode } from '@codexo/exojs';
import { type Sound, type Voice } from '@codexo/exojs/audio';

class TurretScene extends Scene {
  private voice!: Voice;
  private readonly turret = this.track(new SceneNode());

  // #region guide:follow-orientation
  attachAlarm(voice: Voice): void {
    this.voice = voice;
    this.voice.follow(this.turret);
  }

  override update(): void {
    // The turret has no rotated parent in this example.
    if (this.voice) {
      this.voice.orientation = this.turret.rotation;
    }
  }
  // #endregion guide:follow-orientation
}

class PickupScene extends Scene {
  private pickup!: Sound;
  private readonly player = this.track(new SceneNode());

  override async load(): Promise<void> {
    this.pickup = await this.assets.load({ type: 'sound', source: 'audio/pickup.wav' });
  }

  // #region guide:listener-and-pickup
  override init(): void {
    const listener = this.app.audio.listener;

    const releaseListener = (): void => {
      if (listener.target === this.player) {
        listener.target = null;
      }
    };

    this.onActivate.add(() => {
      listener.target = this.player;
    });
    this.onSuspend.add(releaseListener);
    this.lifecycleSignal.addEventListener('abort', releaseListener, { once: true });
  }

  collect(item: SceneNode): void {
    const world = item.getWorldTransform();
    this.audio.play(this.pickup, { volume: 0.6, position: { x: world.x, y: world.y } });
  }
  // #endregion guide:listener-and-pickup
}

export { PickupScene, TurretScene };
