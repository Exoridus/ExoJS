import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { type Sprite, Spritesheet, type SpritesheetData } from '@codexo/exojs/rendering';
import { Button, Dropdown, Label, Panel, ProgressBar, Slider, Stack, Toggle } from '@codexo/exojs/ui';
import { assets } from '@codexo/exojs-assets';
import { mountControls, siteUITheme, startExample } from '@examples/runtime';

type Theme = 'lime' | 'cyan' | 'violet';
interface Settings {
  size: number;
  motion: boolean;
  theme: Theme;
}
const STORAGE_KEY = 'exojs-playground-settings';
const defaults: Settings = { size: 1, motion: true, theme: 'lime' };
const themeColors: Record<Theme, Color> = {
  lime: new Color(136, 233, 126),
  cyan: new Color(101, 210, 210),
  violet: new Color(186, 126, 255),
};

const loadSettings = (): Settings => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Settings>;

    return {
      size: typeof saved.size === 'number' && Number.isFinite(saved.size) ? Math.max(0.5, Math.min(1.5, saved.size)) : defaults.size,
      motion: typeof saved.motion === 'boolean' ? saved.motion : defaults.motion,
      theme: saved.theme === 'cyan' || saved.theme === 'violet' ? saved.theme : defaults.theme,
    };
  } catch {
    return { ...defaults };
  }
};

class SettingsMenuScene extends Scene {
  private settings = loadSettings();
  private preview!: Sprite;
  private size!: Slider;
  private motion!: Toggle;
  private theme!: Dropdown<Theme>;
  private panel!: Panel;
  private hud!: Label;
  private meter!: ProgressBar;
  private caption!: ReturnType<typeof mountControls>;
  private sheetData!: SpritesheetData;
  private angle = 0;
  private score = 0;
  private health = 1;
  private scoreButton!: Button;
  private damageButton!: Button;

  override async load(): Promise<void> {
    await this.loader.load(assets.textures.platformerCharactersImage);
    this.sheetData = await this.loader.load(assets.atlases.platformerCharacters);
  }

  override init(): void {
    this.ui.theme = siteUITheme();
    this.preview = new Spritesheet(this.loader.get(assets.textures.platformerCharactersImage), this.sheetData).getFrameSprite(
      'character_purple_front',
    );
    this.preview.setAnchor(0.5);
    this.addChild(this.preview);
    this.caption = mountControls({
      theme: 'site',
    });
    this.panel = new Panel({ width: 252, height: 194, color: new Color(25, 31, 36), cornerRadius: 8 });
    const stack = new Stack({ direction: 'column', spacing: 5, padding: 12 });
    stack.addItem(new Label('Preview size', { fontSize: 14, fillColor: Color.white }));
    this.size = new Slider({ width: 224, height: 32, min: 0.5, max: 1.5, step: 0.1, value: this.settings.size });
    stack.addItem(this.size);
    this.motion = new Toggle({ label: 'Animate preview', height: 32, checked: this.settings.motion, textStyle: { fontSize: 14 } });
    stack.addItem(this.motion);
    this.theme = new Dropdown<Theme>({
      width: 224,
      height: 32,
      textStyle: { fontSize: 14 },
      items: [
        { label: 'Lime', value: 'lime' },
        { label: 'Cyan', value: 'cyan' },
        { label: 'Violet', value: 'violet' },
      ],
      selectedIndex: ['lime', 'cyan', 'violet'].indexOf(this.settings.theme),
    });
    stack.addItem(this.theme);
    const reset = new Button({ label: 'Reset settings', width: 224, height: 32, fontSize: 14 });
    stack.addItem(reset);
    this.panel.addChild(stack);
    this.ui.addChild(this.panel);
    this.hud = new Label('Score: 0', { fontSize: 14, fillColor: Color.white });
    this.meter = new ProgressBar({ width: 120, height: 12, value: 1 });
    this.ui.addChild(this.hud, this.meter);
    this.scoreButton = new Button({ label: '+10 score', width: 120, height: 32, fontSize: 14 });
    this.damageButton = new Button({ label: 'Take damage', width: 120, height: 32, fontSize: 14 });
    this.scoreButton.onClick.add(() => {
      this.score += 10;
      this.hud.text = `Score: ${this.score}`;
    });
    this.damageButton.onClick.add(() => {
      this.health = Math.max(0, this.health - 0.2);
      this.meter.value = this.health;
    });
    this.ui.addChild(this.scoreButton, this.damageButton);
    this.inputs.onTrigger(Keyboard.Tab);
    this.size.onChange.add(value => {
      this.settings.size = value;
      this.apply();
    });
    this.motion.onChange.add(value => {
      this.settings.motion = value;
      this.apply();
    });
    this.theme.onChange.add(value => {
      this.settings.theme = value;
      this.apply();
    });
    reset.onClick.add(() => {
      this.size.value = defaults.size;
      this.motion.checked = defaults.motion;
      this.theme.selectedIndex = 0;
      this.settings = { ...defaults };
      this.angle = 0;
      this.score = 0;
      this.health = 1;
      this.hud.text = 'Score: 0';
      this.meter.value = 1;
      this.apply();
    });
    this.apply();
  }

  private apply(): void {
    this.preview.setTint(themeColors[this.settings.theme]);

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
      this.caption.setStatus(`${this.settings.motion ? 'Animating' : 'Motion off'} | size ${this.settings.size.toFixed(1)} | saved`);
    } catch {
      this.caption.setStatus('Storage unavailable; controls still work for this visit.');
    }
  }

  override update(delta: Seconds): void {
    if (this.settings.motion) {
      this.angle += delta * 35;
    }

    const fit = this.caption.fit(this.app, this.app.canvas as HTMLCanvasElement);
    const scale = Math.max(0.1, Math.min(1, fit.width / 420, fit.contentHeight / 208));
    const width = fit.width / scale;
    const top = (fit.height - fit.contentHeight) / scale;
    const k = fit.scale * scale;
    this.ui.uiScale = k;
    this.panel.setPosition(12, top);
    this.hud.setPosition(width - 142, top + 4);
    this.meter.setPosition(width - 142, top + 28);
    this.scoreButton.setPosition(width - 142, top + 48);
    this.damageButton.setPosition(width - 142, top + 86);
    this.preview.setPosition((width - 84) * k, (top + (fit.compact ? 164 : fit.contentHeight * 0.57)) * k);
    this.preview.setScale(this.settings.size * (fit.compact ? 0.4 : 1) * k);
    this.preview.setRotation(this.angle);
  }

  override destroy(): void {
    this.caption?.dispose();
    super.destroy();
  }
}
const app = new Application({
  scenes: { SettingsMenuScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(11, 16, 20),
});
await startExample(app, () => app.start(SettingsMenuScene));
