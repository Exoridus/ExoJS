import { Scene, Time } from '@codexo/exojs';
import { crossFade, type Music, type Voice } from '@codexo/exojs/audio';

class CrossFadeScene extends Scene {
  // #region guide:cross-fade
  async switchTrack(current: Voice, incoming: Music): Promise<Voice> {
    const next = this.audio.play(incoming, { loop: true, volume: 0 });
    await crossFade(current, next, Time.seconds(2));

    return next;
  }
  // #endregion guide:cross-fade
}

export { CrossFadeScene };
