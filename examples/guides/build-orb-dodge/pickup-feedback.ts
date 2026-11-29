// #region guide:pickup-feedback
import { type Scene, SceneAvailability, type Text, type Tween } from '@codexo/exojs';
import { demoAssets } from '@codexo/exojs-demo-assets';

export const loadPickupFeedback = async (scene: Scene): Promise<(label: Text) => void> => {
  const coin = await scene.loader.load(demoAssets.soundCoin);
  let pulse: Tween | undefined;

  return label => {
    scene.audio.play(coin, { volume: 0.35, when: SceneAvailability.Active });
    pulse?.stop();
    label.setScale(1.25);
    pulse = scene.tweens.create(label.scale, { when: SceneAvailability.Active }).to({ x: 1, y: 1 }, 0.16).start();
  };
};
// #endregion guide:pickup-feedback
