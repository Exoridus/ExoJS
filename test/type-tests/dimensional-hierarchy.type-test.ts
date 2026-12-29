import { Transform2D } from '@codexo/exojs/math';
import {
  type Container,
  Container as Node2D,
  type RetainedContainer,
  RetainedContainer as RetainedGroup,
  Sprite,
} from '@codexo/exojs/rendering';

/** Isolated type experiment only; no spatial implementation enters the package. */
class SpatialProbe {
  declare private readonly spatialIdentity: void;
  public readonly transformDimension = '3d' as const;

  public addChild(_child: SpatialProbe): this {
    return this;
  }
}

const planar = new Node2D();
const sprite = new Sprite();
const spatial = new SpatialProbe();
planar.addChild(sprite);
sprite.addChild(new Sprite());
spatial.addChild(new SpatialProbe());

// @ts-expect-error Spatial transforms cannot enter a native 2D transform chain.
planar.addChild(spatial);
// @ts-expect-error Native 2D nodes cannot enter a strictly typed spatial chain.
spatial.addChild(sprite);
// @ts-expect-error Nominal engine state is required even if a plain object claims 2D.
planar.addChild({ transformDimension: '2d' });
// @ts-expect-error An owned transform cannot be replaced by an arbitrary instance.
sprite.transform = new Transform2D(sprite);

const oldName: typeof Container = Node2D;
const retainedName: typeof RetainedContainer = RetainedGroup;
const domain: '2d' = sprite.transformDimension;
void [oldName, retainedName, domain];
