import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { AudioBus, type Sound, type Voice } from '@codexo/exojs/audio';
import { AudioAnalyser } from '@codexo/exojs/audio/dsp';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const instruments = [
  { asset: assets.sounds.impactGlassHeavy, key: Keyboard.One, color: 0x6acfd3 },
  { asset: assets.sounds.impactBellHeavy, key: Keyboard.Two, color: 0xf5bd56 },
  { asset: assets.sounds.impactWoodHeavy, key: Keyboard.Three, color: 0xe37b55 },
];

class PlaySoundScene extends Scene {
  private sounds: Sound[] = [];
  private voices: Voice[] = [];
  private bus!: AudioBus;
  private analyser!: AudioAnalyser;
  private readonly graphics = this.track(new Graphics());
  private readonly label = this.track(new Text('', { fillColor: Color.white, align: 'center' })).setAnchor(0.5);
  private readonly strike = [0, 0, 0];
  private readonly hit = (_: unknown, x: number, y: number): void => {
    const i = Math.round((x - 280) / 360);

    if (i >= 0 && i < 3 && Math.abs(x - 280 - i * 360) < 153 && y > 100 && y < 570) {
      void this.play(i);
    }
  };
  private alive = true;
  private playbackEpoch = 0;
  private failure = '';

  override init(): void {
    this.sounds = instruments.map(pad => this.loader.get(pad.asset));
    this.bus = new AudioBus('sound-pads', { parent: this.app.audio.sound, volume: 0.35 });
    this.app.audio.registerBus(this.bus);
    this.analyser = new AudioAnalyser({ source: this.bus, smoothingTimeConstant: 0 });
    this.app.input.onPointerDown.add(this.hit);
    this.inputs.onTrigger(Keyboard.M, () => {
      this.bus.muted = !this.bus.muted;
    });
    instruments.forEach((pad, index) => this.inputs.onTrigger(pad.key, () => void this.play(index)));
  }

  private async play(index: number): Promise<void> {
    const epoch = this.playbackEpoch;

    try {
      // Sounds played while locked are skipped, and the unlock this gesture starts settles asynchronously.
      await new Promise<void>(resolve => this.app.audio.onUnlock.add(() => resolve()));

      if (!this.alive || epoch !== this.playbackEpoch) {
        return;
      }

      const sound = this.sounds[index]!;

      await sound.loaded;

      if (!this.alive || epoch !== this.playbackEpoch) {
        return;
      }

      if (!sound.ready) {
        this.failure = 'Sound unavailable: media has not loaded';

        return;
      }

      this.voices = this.voices.filter(voice => !voice.ended);
      this.voices.push(this.app.audio.play(sound, { bus: this.bus }));
      this.strike[index] = 1;
      this.failure = '';
    } catch {
      this.failure = 'Sound media failed to load. Try another instrument.';
    }
  }

  private stop(): void {
    this.playbackEpoch++;
    this.voices.forEach(voice => voice.stop());
    this.voices = [];
  }

  override update(dt: Seconds): void {
    for (let i = 0; i < 3; i++) {
      this.strike[i] = Math.max(0, this.strike[i]! - dt * 1.35);
    }
  }

  override draw(context: RenderingContext): void {
    const g = this.graphics.clear();
    instruments.forEach(({ color }, i) => {
      const energy = this.strike[i]!;
      const x = 280 + i * 360 + Math.sin(energy * 18) * energy * 20;
      const y = i === 1 ? 334 : 298;
      g.fillColor = Color.transparent;
      g.lineWidth = 4;
      g.lineColor = new Color(0x9e8d77);
      g.drawLine(280 + i * 360, 0, x, y - 135);
      g.lineColor = new Color(255, 235, 195, energy);

      if (energy > 0) {
        g.drawCircle(x, y, 140 + 48 * (1 - energy));
      }

      g.lineWidth = 0;
      g.fillColor = new Color(color);

      if (i === 0) {
        g.drawPolygon([x, y - 161, x + 117, y - 18, x + 70, y + 114, x - 70, y + 114, x - 117, y - 18]);
        g.fillColor = new Color(214, 255, 255, 0.54);
        g.drawPolygon([x, y - 161, x - 24, y - 18, x - 70, y + 114, x - 117, y - 18]);
      } else if (i === 1) {
        g.drawCircle(x, y + 94, 34);
        g.drawCircle(x, y - 48, 97);
        g.drawPolygon([x - 97, y - 48, x + 97, y - 48, x + 108, y + 57, x + 141, y + 94, x - 141, y + 94, x - 108, y + 57]);
        g.fillColor = new Color(255, 238, 172);
        g.drawEllipse(x - 47, y - 82, 16, 30);
        g.drawRectangle(x - 138, y + 86, 276, 12);
      } else {
        for (let j = -1; j <= 1; j++) {
          const length = 212 - j * 34;
          g.lineWidth = 3;
          g.lineColor = new Color(0x9e8d77);
          g.drawLine(x, y - 135, x + j * 78, y - length / 2 + 24);
          g.lineWidth = 0;
          g.fillColor = new Color(color);
          g.drawRectangle(x + j * 78 - 32, y - length / 2, 64, length);
          g.fillColor = new Color(120, 49, 32);
          g.drawCircle(x + j * 78, y - length / 2 + 24, 7);
        }
      }
    });
    const samples = this.analyser.getWaveformFloat();
    g.lineWidth = 4;
    g.lineColor = new Color(0x95eadb);
    g.moveTo(100, 602);

    for (let i = 0; i < 400; i++) {
      g.lineTo(100 + (1080 * i) / 399, 602 + samples[Math.floor((i * samples.length) / 400)]! * 290);
    }

    context.render(g);
    this.label.text = this.failure || (this.bus.muted ? 'Muted · M' : this.app.audio.locked ? 'Tap to strike   ·   1   2   3' : '');
    this.label.style.fontSize = 32;
    this.label.setPosition(640, 660);
    context.render(this.label);
  }

  override destroy(): void {
    this.alive = false;
    this.stop();
    this.analyser?.destroy();
    this.app.audio.unregisterBus(this.bus);
    this.app.input.onPointerDown.remove(this.hit);
    super.destroy();
  }
}

const app = new Application({
  scenes: { PlaySoundScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(20, 34, 46),
});
await startExample(app, () => app.start(PlaySoundScene));
