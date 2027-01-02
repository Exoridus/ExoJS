import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, Time } from '@codexo/exojs';
import { crossFade, type Music, type Voice } from '@codexo/exojs/audio';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { choice, type ChoiceSpec, type DemoPanel, demoPanel } from '@examples/runtime';

const PEAK = 0.4;
const COLOR_A = new Color(120, 200, 255);
const COLOR_B = new Color(255, 160, 120);

const METER_W = 120;
const METER_H = 320;

class CrossfadeTracksScene extends Scene {
  private trackA!: Music;
  private trackB!: Music;
  private trackAVoice!: Voice;
  private trackBVoice!: Voice;
  private mix = 0;
  private fadeFrom = 0;
  private fadeTo = 0;
  private fadeElapsed = 2;
  private readonly fadeDuration = 2;
  private graphics!: Graphics;
  private labelA!: Text;
  private labelB!: Text;
  private tapPrompt!: Text;
  // The mixer keeps its split at the center when the controls open.
  private meterAX = 0;
  private meterBX = 0;
  private meterBaseY = 0;
  private panel!: DemoPanel<{ track: ChoiceSpec<'Track A' | 'Track B'> }>;

  override async load(): Promise<void> {
    const app = this.app;
    const { width } = app;

    // Spread the two meters across the wide canvas: each sits a third of the
    // way in from its side, centred on the meter width.
    this.meterAX = width * 0.33 - METER_W / 2;
    this.meterBX = width * 0.67 - METER_W / 2;

    // Music is a non-leaf resource kind (no seamless placeholder), so each
    // track is loaded directly through `{ type: 'music', source }` and awaited. Both
    // tracks loop; the crossfade only swaps which one is audible.
    [this.trackA, this.trackB] = await Promise.all([
      this.loader.load(assets.music.lofiRhodes),
      this.loader.load(assets.music.atmosphericSynth),
    ]);

    this.graphics = new Graphics();
    this.labelA = new Text('', { fillColor: Color.white, align: 'center' }).setAnchor(0.5);
    this.labelB = new Text('', { fillColor: Color.white, align: 'center' }).setAnchor(0.5);
    this.tapPrompt = new Text('Tap a side to start audio', { fillColor: Color.white, align: 'center' }).setAnchor(0.5);

    // Core defers playback until the AudioContext unlocks on the first
    // gesture, then starts automatically - start both loops (B silent) so
    // crossFade only has to ramp gains rather than start playback mid-fade.
    this.trackAVoice = app.audio.play(this.trackA, { loop: true, volume: PEAK });
    this.trackBVoice = app.audio.play(this.trackB, { loop: true, volume: 0 });

    this.track(
      this.app.input.onPointerTap.subscribe(pointer => {
        if (pointer.y >= this.labelA.y && pointer.y <= this.meterBaseY) {
          this.panel.set('track', pointer.x < width / 2 ? 'Track A' : 'Track B');
        }
      }),
    );
    this.panel = demoPanel({
      scene: this,
      layout: 'bar',
      controls: { track: choice('Track', ['Track A', 'Track B']) },
      onChange: (_key, value) => this.selectTrack(value === 'Track B' ? 1 : 0),
    });
  }

  private selectTrack(target: 0 | 1): void {
    if (target === this.fadeTo) {
      return;
    }

    if (this.app.audio.locked) {
      this.panel.set('track', this.fadeTo === 1 ? 'Track B' : 'Track A');

      return;
    }

    // A new choice mid-fade restarts from the current mix; crossFade ramps the
    // voice gains from where they are, so the meter and the audio stay together.
    this.fadeFrom = this.mix;
    this.fadeTo = target;
    this.fadeElapsed = 0;

    if (target === 1) {
      void crossFade(this.trackAVoice, this.trackBVoice, Time.seconds(this.fadeDuration), { toVolume: PEAK, stopAfter: false });
    } else {
      void crossFade(this.trackBVoice, this.trackAVoice, Time.seconds(this.fadeDuration), { toVolume: PEAK, stopAfter: false });
    }
  }

  override update(delta: Seconds): void {
    if (this.fadeElapsed >= this.fadeDuration) {
      return;
    }

    this.fadeElapsed = Math.min(this.fadeDuration, this.fadeElapsed + delta);
    this.mix = this.fadeFrom + (this.fadeTo - this.fadeFrom) * (this.fadeElapsed / this.fadeDuration);
  }

  private drawMeter(x: number, level: number, active: boolean, color: Color): void {
    const height = Math.max(0, Math.min(METER_H, this.meterBaseY - this.labelA.y - 44));
    const baseY = this.meterBaseY;
    const width = METER_W;

    // Background trough.
    this.graphics.fillColor = new Color(45, 45, 45);
    this.graphics.drawRectangle(x, baseY - height, width, height);

    // Filled level (volume 0..PEAK mapped to full height). The inactive
    // track dims to ~45% so the active one reads as the bright one.
    const fill = Math.max(0, Math.min(1, level / PEAK));
    const lit = active ? color : new Color(color.r * 0.45, color.g * 0.45, color.b * 0.45);
    this.graphics.fillColor = lit;
    this.graphics.drawRectangle(x, baseY - height * fill, width, height * fill);

    // Active-track marker bar above the meter.
    if (active) {
      this.graphics.fillColor = new Color(255, 255, 255);
      this.graphics.drawRectangle(x, baseY - height - 12, width, 5);
    }
  }

  override draw(context: RenderingContext): void {
    const app = this.app;
    const { scale, contentHeight, topWidth, width } = this.panel.fit(app, app.canvas as HTMLCanvasElement);
    const labelY = Math.max((topWidth < width ? 56 : 16) * scale, contentHeight * scale * 0.18);
    const fontSize = Math.min(42, 13 * scale);
    this.labelA.style.fontSize = fontSize;
    this.labelB.style.fontSize = fontSize;
    this.labelA.setPosition(this.meterAX + METER_W / 2, labelY);
    this.labelB.setPosition(this.meterBX + METER_W / 2, labelY);
    this.tapPrompt.style.fontSize = fontSize;
    this.tapPrompt.setPosition(app.width / 2, (contentHeight - 13) * scale);
    this.meterBaseY = (contentHeight - (app.audio.locked ? 28 : 10)) * scale;
    this.graphics.clear();

    const aLevel = PEAK * (1 - this.mix);
    const bLevel = PEAK * this.mix;
    const aActive = aLevel >= bLevel;

    this.drawMeter(this.meterAX, aLevel, aActive, COLOR_A);
    this.drawMeter(this.meterBX, bLevel, !aActive, COLOR_B);

    this.labelA.text = `Track A  ${Math.round((aLevel / PEAK) * 100)}%`;
    this.labelB.text = `Track B  ${Math.round((bLevel / PEAK) * 100)}%`;

    context.render(this.graphics);
    context.render(this.labelA);
    context.render(this.labelB);

    if (app.audio.locked) {
      context.render(this.tapPrompt);
    }
  }

  override destroy(): void {
    this.trackAVoice?.stop();
    this.trackBVoice?.stop();
    this.panel?.dispose();
    this.graphics?.destroy();
    this.labelA?.destroy();
    this.labelB?.destroy();
    this.tapPrompt?.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { CrossfadeTracksScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(CrossfadeTracksScene);
