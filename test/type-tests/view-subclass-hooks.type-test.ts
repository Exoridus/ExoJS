import { Camera2D, View } from '@codexo/exojs/rendering';
import { View as RendererView } from '@codexo/exojs/rendering';

/** Legacy root-entry subclass: both protected hooks and polymorphic this remain available. */
export class LegacyView extends View {
  protected override updateTransform(): this {
    return super.updateTransform();
  }

  protected override updateBounds(): this {
    return super.updateBounds();
  }

  public refreshProjection(): this {
    return this.updateTransform().updateBounds();
  }
}

/** The renderer SDK exposes the same extensible View contract. */
export class LegacyRendererView extends RendererView {
  protected override updateTransform(): this {
    return super.updateTransform();
  }

  protected override updateBounds(): this {
    return super.updateBounds();
  }
}

/** Class-field overrides initialize after the View constructor and remain valid. */
export class FieldView extends View {
  protected override updateTransform = (): this => super.updateTransform();
  protected override updateBounds = (): this => super.updateBounds();
}

/** Shared custom projections are expressed by Camera2D, borrowed by ordinary Views. */
export class SharedCamera extends Camera2D {
  protected override updateTransform(): this {
    return super.updateTransform();
  }
}

export const legacy = new LegacyView(0, 0, 640, 360);
export const legacyChain: LegacyView = legacy.refreshProjection();
export const sdkLegacy = new LegacyRendererView(0, 0, 640, 360);
export const sharedCamera = new SharedCamera({ size: { width: 640, height: 360 } });
export const sharedView = new View({ camera: sharedCamera });

// Hooks remain protected, rather than becoming arbitrary public recomputation APIs.
// @ts-expect-error updateTransform is protected.
legacy.updateTransform();
// @ts-expect-error updateBounds is protected.
sdkLegacy.updateBounds();
