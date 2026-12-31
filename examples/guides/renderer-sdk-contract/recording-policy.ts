// #region guide:recording-policy
import { Drawable } from '@codexo/exojs/rendering';
import { AbstractWebGl2Renderer, type RetainedBatchCapableRenderer } from '@codexo/exojs/rendering/sdk';

export class Confetti extends Drawable {
  public constructor(public readonly usesStaticGeometry: boolean) {
    super();
  }
}

export abstract class ConfettiRenderer extends AbstractWebGl2Renderer<Confetti> implements RetainedBatchCapableRenderer {
  public readonly supportsRetainedBatches = true;

  public admitsRetainedRecording(drawable: Drawable): boolean {
    return drawable instanceof Confetti && drawable.usesStaticGeometry;
  }
}
// #endregion guide:recording-policy
