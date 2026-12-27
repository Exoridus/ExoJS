import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type Sound } from '@codexo/exojs/audio';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

const POOL_SIZE = 12;
const FIRE_INTERVAL = 0.04;

class SoundPoolScene extends Scene {
  private readonly onPointerDown = (): void => {
    this.firing = true;
  };
  private readonly onPointerUp = (): void => {
    this.firing = false;
  };
  private sound!: Sound;
  private graphics!: Graphics;
  private label!: Text;
  private readout!: Text;
  private tapPrompt!: Text;
  private firing = false;
  private timer = 0;
  // End-times (seconds, scene clock) of the voices we have started, mirroring
  // the engine's pool: at most POOL_SIZE play concurrently and the oldest is
  // evicted when a new one arrives at capacity (FIFO).
  private voices: number[] = [];
  private clock = 0;
  private evictions = 0;
  private lastDetune = 0;

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    // impactHeavy is long enough (~0.5 s) that rapid fire actually overlaps -
    // a short click ends before the next shot and the pool never fills.
    this.sound = this.loader.get(assets.sounds.impactHeavy);
    this.sound.poolSize = POOL_SIZE;

    this.graphics = new Graphics();
    this.label = new Text('Hold Space, a mouse button or a finger to fire faster than voices finish', {
      fillColor: Color.white,
      fontSize: 22,
      align: 'center',
    })
      .setAnchor(0.5, 0.5)
      .setPosition(width / 2, height * 0.22);
    this.readout = new Text('', { fillColor: Color.white, fontSize: 20, align: 'center' })
      .setAnchor(0.5, 0.5)
      .setPosition(width / 2, height * 0.32);

    // Shown while the browser still blocks audio (`app.audio.locked`); the
    // first click or keypress unlocks it. Holding Space becomes audible once
    // a pointer gesture has unlocked the AudioContext.
    this.tapPrompt = new Text('Click or press any key to start audio', { fillColor: Color.white, fontSize: 22, align: 'center' })
      .setAnchor(0.5, 0.5)
      .setPosition(width / 2, height - 48);

    this.inputs.onActive(Keyboard.Space, () => {
      this.firing = true;
    });
    this.inputs.onStop(Keyboard.Space, () => {
      this.firing = false;
    });
    // Holding a pointer or a finger fires as well, so touch devices can fill the pool.
    this.app.input.onPointerDown.add(this.onPointerDown);
    this.app.input.onPointerUp.add(this.onPointerUp);
  }

  private spawnVoice(): void {
    const app = this.app;
    // Retire any voices that have finished naturally.
    this.voices = this.voices.filter(end => end > this.clock);

    // At capacity the engine evicts the oldest source; mirror that here.
    if (this.voices.length >= POOL_SIZE) {
      this.voices.shift();
      this.evictions += 1;
    }

    // Small random pitch per shot keeps the barrage from sounding robotic.
    const playbackRate = 0.85 + Math.random() * 0.3;
    this.lastDetune = 1200 * Math.log2(playbackRate);
    this.voices.push(this.clock + this.sound.duration / playbackRate);
    // Up to POOL_SIZE impacts overlap, so each one is quiet on its own.
    app.audio.play(this.sound, { playbackRate, volume: 0.3 });
  }

  override update(delta: Seconds): void {
    const app = this.app;
    this.clock += delta;
    // Drop voices that have ended this frame so the meter reads truthfully.
    this.voices = this.voices.filter(end => end > this.clock);

    // A Sound played before the AudioContext unlocks on the first gesture
    // is a no-op, so skip firing while audio is still locked.
    if (!this.firing || app.audio.locked) {
      return;
    }

    this.timer += delta;

    while (this.timer >= FIRE_INTERVAL) {
      this.timer -= FIRE_INTERVAL;
      this.spawnVoice();
    }
  }

  override draw(context: RenderingContext): void {
    const app = this.app;
    this.graphics.clear();

    const active = this.voices.length;

    // Pool capacity meter: one cell per slot, lit while occupied.
    const cols = 6;
    const cell = 70;
    const gap = 12;
    const totalW = cols * cell + (cols - 1) * gap;
    const startX = (app.width - totalW) / 2;
    const startY = app.height * 0.42;

    for (let i = 0; i < POOL_SIZE; i++) {
      const col = i % cols;
      const rowI = Math.floor(i / cols);
      const x = startX + col * (cell + gap);
      const y = startY + rowI * (cell + gap);

      if (i < active) {
        this.graphics.fillColor = new Color(130, 255, 170);
      } else {
        this.graphics.fillColor = new Color(50, 55, 60);
      }

      this.graphics.drawRectangle(x, y, cell, cell);
    }

    this.readout.text = `Voices ${active} / ${POOL_SIZE}  ·  evicted ${this.evictions}  ·  last pitch ${this.lastDetune >= 0 ? '+' : ''}${this.lastDetune.toFixed(0)} cents`;

    context.render(this.graphics);
    context.render(this.label);
    context.render(this.readout);

    if (app.audio.locked) {
      context.render(this.tapPrompt);
    }
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.onPointerDown);
    this.app.input.onPointerUp.remove(this.onPointerUp);
    this.graphics?.destroy();
    this.label?.destroy();
    this.readout?.destroy();
    this.tapPrompt?.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { SoundPoolScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(SoundPoolScene);
