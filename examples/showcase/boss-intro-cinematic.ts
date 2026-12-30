import { Application, Color, FixedResolutionCanvasSizing, Scene, SceneState, Time } from '@codexo/exojs';
import { type Music, type Pausable, type Seekable, type Voice } from '@codexo/exojs/audio';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Sprite, Text, View } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample, unitsPerCssPixel } from '@examples/runtime';

const titleText = 'VOID EMPEROR';

class BossIntroCinematicScene extends Scene {
  private view!: View;
  private bg!: Graphics;
  private bars!: Graphics;
  private barSize!: { v: number };
  private title!: Text;
  private titleState!: { count: number };
  private boss!: Sprite;
  private escorts: Sprite[] = [];
  private music!: Music;
  private musicVoice!: Voice & Seekable & Pausable;
  private finished = false;
  private started = false;
  private tapPrompt!: Text;
  private width = 0;
  private height = 0;
  private readonly sequenceTweens: Array<{ stop(): void }> = [];

  override async load(): Promise<void> {
    // Await the only asynchronous resource before init allocates scene objects.
    this.music = await this.loader.load(assets.music.actionSynthRock);
  }

  override init(): void {
    const app = this.app;
    const { width, height } = app;
    this.width = width;
    this.height = height;

    // Start the camera left of the boss so the push-in sweeps across to it.
    this.view = this.track(new View(width * 0.42, height / 2, width, height));
    this.bg = this.track(new Graphics());
    this.bg.fillColor = new Color(9, 15, 30);
    this.bg.drawRectangle(-width * 0.25, 0, width * 1.5, height);

    for (let i = 0; i < 120; i++) {
      this.bg.fillColor = new Color(170, 195, 230, 0.3 + (i % 4) * 0.15);
      this.bg.drawCircle(((i * 137) % (width * 1.5)) - width * 0.25, (i * 193) % height, 1 + (i % 2));
    }

    this.bars = this.track(new Graphics());
    this.barSize = { v: 0 };
    this.title = this.track(new Text('', { fillColor: Color.white, fontSize: 56, fontWeight: 'bold' }));
    this.title.setPosition(width * 0.12, height * 0.2);
    this.titleState = { count: 0 };
    this.boss = this.track(new Sprite(this.loader.get(assets.textures.spaceBossRed)))
      .setAnchor(0.5)
      .setScale(0.4)
      .setPosition(width * 0.62, height / 2);
    this.escorts = [-1, 1].map(side =>
      this.track(new Sprite(this.loader.get(assets.textures.spaceEnemyRed)))
        .setAnchor(0.5)
        .setScale(0.8)
        .setPosition(width * 0.78, height / 2 + side * 135),
    );

    // Shown while the browser still blocks audio (`app.audio.locked`); the
    // first click or keypress unlocks it and the sting + cinematic start.
    this.tapPrompt = this.track(new Text('', { fillColor: Color.white, fontSize: 16, align: 'center' })).setAnchor(0.5, 1);

    // Core defers playback until the AudioContext unlocks on the first
    // gesture; start the cinematic in lockstep with the sting on unlock.
    this.musicVoice = this.audio.play(this.music, { loop: true, volume: 0.15 });
    app.audio.onUnlock.add(this.playSequence);
    this.onActivate.add(() => {
      if (!this.started) {
        this.playSequence();
      }
    });

    this.inputs.onStart(Keyboard.R, () => this.replay());
    app.input.onPointerDown.add(this.replay);
  }

  private readonly replay = (): void => {
    const app = this.app;

    if (this.state !== SceneState.Active || app.audio.locked) {
      return;
    }

    // Restart the sting from the top so the reveal beat lines up again.
    this.musicVoice.seek(0);
    this.musicVoice.volume = 0.15;

    if (this.musicVoice.paused) {
      this.musicVoice.resume();
    }

    this.playSequence();
  };

  private readonly playSequence = (): void => {
    if (this.state !== SceneState.Active || this.app.audio.locked) {
      return;
    }

    this.started = true;
    const { width, height } = this;

    for (const tween of this.sequenceTweens) {
      tween.stop();
    }

    this.sequenceTweens.length = 0;
    this.view.reset(width * 0.42, height / 2, width, height);
    this.view.clearShake();
    this.barSize.v = 0;
    this.titleState.count = 0;
    this.title.text = '';
    this.finished = false;
    this.boss.setScale(0.4);

    // Letterbox bars slam in.
    this.sequenceTweens.push(this.tweens.create(this.barSize).to({ v: 84 }, 0.6).play());
    // Slow camera push-in toward the boss.
    this.sequenceTweens.push(
      this.tweens
        .create(this.view.center)
        .to({ x: width * 0.55, y: height / 2 }, 2)
        .play(),
    );
    // The boss looms larger as the camera arrives.
    this.sequenceTweens.push(this.tweens.create(this.boss.scale).to({ x: 2.1, y: 2.1 }, 1.8).delay(1.1).play());
    // Typewriter title reveal - its onStart IS the reveal beat: punch a shake.
    this.sequenceTweens.push(
      this.tweens
        .create(this.titleState)
        .to({ count: titleText.length }, 1)
        .delay(1.6)
        .onStart(() => {
          this.view.shake(18, Time.seconds(0.52), { frequency: 24, decay: true });
        })
        .onUpdate(() => {
          this.title.text = titleText.slice(0, this.titleState.count | 0);
        })
        .onComplete(() => {
          this.finished = true;
        })
        .play(),
    );
    // Music swells up under the reveal.
    this.sequenceTweens.push(this.tweens.create(this.musicVoice).to({ volume: 0.45 }, 2).play());
  };

  override draw(context: RenderingContext): void {
    const app = this.app;
    const { width, height } = this;

    context.render(this.bg, { view: this.view });

    for (const escort of this.escorts) {
      context.render(escort, { view: this.view });
    }

    context.render(this.boss, { view: this.view });
    context.render(this.title, { view: context.screenView });
    this.bars.clear();
    this.bars.fillColor = Color.black;
    this.bars.drawRectangle(0, 0, width, this.barSize.v);
    this.bars.drawRectangle(0, height - this.barSize.v, width, this.barSize.v);
    context.render(this.bars, { view: context.screenView });

    // The replay hint appears only once the sequence has played out, so it
    // never competes with the cinematic itself.
    if (app.audio.locked || this.finished) {
      const k = unitsPerCssPixel(app, app.canvas as HTMLCanvasElement);
      const maxWidth = width / k - 32;
      this.tapPrompt.text = app.audio.locked ? 'Tap or press a key to start' : 'Tap or press R to replay';

      if (this.tapPrompt.layout.maxWidth !== maxWidth) {
        this.tapPrompt.layout = { maxWidth };
      }

      this.tapPrompt.setScale(k).setPosition(width / 2, height - 16 * k);
      context.render(this.tapPrompt, { view: context.screenView });
    }
  }

  override destroy(): void {
    this.app.audio.onUnlock.remove(this.playSequence);
    this.app.input.onPointerDown.remove(this.replay);
  }
}

const app = new Application({
  scenes: { BossIntroCinematicScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(16, 16, 24),
});

await startExample(app, () => app.start(BossIntroCinematicScene));
