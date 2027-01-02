import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { type InputBinding, Keyboard } from '@codexo/exojs/input';
import { Sprite } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { mountControls } from '@examples/runtime';

const keyName = (channel: number): string => Keyboard[channel as Keyboard] ?? `Channel ${channel}`;

class KeyboardScene extends Scene {
  private ship!: Sprite;
  private up!: InputBinding;
  private down!: InputBinding;
  private left!: InputBinding;
  private right!: InputBinding;
  private hud!: ReturnType<typeof mountControls>;
  private held = '';
  private readonly onKeyDown = (channel: number): void => console.log(`KeyDown: ${keyName(channel)}`);

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.ship = new Sprite(assets.textures.spaceShipBlue.source)
      .setAnchor(0.5)
      .setScale(1.5)
      .setPosition(width / 2, height / 2);
    this.root.addChild(new Sprite(assets.textures.spaceStars.source).setScale(5), this.ship);

    // Per-frame polling source: one binding per direction, each listening to
    // both the WASD key and the matching arrow key. We keep the references
    // and read their live state in update() rather than mutating flags.
    this.up = this.inputs.onActive([Keyboard.W, Keyboard.Up]);
    this.down = this.inputs.onActive([Keyboard.S, Keyboard.Down]);
    this.left = this.inputs.onActive([Keyboard.A, Keyboard.Left]);
    this.right = this.inputs.onActive([Keyboard.D, Keyboard.Right]);

    // On-event source: a discrete tap that snaps the ship back to centre.
    this.inputs.onStart(Keyboard.Escape, () => {
      this.ship.setPosition(width / 2, height / 2);
      console.info('Action: Recentre');
    });

    app.input.onKeyDown.add(this.onKeyDown);
    this.hud = mountControls({ status: 'WASD or arrows to fly' });
  }

  override update(delta: Seconds): void {
    const app = this.app;
    const { width, height } = app;
    const speed = 280 * delta;
    const moveX = (this.right.active ? 1 : 0) - (this.left.active ? 1 : 0);
    const moveY = (this.down.active ? 1 : 0) - (this.up.active ? 1 : 0);

    const step = speed / Math.max(1, Math.hypot(moveX, moveY));
    const halfWidth = this.ship.width / 2;
    const halfHeight = this.ship.height / 2;
    this.ship.setPosition(
      Math.max(halfWidth, Math.min(width - halfWidth, this.ship.position.x + moveX * step)),
      Math.max(halfHeight, Math.min(height - halfHeight, this.ship.position.y + moveY * step)),
    );

    const held = [this.up.active && 'Up', this.down.active && 'Down', this.left.active && 'Left', this.right.active && 'Right'].filter(
      Boolean,
    );

    const label = held.length ? held.join(' + ') : '';

    if (label !== this.held) {
      this.held = label;
      this.hud.setStatus(label ? `Held: ${label}` : 'WASD or arrows to fly');
      console.log(`Held: ${label || 'none'}`);
    }
  }

  override destroy(): void {
    this.app.input.onKeyDown.remove(this.onKeyDown);
    this.hud.dispose();
    super.destroy();
  }
}

const app = new Application({
  scenes: { KeyboardScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(10, 12, 20),
});

await app.start(KeyboardScene);
