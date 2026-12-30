import { Color, Scene, type Seconds } from '@codexo/exojs';
import { type Sound } from '@codexo/exojs/audio';
import { Sprite, Text } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

class DialogScene extends Scene {
  private lines: string[] = [];
  private portrait!: Sprite;
  private box!: Text;
  private beep!: Sound;
  private lineIndex = 0;
  private chars = 0;
  private timer = 0;
  private done = false;

  // #region guide:typewriter
  override async load(): Promise<void> {
    const [texture, beep] = await Promise.all([this.loader.load(assets.textures.spaceBossRed), this.loader.load(assets.sounds.uiClick)]);

    this.portrait = new Sprite(texture).setAnchor(0.5).setScale(1.7).setPosition(170, 420);
    this.beep = beep;
  }

  override init(): void {
    this.lines = ['Commander, the anomaly has entered low orbit.', 'All wings hold formation and await my signal.'];

    this.box = new Text('', {
      fillColor: Color.white,
      fontSize: 30,
      maxWidth: 600,
      lineHeight: 1.4,
    });
    this.box.setPosition(270, 360);
    this.root.addChild(this.portrait, this.box);

    this.lineIndex = 0;
    this.chars = 0;
    this.timer = 0;
    this.done = false;
    this.bindAdvance();
  }

  override update(delta: Seconds): void {
    if (this.done) {
      return;
    }

    this.timer += delta;
    const line = this.lines[this.lineIndex];

    const count = Math.floor(this.timer / 0.035);

    if (count === 0) {
      return;
    }

    this.timer -= count * 0.035;
    this.chars = Math.min(this.chars + count, line.length);
    this.box.text = line.slice(0, this.chars);
    this.audio.play(this.beep, { playbackRate: 1.9, volume: 0.14 });

    if (this.chars >= line.length) {
      this.done = true;
    }
  }
  // #endregion guide:typewriter

  private bindAdvance(): void {
    // #region guide:advance-line
    const input = this.app.input;

    const advance = (): void => {
      const line = this.lines[this.lineIndex];

      if (!this.done) {
        // Skip reveal - show full line
        this.chars = line.length;
        this.box.text = line;
        this.done = true;

        return;
      }

      // Advance to next line
      this.lineIndex = (this.lineIndex + 1) % this.lines.length;
      this.chars = 0;
      this.timer = 0;
      this.box.text = '';
      this.done = false;
    };

    input.onPointerTap.add(advance);
    this.track({
      destroy: () => {
        input.onPointerTap.remove(advance);
      },
    });
    // #endregion guide:advance-line
  }
}

export { DialogScene };
