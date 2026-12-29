import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type PointLike } from '@codexo/exojs/math';
import {
  Camera2D,
  Container,
  Graphics,
  type RenderingContext,
  RenderTexture,
  RetainedContainer,
  Sprite,
  type Texture,
  View,
} from '@codexo/exojs/rendering';
import { Button, Label, Panel } from '@codexo/exojs/ui';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const WIDTH = 1280;
const HEIGHT = 720;
const INK = new Color(232, 244, 250);
const MUTED = new Color(139, 163, 183);
const ACCENT = new Color(111, 226, 214);
const LINE = new Color(48, 69, 89);
const SPACE = new Color(7, 15, 28);
const NAMES = ['Kestrel', 'Nomad', 'Meridian'];
const ROLES = ['Reconnaissance / SC-01', 'Long-range escort / EC-02', 'Survey vessel / SV-03'];
const COLORS = [new Color(112, 218, 241), new Color(247, 185, 116), new Color(185, 174, 245)];

interface Craft {
  sprite: Sprite;
  destination: PointLike | null;
}

/** One scene update drives a shared fleet. Every View only presents it. */
class OrbitalSurveyScene extends Scene {
  private readonly world = new Container();
  private readonly previewRoot = new Container();
  private readonly borders = new Graphics();
  private readonly marker = new Graphics();
  private readonly fleet: Craft[] = [];
  private readonly views: View[] = [];
  private readonly captions: Label[] = [];
  private readonly textures: Texture[] = [];
  private meteor!: Texture;
  private exhaust!: Texture;
  private previewShip!: Sprite;
  private previewView!: View;
  private previewName!: Label;
  private previewRole!: Label;
  private previewStatus!: Label;
  private simulationStatus!: Label;
  private inputStatus!: Label;
  private pauseButton!: Button;
  private spinButton!: Button;
  private selected = 0;
  private viewCount = 4;
  private flying = true;
  private spinning = false;
  private elapsed = 0;
  private hudElapsed = 0;
  private simulationSteps = 0;
  private previewCaptures = 0;
  private previewReuses = 0;

  override async load(): Promise<void> {
    const loaded = await Promise.all([
      this.loader.load(assets.textures.spaceShipBlue),
      this.loader.load(assets.textures.spaceEnemyRed),
      this.loader.load(assets.textures.spaceBossRed),
      this.loader.load(assets.textures.spaceMeteorBrown),
      this.loader.load(assets.textures.spaceLaserBlue),
    ]);
    this.textures.push(loaded[0], loaded[1], loaded[2]);
    this.meteor = loaded[3];
    this.exhaust = loaded[4];
  }

  override init(): void {
    // Both roots belong to the scene for lifecycle and asset-scope propagation.
    // draw() explicitly chooses how each root is presented.
    this.root.addChild(this.world);
    this.root.addChild(this.previewRoot);
    this.createWorld();

    for (let index = 0; index < 3; index++) {
      const angle = (index * Math.PI * 2) / 3;
      const ship = new Sprite(this.textures[index]!)
        .setAnchor(0.5)
        .setPosition(Math.cos(angle) * 410, Math.sin(angle) * 225)
        .setScale(0.65);
      // A renderable owns its attachment directly; no structural wrapper.
      ship.addChild(new Sprite(this.exhaust).setAnchor(0.5, 0).setPosition(0, 30).setScale(0.55, 1.3));
      this.world.addChild(ship);
      this.fleet.push({ sprite: ship, destination: null });
    }

    this.marker.lineColor = ACCENT;
    this.marker.lineWidth = 2;
    this.marker.drawCircle(0, 0, 20);
    this.marker.drawLine(-28, 0, -12, 0);
    this.marker.drawLine(12, 0, 28, 0);
    this.marker.drawLine(0, -28, 0, -12);
    this.marker.drawLine(0, 12, 0, 28);
    this.marker.visible = false;
    this.world.addChild(this.marker);

    for (let index = 0; index < 4; index++) {
      const camera = this.track(new Camera2D({ size: { width: 720, height: 394 } }));

      if (index < 3) {
        camera.setCenter(this.fleet[index]!.sprite.x, this.fleet[index]!.sprite.y).follow(this.fleet[index]!.sprite, { lerp: 0.12 });
      } else {
        camera.resize(1600, 875);
      }

      // The third camera proves that input is mapped through the camera basis.
      if (index === 2) {
        camera.setRotation(12);
      }

      this.views.push(this.track(new View({ root: this.world, camera })));
    }

    this.createPreview();
    this.createUI();
    this.layoutViews(4);
    this.track(
      this.app.input.onPointerTap.subscribe((_pointer, x, y) => {
        if (x >= 940 && x < 1236 && y >= 168 && y < 392) {
          const point = this.previewView.uvToWorld((x - 940) / 296, (y - 168) / 224);
          this.previewShip.rotation += 45;
          this.inputStatus.text = `Hangar UV -> local ${point.x.toFixed(0)}, ${point.y.toFixed(0)} | rotated 45 degrees`;

          return;
        }

        for (let index = 0; index < this.viewCount; index++) {
          const view = this.views[index]!;

          if (!view.containsScreenPoint(x, y, WIDTH, HEIGHT)) {
            continue;
          }

          const point = view.screenToWorld(x, y, WIDTH, HEIGHT);
          this.selectCraft(index < 3 ? index : this.selected);
          this.fleet[this.selected]!.destination = point;
          this.marker.setPosition(point.x, point.y);
          this.marker.visible = true;
          this.inputStatus.text = `View ${index + 1} -> world ${point.x.toFixed(0)}, ${point.y.toFixed(0)} | ${NAMES[this.selected]} waypoint`;
          break;
        }
      }),
    );
  }

  private createWorld(): void {
    const environment = new RetainedContainer();
    const sky = new Graphics();
    sky.fillColor = SPACE;
    sky.drawRectangle(-1800, -1400, 3600, 2800);
    // Fixed arithmetic seed makes the environment reproducible in captures.
    let seed = 0x2309;

    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

      return seed / 0x100000000;
    };

    for (let index = 0; index < 360; index++) {
      const bright = index % 7 === 0;
      sky.fillColor = bright ? new Color(171, 200, 220) : new Color(49, 73, 99);
      sky.drawCircle(random() * 3400 - 1700, random() * 2600 - 1300, bright ? 1.6 : 1);
    }

    sky.fillColor = new Color(16, 40, 58);
    sky.drawCircle(-150, 40, 108);
    sky.fillColor = new Color(24, 58, 74);
    sky.drawCircle(-164, 24, 86);
    sky.fillColor = new Color(29, 66, 81);
    sky.drawCircle(-184, 4, 57);
    sky.lineWidth = 1.5;
    sky.lineColor = new Color(32, 54, 72);
    sky.drawCircle(-150, 40, 148);
    sky.drawCircle(-150, 40, 186);
    environment.addChild(sky);

    for (let index = 0; index < 96; index++) {
      const angle = random() * Math.PI * 2;
      const radius = 540 + random() * 350;
      const meteor = new Sprite(this.meteor)
        .setAnchor(0.5)
        .setPosition(Math.cos(angle) * radius, Math.sin(angle) * radius * 0.6)
        .setScale(0.22 + random() * 0.6)
        .setRotation(random() * 360);
      environment.addChild(meteor);
    }

    this.world.addChild(environment);
  }

  private createPreview(): void {
    const background = new Graphics();
    background.fillColor = new Color(9, 24, 38);
    background.drawRectangle(-148, -112, 296, 224);
    background.lineWidth = 1;
    background.lineColor = new Color(27, 55, 71);
    background.drawCircle(0, 0, 84);
    background.drawCircle(0, 0, 66);
    background.drawLine(-132, 0, 132, 0);
    background.drawLine(0, -98, 0, 98);
    this.previewRoot.addChild(background);
    this.previewShip = new Sprite(this.textures[0]!).setAnchor(0.5).setScale(1.7);
    this.previewRoot.addChild(this.previewShip);

    // The target has twice the displayed resolution; camera world units stay
    // independent of it. A view borrows all three resources.
    const target = this.track(new RenderTexture(592, 448));
    const camera = this.track(new Camera2D({ size: { width: 296, height: 224 } }));
    this.previewView = this.track(new View({ root: this.previewRoot, camera, target, clear: SPACE, updateMode: 'on-demand' }));
  }

  private label(text: string, x: number, y: number, size = 14, color = MUTED, weight: '400' | '600' | '700' = '400'): Label {
    const label = new Label(text, { fontFamily: 'Arial', fontSize: size, fontWeight: weight, fillColor: color }).setPosition(x, y);
    this.ui.addChild(label);

    return label;
  }

  private button(text: string, x: number, y: number, width: number, action: () => void): Button {
    const button = new Button({
      label: text,
      width,
      height: 36,
      fontSize: 13,
      color: new Color(25, 45, 62),
      hoverColor: new Color(38, 67, 83),
      pressedColor: new Color(47, 88, 98),
      textColor: INK,
      cornerRadius: 6,
    }).setPosition(x, y);
    button.onClick.add(action);
    this.ui.addChild(button);

    return button;
  }

  private createUI(): void {
    this.label('ORBITAL / SURVEY', 24, 22, 30, INK, '700');
    this.label('SECTOR 07    /    FLEET COMMAND', 26, 66, 12, ACCENT, '600');
    this.button('2 views', 648, 32, 104, () => this.layoutViews(2));
    this.button('4 views', 764, 32, 104, () => this.layoutViews(4));
    this.pauseButton = this.button('Pause flight', 880, 32, 126, () => {
      this.flying = !this.flying;
      this.pauseButton.label = this.flying ? 'Pause flight' : 'Resume flight';
    });
    this.label('NATIVE 2D', 1124, 44, 13, ACCENT, '600');

    this.ui.addChild(new Panel({ width: 336, height: 530, color: new Color(14, 29, 43), cornerRadius: 10 }).setPosition(920, 106));
    this.label('HANGAR PREVIEW', 940, 126, 12, ACCENT, '600');
    this.ui.addChild(new Sprite(this.previewView.target!).setPosition(940, 168).setScale(0.5));
    this.previewName = this.label('', 940, 414, 26, INK, '600');
    this.previewRole = this.label('', 941, 449, 13, MUTED);
    this.button('Next craft', 940, 484, 136, () => this.selectCraft((this.selected + 1) % this.fleet.length));
    this.spinButton = this.button('Rotate preview', 1088, 484, 148, () => {
      this.spinning = !this.spinning;
      this.spinButton.label = this.spinning ? 'Hold preview' : 'Rotate preview';
    });
    this.previewStatus = this.label('', 940, 546, 13, ACCENT);
    this.label('592 x 448 target / reused while still', 940, 574, 12);
    this.label('Tap the preview to turn the craft.', 940, 602, 12);
    this.selectCraft(0);

    const titles = ['01  /  KESTREL', '02  /  NOMAD', '03  /  MERIDIAN - 12 DEG', '04  /  TACTICAL'];

    for (let index = 0; index < 4; index++) {
      this.captions.push(this.label(titles[index]!, 0, 0, 12, index < 3 ? COLORS[index] : ACCENT, '600'));
    }

    this.ui.addChild(this.borders);
    this.simulationStatus = this.label('', 24, 658, 13, INK);
    this.inputStatus = this.label('Tap any world view to send its craft to that world position.', 24, 688, 12);
  }

  private layoutViews(count: number): void {
    this.viewCount = count;
    this.borders.clear();
    this.borders.lineColor = LINE;
    this.borders.lineWidth = 1;
    this.borders.drawLine(24, 92, 1256, 92);

    for (let index = 0; index < 4; index++) {
      const shown = index < count;
      this.captions[index]!.visible = shown;

      if (!shown) {
        continue;
      }

      const x = 24 + (index % 2) * 440;
      const y = 128 + Math.floor(index / 2) * 276;
      const width = 424;
      const height = count === 2 ? 508 : 232;
      this.views[index]!.setViewport(x / WIDTH, y / HEIGHT, width / WIDTH, height / HEIGHT);
      this.views[index]!.camera.resize(index === 3 ? 1600 : 720, ((index === 3 ? 1600 : 720) * height) / width);
      this.captions[index]!.setPosition(x, y - 22);
      this.borders.drawLine(x - 1, y - 1, x + width + 1, y - 1);
      this.borders.drawLine(x - 1, y + height + 1, x + width + 1, y + height + 1);
      this.borders.drawLine(x - 1, y - 1, x - 1, y + height + 1);
      this.borders.drawLine(x + width + 1, y - 1, x + width + 1, y + height + 1);
    }
  }

  private selectCraft(index: number): void {
    this.selected = index;
    this.previewShip.texture = this.textures[index]!;
    this.previewShip.rotation = 0;
    this.previewName.text = NAMES[index]!;
    this.previewRole.text = ROLES[index]!;
  }

  override update(delta: Seconds): void {
    if (this.flying) {
      this.elapsed += delta;
      this.simulationSteps++;

      for (let index = 0; index < this.fleet.length; index++) {
        const craft = this.fleet[index]!;
        const angle = this.elapsed * 0.18 + (index * Math.PI * 2) / 3;
        const x = craft.destination?.x ?? Math.cos(angle) * 410;
        const y = craft.destination?.y ?? Math.sin(angle) * 225;
        const dx = x - craft.sprite.x;
        const dy = y - craft.sprite.y;
        const distance = Math.hypot(dx, dy);
        const step = Math.min(distance, 155 * delta);

        if (distance > 0.01) {
          craft.sprite.position.set(craft.sprite.x + (dx / distance) * step, craft.sprite.y + (dy / distance) * step);
          craft.sprite.rotation = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
        }

        if (distance < 3) {
          craft.destination = null;
        }
      }
    }

    if (this.spinning) {
      this.previewShip.rotation += 35 * delta;
    }

    this.hudElapsed += delta;

    if (this.hudElapsed >= 0.25) {
      this.hudElapsed = 0;
      this.simulationStatus.text = `${this.viewCount} cameras / one shared world    |    ${this.simulationSteps} simulation steps    |    ${this.flying ? 'FLIGHT ACTIVE' : 'FLIGHT HELD'}`;
      this.previewStatus.text = `${this.previewCaptures} captures / ${this.previewReuses} frames reused`;
    }
  }

  override draw(context: RenderingContext): void {
    // No updates or animation advancement here: four presentations see one step.
    for (let index = 0; index < this.viewCount; index++) {
      context.renderView(this.views[index]!);
    }

    if (context.renderView(this.previewView)) {
      this.previewCaptures++;
    } else {
      this.previewReuses++;
    }
    // Scene.ui is composited once by the native scene runtime after this hook.
  }
}

const app = new Application({
  scenes: { OrbitalSurveyScene },
  canvas: { width: WIDTH, height: HEIGHT, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(8, 17, 29),
});

await startExample(app, () => app.start(OrbitalSurveyScene));
