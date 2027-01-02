import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Assets } from '@codexo/exojs/assets';
import { ActionMap, GamepadAxis, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Container, type RenderingContext, Sprite, Text } from '@codexo/exojs/rendering';
import { spaceCharge, spaceHazard, spaceShipBlue, spaceStars } from '@codexo/exojs-assets/textures';

// #region guide:constants
const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
const PLAYER_RADIUS = 34;
const PLAYER_SPEED = 260;
const ORB_RADIUS = 26;
const SPAWN_INTERVAL = 0.9;
const ORB_SPEED_MIN = 80;
const ORB_SPEED_MAX = 200;
// #endregion guide:constants

interface OrbData {
  sprite: Sprite;
  vx: number;
  vy: number;
  danger: boolean;
}

class PlayScene extends Scene {
  private world!: Container;
  private player!: Sprite;
  private orbs: OrbData[] = [];
  private px = CANVAS_WIDTH / 2;
  private py = CANVAS_HEIGHT / 2;
  private target?: { x: number; y: number };
  private readonly actions = new ActionMap({
    move: new VectorAction([
      {
        up: [Keyboard.W, Keyboard.Up],
        down: [Keyboard.S, Keyboard.Down],
        left: [Keyboard.A, Keyboard.Left],
        right: [Keyboard.D, Keyboard.Right],
      },
      { x: GamepadAxis.LeftStickX, y: GamepadAxis.LeftStickY },
    ]),
  });
  private score = 0;
  private elapsed = 0;
  private spawnTimer = 0;
  private scoreText!: Text;
  private timeText!: Text;

  // #region guide:play-init
  private readonly art = Assets.from({ ship: spaceShipBlue, pickup: spaceCharge, hazard: spaceHazard, stars: spaceStars });

  override async load(): Promise<void> {
    await this.loader.load(this.art);
  }

  override init(): void {
    this.inputs.attach(this.actions);
    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        this.target = { x, y };
      }),
    );

    this.world = new Container();
    const sky = new Sprite(this.art.stars).setScale(5);
    this.player = new Sprite(this.art.ship).setAnchor(0.5).setScale(0.75).setPosition(this.px, this.py);
    this.world.addChild(sky, this.player);

    // Give the player a safe first catch before the random spawns begin.
    this.addOrb(930, 360, -110, 0, false);
    this.addOrb(275, 175, 85, 40, false);
    this.addOrb(960, 550, -125, -20, true);
    this.addOrb(330, 570, 45, -105, true);

    this.scoreText = this.track(new Text('Score: 0', { fillColor: Color.white, fontSize: 46 }));
    this.scoreText.setPosition(16, 14);

    this.timeText = this.track(new Text('0.0 s', { fillColor: Color.white, fontSize: 46 }));
    this.timeText.setAnchor(1, 0).setPosition(CANVAS_WIDTH - 20, 14);
  }

  // #endregion guide:play-init
  // #region guide:spawn-orb
  private addOrb(x: number, y: number, vx: number, vy: number, danger: boolean): void {
    const sprite = new Sprite(danger ? this.art.hazard : this.art.pickup).setAnchor(0.5).setScale(1.5).setPosition(x, y);
    this.world.addChild(sprite);
    this.orbs.push({ sprite, vx, vy, danger });
  }

  private spawnOrb(): void {
    const horizontal = Math.random() < 0.5;
    const edge = Math.random() < 0.5 ? 0 : 1;
    const x = horizontal ? Math.random() * CANVAS_WIDTH : edge * (CANVAS_WIDTH + 2 * ORB_RADIUS) - ORB_RADIUS;
    const y = horizontal ? edge * (CANVAS_HEIGHT + 2 * ORB_RADIUS) - ORB_RADIUS : Math.random() * CANVAS_HEIGHT;
    const dx = (0.2 + 0.6 * Math.random()) * CANVAS_WIDTH - x;
    const dy = (0.2 + 0.6 * Math.random()) * CANVAS_HEIGHT - y;
    const speed = ORB_SPEED_MIN + Math.random() * (ORB_SPEED_MAX - ORB_SPEED_MIN);
    const scale = speed / Math.hypot(dx, dy);

    this.addOrb(x, y, dx * scale, dy * scale, Math.random() < 0.4);
  }

  // #endregion guide:spawn-orb
  // #region guide:play-update
  override update(delta: Seconds): void {
    const app = this.app;
    this.elapsed += delta;
    this.spawnTimer += delta;

    if (this.spawnTimer >= SPAWN_INTERVAL) {
      this.spawnTimer -= SPAWN_INTERVAL;
      this.spawnOrb();
    }

    let { x, y } = this.actions.move.value;

    if (x || y) {
      this.target = undefined;
    } else if (this.target) {
      const dx = this.target.x - this.px;
      const dy = this.target.y - this.py;
      const length = Math.max(Math.hypot(dx, dy), PLAYER_SPEED * delta, 1);
      x = dx / length;
      y = dy / length;
    }

    const mag = Math.max(1, Math.hypot(x, y));

    if (x !== 0 || y !== 0) {
      this.px += (x / mag) * PLAYER_SPEED * delta;
      this.py += (y / mag) * PLAYER_SPEED * delta;
    }

    this.px = Math.max(PLAYER_RADIUS, Math.min(CANVAS_WIDTH - PLAYER_RADIUS, this.px));
    this.py = Math.max(PLAYER_RADIUS, Math.min(CANVAS_HEIGHT - PLAYER_RADIUS, this.py));
    this.player.setPosition(this.px, this.py);

    // #region guide:collision-loop
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const { sprite, vx, vy, danger } = this.orbs[i]!;
      sprite.move(vx * delta, vy * delta);
      const hit = Math.hypot(sprite.x - this.px, sprite.y - this.py) < PLAYER_RADIUS + ORB_RADIUS;

      if (hit && danger) {
        void app.scenes.change(GameOverScene, { data: { score: this.score, time: this.elapsed } });

        return;
      }

      if (hit) {
        this.scoreText.text = `Score: ${++this.score}`;
      }

      const outside =
        sprite.x < -ORB_RADIUS || sprite.x > CANVAS_WIDTH + ORB_RADIUS || sprite.y < -ORB_RADIUS || sprite.y > CANVAS_HEIGHT + ORB_RADIUS;

      if (hit || outside) {
        this.orbs.splice(i, 1);
        sprite.destroy();
      }
    }

    this.timeText.text = `${this.elapsed.toFixed(1)} s`;
    // #endregion guide:collision-loop
  }

  // #endregion guide:play-update
  // #region guide:play-draw
  override draw(context: RenderingContext): void {
    context.render(this.world);
    context.render(this.scoreText);
    context.render(this.timeText);
  }

  // #endregion guide:play-draw
  // #region guide:play-destroy
  override destroy(): void {
    this.orbs.length = 0;
    this.world?.destroy();
    super.destroy();
  }
  // #endregion guide:play-destroy
}

// #region guide:game-over-scene
interface GameOverData {
  score: number;
  time: number;
}

class GameOverScene extends Scene<GameOverData> {
  private title!: Text;
  private stats!: Text;
  private hint!: Text;

  override init(data: Readonly<GameOverData>): void {
    const app = this.app;
    this.title = new Text('GAME OVER', {
      align: 'center',
      fillColor: new Color(255, 80, 80),
      fontSize: 78,
      fontWeight: 'bold',
    });
    this.title.setAnchor(0.5);
    this.title.setPosition(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 - 100);

    this.stats = new Text(`Score: ${data.score}   Time: ${data.time.toFixed(1)} s`, {
      align: 'center',
      fillColor: Color.white,
      fontSize: 44,
    });
    this.stats.setAnchor(0.5);
    this.stats.setPosition(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2);

    this.hint = new Text('Tap, Space or R to restart', {
      align: 'center',
      fillColor: new Color(160, 160, 160),
      fontSize: 46,
    });
    this.hint.setAnchor(0.5);
    this.hint.setPosition(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 + 100);

    this.track(this.title);
    this.track(this.stats);
    this.track(this.hint);

    const restart = (): void => {
      void app.scenes.change(PlayScene);
    };

    this.track(app.input.onPointerTap.subscribe(restart));
    this.inputs.onTrigger(Keyboard.Space, restart);
    this.inputs.onTrigger(Keyboard.R, restart);
  }

  override draw(context: RenderingContext): void {
    context.render(this.title);
    context.render(this.stats);
    context.render(this.hint);
  }
}
// #endregion guide:game-over-scene

// #region guide:application-setup
const app = new Application({
  scenes: { PlayScene, GameOverScene },
  canvas: {
    width: CANVAS_WIDTH,
    height: CANVAS_HEIGHT,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: new Color(10, 14, 26),
});
// #endregion guide:application-setup

await app.start(PlayScene);
