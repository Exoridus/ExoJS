// #region guide:pickup-feedback
import { type Scene, SceneAvailability } from '@codexo/exojs';
import { type TweenRun } from '@codexo/exojs/animation';
import { type Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

export const loadPickupFeedback = async (scene: Scene): Promise<(label: Text) => void> => {
  const coin = await scene.loader.load(assets.sounds.coin);
  let pulse: TweenRun | undefined;

  return label => {
    scene.audio.play(coin, { volume: 0.35, when: SceneAvailability.Active });
    pulse?.cancel();
    label.setScale(1.25);
    pulse = scene.tweens.create(label.scale, { when: SceneAvailability.Active }).to({ x: 1, y: 1 }, 0.16).start();
  };
};
// #endregion guide:pickup-feedback
