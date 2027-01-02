import {
  Application,
  Color,
  CrossFadeSceneTransition,
  FadeSceneTransition,
  ResponsiveCanvasSizing,
  Scene,
  type SceneTransition,
  type Seconds,
  SlideSceneTransition,
  Time,
} from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';
import { Keyboard } from '@codexo/exojs/input';
import { Container, Graphics, Text } from '@codexo/exojs/rendering';
import { drawLandscape } from '@examples/gallery-transitions';
import { GallerySceneTransition } from '@examples/gallery-transitions';
import { startExample, unitsPerCssPixel } from '@examples/runtime';

const transitions: ReadonlyArray<{ label: string; transition: SceneTransition }> = [
  {
    label: 'Fade through black',
    transition: new FadeSceneTransition({ duration: Time.seconds(0.4) }),
  },
  {
    label: 'Crossfade',
    transition: new CrossFadeSceneTransition({ duration: Time.seconds(0.9) }),
  },
  {
    label: 'Slide / push',
    transition: new SlideSceneTransition({ direction: 'left', mode: 'push', duration: Time.seconds(0.4), easing: Ease.cubicInOut }),
  },
  {
    label: 'Slide / cover',
    transition: new SlideSceneTransition({ direction: 'left', mode: 'cover', duration: Time.seconds(0.4), easing: Ease.cubicInOut }),
  },
  {
    label: 'Slide / reveal',
    transition: new SlideSceneTransition({ direction: 'right', mode: 'reveal', duration: Time.seconds(0.4), easing: Ease.cubicInOut }),
  },
  { label: 'Mask / iris', transition: new GallerySceneTransition('iris') },
  {
    label: 'Shader / dissolve',
    transition: new GallerySceneTransition('dissolve'),
  },
  {
    label: 'Snapshot / drift',
    transition: new GallerySceneTransition('snapshot'),
  },
];

let selected = 0;
let playing = false;
let failure = '';

class GalleryScene extends Scene {
  protected observatory = false;
  private readonly art = new Container();
  private readonly sky = new Graphics();
  private readonly movingLight = new Graphics();
  private readonly background = new Graphics();
  private location!: Text;
  private clock!: Text;
  private time = 0;

  override init(): void {
    const accent = this.observatory ? new Color(255, 195, 118) : new Color(123, 232, 210);
    this.background.fillColor = this.observatory ? new Color(30, 24, 49) : new Color(12, 35, 47);
    this.background.drawRectangle(0, 0, 1, 1);
    this.root.addChild(this.background, this.art);
    this.art.addChild(this.sky, this.movingLight);
    drawLandscape(this.sky, this.observatory, accent);
    this.movingLight.fillColor = accent;
    this.movingLight.drawCircle(0, 0, 6);
    this.movingLight.fillColor = new Color(accent.r, accent.g, accent.b, 0.15);
    this.movingLight.drawCircle(0, 0, 17);

    this.background.interactive = true;
    this.background.onPointerTap.add(() => this.play());
    this.inputs.onTrigger(Keyboard.Space, () => this.play());
    this.location = new Text(this.observatory ? 'AMBER OBSERVATORY' : 'MINT HARBOR', { fillColor: accent, fontWeight: 'bold' });
    this.clock = new Text('', { fillColor: new Color(174, 188, 198) });
    this.root.addChild(this.location, this.clock);
    this.layout();
  }

  private play(): void {
    if (playing) {
      return;
    }

    playing = true;
    failure = '';
    void this.app.scenes
      .change(this.observatory ? HarborScene : ObservatoryScene, { transition: transitions[selected]!.transition })
      .then(() => {
        selected = (selected + 1) % transitions.length;
      })
      .catch(() => {
        failure = 'Could not change scene. Click to retry.';
      })
      .finally(() => {
        playing = false;
      });
  }

  private layout(): void {
    const app = this.app;
    const canvas = app.canvas as HTMLCanvasElement;
    const scale = unitsPerCssPixel(app, canvas);
    const width = app.width / scale;
    const height = app.height / scale;
    this.background.setScale(app.width, app.height);
    this.location.style.fontSize = 15 * scale;
    this.location.setPosition(16 * scale, 16 * scale);
    this.clock.style.fontSize = 13 * scale;
    this.clock.setPosition(16 * scale, (height - 32) * scale);
    const artHeight = Math.max(60, height - 100);
    this.art.setScale(Math.min((width - 24) / 720, artHeight / 380) * scale);
    this.art.setPosition(app.width / 2, app.height / 2);
  }

  override update(delta: Seconds): void {
    this.time += delta;
    this.layout();
    this.clock.text = failure || `${playing ? 'Playing' : 'Next'}: ${transitions[selected]!.label}`;
    this.movingLight.setPosition(
      this.observatory ? Math.cos(this.time * 0.8) * 185 : Math.sin(this.time * 0.7) * 220,
      this.observatory ? Math.sin(this.time * 0.8) * 65 - 100 : 146,
    );
  }
}

class HarborScene extends GalleryScene {}
class ObservatoryScene extends GalleryScene {
  protected override observatory = true;
}

const app = new Application({
  scenes: { HarborScene, ObservatoryScene },
  canvas: { width: 960, height: 640, mount: document.body, sizing: new ResponsiveCanvasSizing({ minAspect: 0.65 }) },
  clearColor: new Color(12, 35, 47),
});
await startExample(app, () => app.start(HarborScene));
