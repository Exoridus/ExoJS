import {
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Scene,
  SceneTransition,
  type SceneTransitionEnvironment,
  type SceneTransitionRequirements,
  type SceneTransitionSession,
  type Seconds,
  Time,
} from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { drawLandscape } from '@examples/gallery-transitions';

/** A full-width bar, drawn once at unit size and scaled into place every frame. */
const createBar = (color: Color): Graphics => {
  const bar = new Graphics();

  bar.fillColor = color;
  bar.drawRectangle(0, 0, 1, 1);

  return bar;
};

type WipePhase = 'closing' | 'holding' | 'opening' | 'done';

class BarWipeSession implements SceneTransitionSession {
  public readonly placement = 'screen';

  private _phase: WipePhase = 'closing';
  private _elapsed = 0;

  // Two nodes, not one drawn twice: a draw is submitted, not executed, so the
  // second draw of a single reused node would overwrite the first before the
  // frame is flushed.
  private readonly _topBar: Graphics;
  private readonly _bottomBar: Graphics;

  public constructor(
    private readonly _halfDuration: Seconds,
    color: Color,
    private readonly _environment: SceneTransitionEnvironment,
  ) {
    this._topBar = createBar(color);
    this._bottomBar = createBar(color);
  }

  public get done(): boolean {
    return this._phase === 'done';
  }

  public update(delta: Seconds): void {
    if (this._phase === 'done') {
      return;
    }

    // The commit is asynchronous: requesting it does not switch the scene in
    // the same call. Hold the closed bars until the switch is actually
    // observed, or the incoming scene would pop in behind an open screen.
    if (this._phase === 'holding') {
      if (!this._environment.committed) {
        return;
      }

      this._phase = 'opening';
      this._elapsed = 0;
    }

    this._elapsed = Math.min(this._halfDuration, this._elapsed + Math.max(0, delta));

    if (this._elapsed < this._halfDuration) {
      return;
    }

    if (this._phase === 'closing') {
      this._environment.commit();
      this._phase = 'holding';
    } else {
      this._phase = 'done';
    }
  }

  public render(context: RenderingContext): void {
    const bounds = context.screenView.getBounds();
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const barHeight = (height / 2) * this._coverage();

    if (barHeight <= 0) {
      return;
    }

    this._topBar.setPosition(bounds.left, bounds.top).setScale(width, barHeight);
    this._bottomBar.setPosition(bounds.left, bounds.bottom - barHeight).setScale(width, barHeight);

    context.render(this._topBar, { view: context.screenView });
    context.render(this._bottomBar, { view: context.screenView });
  }

  public destroy(): void {
    this._topBar.destroy();
    this._bottomBar.destroy();
  }

  /** How much of each half of the screen the bars cover, 0 (open) to 1 (closed). */
  private _coverage(): number {
    const progress = this._halfDuration > 0 ? Math.min(1, this._elapsed / this._halfDuration) : 1;

    switch (this._phase) {
      case 'closing':
        return progress;
      case 'holding':
        return 1;
      default:
        return 1 - progress;
    }
  }
}

/**
 * Two bars close in from the top and bottom edges, the scene switches behind
 * them, then they open again.
 */
class BarWipeSceneTransition extends SceneTransition {
  private readonly _halfDuration: Seconds;
  private readonly _color: Color;

  public constructor(halfDuration: Seconds = Time.seconds(0.3), color: Color = Color.black) {
    super();
    this._halfDuration = halfDuration;
    this._color = color;
  }

  // The bars draw over the live surface, so the scene needs no texture pass and
  // no snapshot of the outgoing scene.
  public override getRequirements(): SceneTransitionRequirements {
    return { outgoingFrame: 'none', currentFrame: 'direct' };
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    return new BarWipeSession(this._halfDuration, this._color, environment);
  }
}

const wipe = new BarWipeSceneTransition(Time.seconds(0.3), new Color(12, 14, 20, 1));

class WipeScene extends Scene {
  protected menu = true;
  private readonly background = this.track(new Graphics());
  private readonly label = this.track(new Text('', { align: 'center', fillColor: Color.white, fontSize: 34, fontWeight: 'bold' }));
  private changing = false;

  override init(): void {
    this.background.fillColor = this.menu ? new Color(18, 38, 72) : new Color(24, 72, 42);
    this.background.drawRectangle(0, 0, this.app.width, this.app.height);
    this.background.interactive = true;
    this.background.onPointerTap.add(() => this.change());
    this.inputs.onTrigger(Keyboard.Space, () => this.change());
    this.label.text = this.menu ? 'Mint Harbor' : 'Amber Observatory';
    this.label.setAnchor(0.5).setPosition(this.app.width / 2, 70);
    const sky = this.track(new Graphics())
      .setPosition(this.app.width / 2, this.app.height / 2)
      .setScale(this.app.width / 720);
    drawLandscape(sky, !this.menu, this.menu ? new Color(123, 232, 210) : new Color(255, 195, 118));
    this.root.addChild(this.background, sky, this.label);
  }

  private change(): void {
    if (this.changing) {
      return;
    }

    this.changing = true;
    void this.app.scenes.change(this.menu ? GameScene : MenuScene, { transition: wipe });
  }

  override draw(context: RenderingContext): void {
    context.render(this.root);
  }
}

class MenuScene extends WipeScene {}
class GameScene extends WipeScene {
  protected override menu = false;
}

const app = new Application({
  scenes: { MenuScene, GameScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(MenuScene, { transition: wipe });
