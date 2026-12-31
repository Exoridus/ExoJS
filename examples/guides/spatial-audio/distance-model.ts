import { Scene } from '@codexo/exojs';
import { Sound } from '@codexo/exojs/audio';

class AmbientScene extends Scene {
  public configure(audioBuffer: AudioBuffer): void {
    // #region guide:distance-model
    const ambient = new Sound(audioBuffer);
    const voice = this.app.audio.play(ambient, {
      loop: true,
      position: { x: 0, y: 0 },
      distanceModel: 'exponential',
      refDistance: 100, // pixels - full volume within this radius
      maxDistance: 800, // pixels - silence beyond this (linear only)
      rolloffFactor: 1.5, // steepness multiplier (all models)
    });
    // #endregion guide:distance-model
  }
}

export { AmbientScene };
