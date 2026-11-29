import { crossFade, type Music, Scene, Time, type Voice } from '@codexo/exojs';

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
