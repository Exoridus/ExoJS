import {
  Application,
  BehaviorComponent,
  Color,
  Component,
  type ComponentQuery,
  Scene,
  type Seconds,
  type SystemContext,
} from '@codexo/exojs';
import { Container, Graphics, Sprite, Texture } from '@codexo/exojs/rendering';

// #region guide:state
class Health extends Component {
  public current: number;

  public constructor(public readonly max: number) {
    super();
    this.current = max;
  }

  public damage(amount: number): void {
    const next = Math.max(0, this.current - amount);

    if (next !== this.current) {
      this.current = next;
      this.markChanged();
    }
  }
}
// #endregion guide:state

// #region guide:behavior
class Spin extends BehaviorComponent<Sprite> {
  public constructor(public speed: number) {
    super();
  }

  public override update(delta: Seconds): void {
    this.node.rotate(this.speed * delta);
  }
}
// #endregion guide:behavior

// #region guide:lifecycle
class Highlight extends Component<Container> {
  private readonly ring = new Graphics();

  protected override onEnable(): void {
    this.ring.clear();
    this.ring.lineWidth = 4;
    this.ring.lineColor = Color.yellow;
    this.ring.drawCircle(0, 0, 40);
    this.node.addChild(this.ring);
  }

  protected override onDisable(): void {
    this.node.removeChild(this.ring);
  }

  protected override onDestroy(): void {
    this.ring.destroy();
  }
}
// #endregion guide:lifecycle

// #region guide:query-system
class Velocity extends Component {
  public constructor(
    public x: number,
    public y: number,
  ) {
    super();
  }
}

class MovementSystem {
  private movers: ComponentQuery<readonly [typeof Velocity]> | null = null;

  public onAttach({ scene }: SystemContext): void {
    if (!scene) {
      throw new Error('MovementSystem needs a scene registry');
    }

    this.movers = scene.query(Velocity).active();
  }

  public onDetach(): void {
    this.movers = null;
  }

  public update(delta: Seconds): void {
    this.movers?.forEach((node, velocity) => {
      node.x += velocity.x * delta;
      node.y += velocity.y * delta;

      if (node.x >= 720 || node.x <= 80) {
        velocity.x = node.x >= 720 ? -Math.abs(velocity.x) : Math.abs(velocity.x);
      }
    });
  }
}
// #endregion guide:query-system

// #region guide:scene
class ArenaScene extends Scene {
  private readonly heroHealth = new Health(100);
  private readonly hero = new Container();

  public override init(): void {
    const body = new Sprite(Texture.white);
    body.width = 52;
    body.height = 52;
    body.anchor.set(0.5, 0.5);
    this.hero.position.set(400, 225);

    body.addComponent(new Spin(90));
    this.hero.addChild(body);
    this.hero.addComponent(this.heroHealth);
    this.hero.addComponent(new Velocity(110, 0));
    this.hero.addComponent(new Highlight());
    this.addChild(this.hero);

    this.systems.add(new MovementSystem());
  }

  public override update(): void {
    if (this.heroHealth.current < this.heroHealth.max / 4) {
      this.hero.getComponent(Highlight)?.destroy();
    }

    for (const [node, health] of this.query(Health)) {
      if (health.current === 0) {
        node.destroy();
      }
    }
  }
}
// #endregion guide:scene

// #region guide:bootstrap
const app = new Application({
  scenes: [ArenaScene],
  canvas: { width: 800, height: 450, mount: 'body' },
  clearColor: new Color(21, 35, 52),
});
await app.start(ArenaScene);
// #endregion guide:bootstrap
