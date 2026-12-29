import { Scene, SceneAvailability } from '@codexo/exojs';
import { AudioOutputClock, Sound, type Voice } from '@codexo/exojs/audio';
import { Keyboard } from '@codexo/exojs/input';
import { Button } from '@codexo/exojs/ui';

// #region guide:scheduled-sound
class ScheduledCueScene extends Scene {
  override init(): void {
    const clock = new AudioOutputClock();
    const unlock = this.app.audio.onUnlock;
    const voices: Voice[] = [];
    let cue: Sound | null = null;

    const stop = (): void => {
      unlock.remove(schedule);

      for (const voice of voices) {
        voice.stop();
      }

      voices.length = 0;
    };

    const schedule = (): void => {
      stop();
      const context = clock.context;

      if (cue === null) {
        // A ready decoded cue, generated once after the unlock gesture.
        const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 0.04), context.sampleRate);
        const samples = buffer.getChannelData(0);

        for (let frame = 0; frame < samples.length; frame++) {
          const seconds = frame / context.sampleRate;
          samples[frame] = Math.sin(2 * Math.PI * 880 * seconds) * 0.2 * (1 - frame / samples.length);
        }

        cue = this.track(new Sound(buffer));
      }

      const startAt = context.currentTime + 0.1;

      for (let beat = 0; beat < 3; beat++) {
        voices.push(
          this.audio.play(cue, {
            startAt: startAt + beat * 0.5,
            late: 'skip',
            when: SceneAvailability.Active,
          }),
        );
      }
    };

    const request = (): void => {
      unlock.add(schedule);
    };

    const cancelPending = (): void => {
      unlock.remove(schedule);
    };

    this.onSuspend.add(cancelPending);
    this.onPause.add(cancelPending);
    this.lifecycleSignal.addEventListener('abort', cancelPending, { once: true });
    this.inputs.onStart(Keyboard.Space, request);
    this.inputs.onStart(Keyboard.Escape, stop);

    const button = new Button({ label: 'Schedule three cues', width: 240 });
    button.anchorIn(this.ui, 'center');
    button.onClick.add(request);
    this.ui.addChild(button);
  }
}
// #endregion guide:scheduled-sound

export { ScheduledCueScene };
