import {
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Scene,
  type Seconds,
  type SequenceContext,
  type SequenceGenerator,
  type SequenceHandle,
  Sequencer,
  Time,
} from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Spline2D, Vector } from '@codexo/exojs/math';
import {
  CameraAutoFrame,
  CameraBounds,
  CameraController,
  CameraDamping,
  CameraDeadZone,
  CameraLookAhead,
  CameraRig,
  CameraTargets,
  CameraZoomLimits,
  Graphics,
  type RenderingContext,
  Text,
  View,
} from '@codexo/exojs/rendering';
import { startExample } from '@examples/runtime';

const width = 960;
const height = 540;
const worldWidth = 2200;
const worldHeight = 1000;

const marker = (x: number, y: number, radius: number, color: Color): Graphics => {
  const node = new Graphics();

  node.fillColor = color;
  node.drawCircle(0, 0, radius);

  return node.setPosition(x, y);
};

class CameraRigDirectorScene extends Scene {
  private readonly view = new View(530, 495, width, height);
  private readonly camera = new CameraController(this.view);
  private readonly sequencer = new Sequencer();
  private readonly terrain = new Graphics();
  private readonly rail = new Graphics();
  private readonly player = marker(530, 495, 26, new Color(111, 231, 175));
  private readonly scout = marker(880, 540, 24, new Color(114, 196, 255));
  private readonly boss = marker(1660, 510, 74, new Color(255, 149, 106));
  private readonly switches = this.track(new Graphics());
  private readonly names = ['Follow', 'Group', 'Boss', 'Sequence', 'Rail'].map((name, index) =>
    this.track(
      new Text(name, { fontSize: 29, fillColor: Color.white, align: 'center' })
        .setAnchor(0.5)
        .setPosition(((index + 0.5) * width) / 5, height - 45),
    ),
  );
  private readonly hud = new Text('', { fillColor: Color.white, fontSize: 19 });
  private readonly move = new ActionMap({
    axis: new VectorAction([
      {
        up: [Keyboard.W, Keyboard.Up],
        down: [Keyboard.S, Keyboard.Down],
        left: [Keyboard.A, Keyboard.Left],
        right: [Keyboard.D, Keyboard.Right],
      },
    ]),
  });
  private readonly worldBounds = new CameraBounds({ x: 0, y: 0, width: worldWidth, height: worldHeight });
  // #region guide:player-rig
  private readonly playerRig = new CameraRig({
    target: this.player,
    state: { zoom: 1, rotation: 0 },
    behaviors: [
      new CameraLookAhead(Time.seconds(0.15), 80),
      new CameraDeadZone(150, 100),
      new CameraDamping(Time.seconds(0.18)),
      this.worldBounds,
    ],
  });
  // #endregion guide:player-rig
  private readonly groupRig = new CameraRig({
    target: CameraTargets.group([{ target: this.player, weight: 2 }, { target: this.scout }]),
    state: { rotation: 0 },
    behaviors: [new CameraAutoFrame(100, 1.25), new CameraZoomLimits(0.4, 1.25), new CameraDamping(Time.seconds(0.24)), this.worldBounds],
  });
  private readonly bossRig = new CameraRig({
    target: this.boss,
    state: { zoom: 1.35, rotation: -8 },
    behaviors: [this.worldBounds],
  });
  private sequence: SequenceHandle | undefined;
  private elapsed = 0;

  public override init(): void {
    this.track(this.view);
    this.track(this.hud);
    this.terrain.fillColor = new Color(26, 37, 56);
    this.terrain.drawRectangle(0, 0, worldWidth, worldHeight);
    this.terrain.lineWidth = 2;
    this.terrain.lineColor = new Color(52, 70, 96);

    for (let x = 0; x < worldWidth; x += 100) {
      this.terrain.drawLine(x, 0, x, worldHeight);
    }

    for (let y = 0; y < worldHeight; y += 100) {
      this.terrain.drawLine(0, y, worldWidth, y);
    }

    this.root.addChild(this.terrain);
    this.root.addChild(this.rail);
    this.root.addChild(this.boss);
    this.root.addChild(this.scout);
    this.root.addChild(this.player);
    this.systems.add(this.sequencer);
    this.systems.add(this.camera);
    this.inputs.attach(this.move);

    this.switches.fillColor = new Color(12, 21, 32, 0.94);
    this.names.forEach((_, index) => this.switches.drawRectangle((index * width) / 5 + 2, height - 90, width / 5 - 4, 90));
    const views = [
      () => this.cutToPlayer(),
      () => {
        this.sequence?.cancel();
        this.status('Weighted group: player counts twice as much as scout');
        this.camera.setRig(this.groupRig, { duration: 1.2, easing: Ease.cubicInOut });
      },
      () => {
        this.sequence?.cancel();
        this.status('Boss cut');
        this.camera.setRig(this.bossRig);
      },
      () => {
        this.sequence?.cancel();
        this.sequence = this.sequencer.play(context => this.bossBeat(context));
      },
      () => this.rideRail(),
    ];

    const select = (index: number): void => {
      views[index]();
    };

    [Keyboard.One, Keyboard.Two, Keyboard.Three, Keyboard.Four, Keyboard.Five].forEach((key, index) =>
      this.inputs.onTrigger(key, () => select(index)),
    );
    this.track(
      this.app.input.onPointerTap.subscribe(pointer => {
        if (pointer.y >= height - 90) {
          select(Math.min(4, Math.max(0, Math.floor((pointer.x * 5) / width))));
        }
      }),
    );
    this.cutToPlayer();
  }

  public override update(delta: Seconds): void {
    this.elapsed += delta;
    const { x, y } = this.move.axis.value;

    this.player.setPosition(
      Math.min(worldWidth - 80, Math.max(80, this.player.x + x * delta * 390)),
      Math.min(worldHeight - 80, Math.max(80, this.player.y + y * delta * 390)),
    );
    this.scout.setPosition(1050 + Math.cos(this.elapsed * 1.5) * 230, 480 + Math.sin(this.elapsed * 1.9) * 200);
  }

  public override draw(context: RenderingContext): void {
    context.render(this.root, { view: this.view });
    context.render(this.hud, { view: context.screenView });
    context.render(this.switches, { view: context.screenView });

    for (const name of this.names) {
      context.render(name, { view: context.screenView });
    }
  }

  private cutToPlayer(): void {
    this.sequence?.cancel();
    this.status('Player follow: dead zone, look-ahead and damping');
    this.camera.setRig(this.playerRig);
  }

  // #region guide:boss-transition
  private *bossBeat(context: SequenceContext): SequenceGenerator {
    this.status('Sequence: boss blend. Press 2 to retarget mid-flight');
    yield* context.waitFor(this.camera.setRig(this.bossRig, { duration: 2, easing: Ease.cubicInOut }), { cancelOnExit: true });
    this.status('Sequence: boss impact');
    this.camera.shake(19, 0.65);
    yield* context.wait(0.65);
    this.status('Sequence: return to the player');
    yield* context.waitFor(this.camera.setRig(this.playerRig, { duration: 1.4, easing: Ease.cubicInOut }), { cancelOnExit: true });
    this.status('Player follow');
  }
  // #endregion guide:boss-transition

  private rideRail(): void {
    this.sequence?.cancel();
    const { x, y } = this.camera.baseState;
    const end = { x: this.boss.x, y: this.boss.y };
    const path = Spline2D.cubic({ x, y }, { x, y: 130 }, { x: end.x - 250, y: 780 }, end);
    const sample = new Vector();

    this.rail.clear();
    this.rail.lineColor = new Color(217, 193, 112);
    this.rail.lineWidth = 4;

    for (let index = 1; index <= 36; index++) {
      path.positionAt((index - 1) / 36, sample);
      const { x: fromX, y: fromY } = sample;

      path.positionAt(index / 36, sample);
      this.rail.drawLine(fromX, fromY, sample.x, sample.y);
    }

    this.status('Spline rail: fixed curve sampled by distance');
    this.camera.setRig(this.bossRig, { duration: 2.6, path });
  }

  private status(message: string): void {
    this.hud.setPosition(20, 16);
    this.hud.style.fontSize = 26;
    this.hud.text = message;
  }
}

const app = new Application({
  scenes: { CameraRigDirectorScene },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(16, 22, 34),
});

await startExample(app, () => app.start(CameraRigDirectorScene));
