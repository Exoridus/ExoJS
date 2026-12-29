import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import {
  AnimatedSprite,
  ColorMatrixFilter,
  Graphics,
  Mesh,
  RetainedContainer as RetainedGroup,
  Sprite,
  Spritesheet,
} from '@codexo/exojs/rendering';
import { Button, Label } from '@codexo/exojs/ui';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const INK = new Color(235, 242, 235);
const MUTED = new Color(155, 176, 171);
const GOLD = new Color(244, 191, 107);
const JADE = new Color(124, 219, 180);
const SURFACE = new Color(28, 48, 47);
const PALETTE = [Color.white, new Color(178, 228, 245), new Color(255, 207, 165)];

interface Adventurer {
  readonly sprite: AnimatedSprite;
  readonly sword: Mesh;
  readonly charm: Graphics;
}

/** Native frame animation, directly owned equipment and three composition contracts. */
class CharacterWorkshop extends Scene {
  private sheet!: Spritesheet;
  private readonly actors: Adventurer[] = [];
  private readonly inherited = new RetainedGroup();
  private readonly composite = new RetainedGroup();
  private readonly rack = new Sprite();
  private readonly mood = new ColorMatrixFilter();
  private readonly readout = new Label('', { fontFamily: 'Arial', fontSize: 14, fillColor: JADE });
  private readonly ownership = new Label('', { fontFamily: 'Arial', fontSize: 14, fillColor: GOLD });
  private elapsed = 0;
  private playing = true;
  private equipped = true;
  private palette = 0;
  private grading = false;
  private faded = true;

  override async load(): Promise<void> {
    const [texture, atlas] = await Promise.all([
      this.loader.load(assets.textures.platformerCharactersImage),
      this.loader.load(assets.atlases.platformerCharacters),
    ]);

    if (this.lifecycleSignal.aborted) {
      return;
    }

    this.sheet = new Spritesheet(texture, atlas);
    this.track({ destroy: () => this.sheet.clear() });
  }

  override init(): void {
    const background = new Graphics();
    background.fillColor = SURFACE;

    for (const x of [32, 450, 868]) {
      background.drawRoundedRectangle(x, 118, 380, 420, 14);
    }

    background.fillColor = new Color(41, 66, 59);

    for (const x of [32, 450, 868]) {
      background.drawRectangle(x, 432, 380, 106);
    }

    background.lineWidth = 1;
    background.lineColor = new Color(59, 83, 73);

    for (let x = 32; x < 1248; x += 22) {
      background.drawLine(x, 432, x - 34, 538);
    }

    background.drawLine(32, 470, 412, 470).drawLine(450, 470, 830, 470).drawLine(868, 470, 1248, 470);
    this.root.addChild(background);

    const hero = this.createActor('green', 221, 464, 1.8);
    hero.sprite.interactive = true;
    hero.sprite.cursor = 'pointer';
    hero.sprite.onPointerTap.add(() => this.swapEquipment());
    this.root.addChild(hero.sprite);

    // The rack is an ordinary sprite too. Moving the same sword exercises
    // reparenting, ownership and inherited visual state without a wrapper node.
    this.rack.setTexture(this.sheet.texture).setTextureFrame(this.sheet.getFrame('character_beige_idle'));
    this.rack
      .setAnchor(0.5, 1)
      .setPosition(351, 488)
      .setScale(0.45)
      .setTint(new Color(119, 148, 139));
    this.root.addChild(this.rack);

    for (const [group, x] of [
      [this.inherited, 450],
      [this.composite, 868],
    ] as const) {
      const rear = this.createActor('purple', 145, 342, 1.55);
      const front = this.createActor('yellow', 215, 342, 1.55);
      rear.sprite.setRotation(4);
      front.sprite.setRotation(-4);
      group.setPosition(x, 118);
      group.addChild(rear.sprite, front.sprite);
      group.mask = this.track(new Rectangle(x + 14, 180, 352, 338));
      this.root.addChild(group);
    }

    this.inherited.alpha = 0.5;
    this.composite.groupOpacity = 0.5;
    this.track(this.mood);

    this.label('FIELD KIT / CHARACTER WORKSHOP', 34, 23, 13, JADE);
    this.label('A character owns its equipment.', 32, 49, 32, INK);
    this.label('Shared animation resources. Explicit transform ownership. Different ways to fade a party.', 34, 91, 14);
    this.label('01 / DIRECT ATTACHMENTS', 52, 141, 13, GOLD);
    this.label('Character → sword → charm', 52, 169, 19, INK);
    this.label('Tap the hero or use Equip / Stow.', 52, 200, 13);
    this.label('02 / INHERITED ALPHA', 470, 141, 13, JADE);
    this.label('Each character fades to 50%.', 470, 169, 19, INK);
    this.label('Overlaps retain extra coverage.', 470, 200, 13);
    this.label('03 / COMPOSED OPACITY', 888, 141, 13, JADE);
    this.label('The completed party fades to 50%.', 888, 169, 18, INK);
    this.label('Overlaps keep their internal occlusion.', 888, 200, 13);
    this.ownership.setPosition(52, 508);
    this.readout.setPosition(34, 678);
    this.ui.addChild(this.ownership, this.readout);
    this.button('Equip / Stow', 32, 566, () => this.swapEquipment());
    this.button('Pause motion', 227, 566, button => {
      this.playing = !this.playing;

      for (const { sprite } of this.actors) {
        if (this.playing) {
          sprite.resume();
        } else {
          sprite.pause();
        }
      }

      button.label = this.playing ? 'Pause motion' : 'Resume motion';
    });
    this.button('Cycle inherited tint', 450, 566, () => {
      const color = PALETTE[++this.palette % PALETTE.length]!;
      this.inherited.modulate = color;
      this.composite.modulate = color;
    });
    this.button('Toggle filter', 645, 566, button => {
      this.grading = !this.grading;
      this.mood.grayscale();
      this.composite.filters = this.grading ? [this.mood] : [];
      button.label = this.grading ? 'Remove filter' : 'Toggle filter';
    });
    this.button('Show opaque', 868, 566, button => {
      this.faded = !this.faded;
      this.inherited.alpha = this.faded ? 0.5 : 1;
      this.composite.groupOpacity = this.faded ? 0.5 : 1;
      button.label = this.faded ? 'Show opaque' : 'Show 50%';
    });
    this.button('Hide equipment', 1063, 566, button => {
      const visible = !hero.sword.visible;

      for (const actor of this.actors) {
        actor.sword.visible = visible;
      }

      button.label = visible ? 'Hide equipment' : 'Show equipment';
    });
    this.label('Tint applies in linear light. Alpha multiplies each draw. Group opacity composites a subtree once.', 34, 632, 15, MUTED);
    this.updateOwnership();
  }

  private createActor(color: string, x: number, y: number, scale: number): Adventurer {
    const frames = ['walk_a', 'walk_b'].map(frame => this.sheet.getFrame(`character_${color}_${frame}`));
    const sprite = new AnimatedSprite(this.sheet.texture, { walk: { frames, fps: 5 } })
      .setAnchor(0.5, 1)
      .setPosition(x, y)
      .setScale(scale)
      .play('walk');
    sprite.name = `${color} adventurer`;
    const sword = new Mesh({
      vertices: new Float32Array([4, -3, 44, -3, 58, 0, 44, 3, 4, 3]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4]),
    }).setTint(new Color(202, 221, 221));
    const hilt = new Graphics();
    hilt.fillColor = GOLD;
    hilt.drawRoundedRectangle(0, -9, 6, 18, 2);
    hilt.fillColor = new Color(118, 76, 52);
    hilt.drawRoundedRectangle(-12, -3, 14, 6, 2);
    sword.setPosition(101, 74);
    const charm = new Graphics();
    charm.fillColor = JADE;
    charm.drawCircle(0, 0, 4);
    charm.setPosition(6, 13);
    charm.alpha = 0.8;
    sword.addChild(hilt, charm);
    sprite.addChild(sword);
    const actor = { sprite, sword, charm };
    this.actors.push(actor);

    return actor;
  }

  private swapEquipment(): void {
    const hero = this.actors[0]!;
    this.equipped = !this.equipped;
    (this.equipped ? hero.sprite : this.rack).addChild(hero.sword);
    hero.sword.setPosition(this.equipped ? 101 : 94, 74);
    hero.sword.setScale(this.equipped ? 1 : 2);
    this.updateOwnership();
  }

  private updateOwnership(): void {
    this.ownership.text = this.equipped ? 'Sword owner: green adventurer' : 'Sword owner: equipment keeper';
  }

  private label(value: string, x: number, y: number, size = 14, color = MUTED): void {
    this.ui.addChild(new Label(value, { fontFamily: 'Arial', fontSize: size, fillColor: color }).setPosition(x, y));
  }

  private button(label: string, x: number, y: number, action: (button: Button) => void): void {
    const button = new Button({
      label,
      width: 185,
      height: 40,
      fontSize: 13,
      color: SURFACE,
      hoverColor: new Color(49, 78, 70),
      pressedColor: new Color(61, 93, 79),
      textColor: INK,
      cornerRadius: 6,
    }).setPosition(x, y);
    button.onClick.add(() => action(button));
    this.ui.addChild(button);
  }

  override update(delta: Seconds): void {
    if (this.playing) {
      this.elapsed += delta;
    }

    for (const [index, actor] of this.actors.entries()) {
      actor.sword.rotation = -26 + Math.sin(this.elapsed * 2.4 + index * 0.6) * 18;
      actor.charm.rotation = this.elapsed * 70;
      actor.charm.scale.set(1 + Math.sin(this.elapsed * 4 + index) * 0.15);
    }

    this.readout.text = `${this.actors.length} animated characters  /  ${this.equipped ? 'equipped' : 'stowed'}  /  ${this.playing ? 'playing' : 'paused'}  /  native clipping and retained groups`;
  }
}

const app = new Application({
  scenes: { CharacterWorkshop },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(15, 32, 31),
});

await startExample(app, () => app.start(CharacterWorkshop));
