import { Application, Color, FixedResolutionCanvasSizing, Scene, Time } from '@codexo/exojs';
import { type Music, type Voice } from '@codexo/exojs/audio';
import { AudioAnalyser } from '@codexo/exojs/audio/dsp';
import { type RenderingContext, Sprite, Text, View } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { mountControls } from '@examples/runtime';

class LowBandCameraShakeScene extends Scene {
  private music!: Music;
  private musicVoice!: Voice;
  private analyser!: AudioAnalyser;
  private view!: View;
  private sprite!: Sprite;
  private hud!: ReturnType<typeof mountControls>;
  private tapPrompt!: Text;

  override async load(): Promise<void> {
    const app = this.app;
    const { width, height } = app;

    // Music is a non-leaf resource kind (no seamless placeholder), so it
    // is loaded directly through `{ type: 'music', source }` and awaited rather
    // than fetched synchronously via `get()`.
    this.music = await this.loader.load(assets.music.glitchMachine);
    this.analyser = new AudioAnalyser({ fftSize: 1024, source: app.audio.music });
    this.view = new View(width / 2, height / 2, width, height);
    this.sprite = new Sprite(this.loader.get(assets.textures.ship))
      .setAnchor(0.5)
      .setScale(3)
      .setPosition(width / 2, height / 2);

    this.hud = mountControls({
      title: 'Low Band Camera Shake',
      controls: [{ keys: 'Audio', action: 'low-band energy → shake' }],
      status: 'Listening…',
      hint: 'Shake amplitude tracks bass energy only — in silence the camera is perfectly still.',
    });

    // Shown while the browser still blocks audio (`app.audio.locked`); the
    // first click or keypress unlocks it and the queued music starts.
    this.tapPrompt = new Text('Click or press any key to start the music', { fillColor: Color.white, fontSize: 22, align: 'center' })
      .setAnchor(0.5, 0.5)
      .setPosition(width / 2, height - 64);

    // Core defers playback until the AudioContext unlocks on the first
    // gesture, then starts automatically - play() returns the Voice now.
    this.musicVoice = app.audio.play(this.music, { loop: true, volume: 0.2 });
  }

  override update(): void {
    const low = this.analyser.getBandEnergy(20, 180);

    // No constant floor: amplitude is purely low-band energy, so a quiet
    // passage produces zero shake. A small deadzone keeps faint noise still.
    const amplitude = low > 0.04 ? low * 28 : 0;
    this.view.shake(amplitude, Time.seconds(0.09), { decay: true, frequency: 22 });

    if (this.musicVoice) {
      this.hud.setStatus(`bass ${(low * 100) | 0}%`);
    }
  }

  override draw(context: RenderingContext): void {
    const app = this.app;
    context.render(this.sprite, { view: this.view });

    if (app.audio.locked) {
      context.render(this.tapPrompt, { view: context.screenView });
    }
  }
}

const app = new Application({
  scenes: { LowBandCameraShakeScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(22, 24, 34),
});

await app.start(LowBandCameraShakeScene);
