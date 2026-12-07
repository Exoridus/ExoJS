import { synchronizeNode } from '#core/nodeDemand';
import type { Container } from '#rendering/Container';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsMesh } from '#rendering/primitives/GraphicsMesh';
import type { AnimatedSpriteClipDefinition } from '#rendering/sprite/AnimatedSprite';
import { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';
import type { NineSliceInsets, NineSliceModes } from '#rendering/sprite/nineSlice';
import { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
import { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';

import type { UIAnimatedBackground, UIBackground, UIFillBackground, UINineSliceBackground, UISpriteBackground } from './theme';

/**
 * The node a widget's painted surface currently uses: a {@link Graphics} for a
 * vector fill, a {@link NineSliceSprite} or {@link RepeatingSprite} for a
 * texture, an {@link AnimatedSprite} for a clip. Widgets expose theirs so a
 * caller can reach the live node for effects or measurements; the widget owns
 * it and swaps it whenever the skin's background kind changes.
 */
export type UIBackgroundNode = Graphics | NineSliceSprite | RepeatingSprite | AnimatedSprite;

type ClipInputs = Omit<AnimatedSpriteClipDefinition, 'frames'> & {
  readonly frames: ReadonlyArray<{ readonly x: number; readonly y: number; readonly width: number; readonly height: number }>;
};
type AnimatedInputs = Omit<UIAnimatedBackground, 'clips'> & { readonly clips: Readonly<Record<string, ClipInputs>> };
type BackgroundSnapshot = Exclude<UIBackground, UIAnimatedBackground> | AnimatedInputs;

const sameInsets = (a: number | Partial<NineSliceInsets>, b: number | Partial<NineSliceInsets>): boolean =>
  (typeof a === 'number' ? a : (a.left ?? 0)) === (typeof b === 'number' ? b : (b.left ?? 0)) &&
  (typeof a === 'number' ? a : (a.top ?? 0)) === (typeof b === 'number' ? b : (b.top ?? 0)) &&
  (typeof a === 'number' ? a : (a.right ?? 0)) === (typeof b === 'number' ? b : (b.right ?? 0)) &&
  (typeof a === 'number' ? a : (a.bottom ?? 0)) === (typeof b === 'number' ? b : (b.bottom ?? 0));

const fillMeshRevision = (mesh: GraphicsMesh): number =>
  Math.max(mesh._authoredContentRevision, mesh._structureRevision, mesh._transformRevision);

const sides = ['top', 'right', 'bottom', 'left'] as const;
const edgeMode = (modes: NineSliceModes | undefined, side: (typeof sides)[number]): string => modes?.[side] ?? modes?.edges ?? 'stretch';

const sameModes = (a: NineSliceModes | undefined, b: NineSliceModes | undefined): boolean =>
  sides.every(side => edgeMode(a, side) === edgeMode(b, side)) &&
  (a?.center ?? 'stretch') === (b?.center ?? 'stretch') &&
  (a?.edgeFit ?? 'round') === (b?.edgeFit ?? 'round') &&
  (a?.centerFit ?? 'round') === (b?.centerFit ?? 'round');

const sameNineSlice = (a: UINineSliceBackground, b: UINineSliceBackground): boolean =>
  a.texture === b.texture &&
  sameInsets(a.slices, b.slices) &&
  sameInsets(a.border ?? a.slices, b.border ?? b.slices) &&
  sameModes(a.modes, b.modes);

const sameSprite = (a: UISpriteBackground, b: UISpriteBackground): boolean => a.texture === b.texture && a.fit === b.fit;

const sameClip = (a: ClipInputs, b: ClipInputs): boolean => {
  if (
    a.fps !== b.fps ||
    a.repeat !== b.repeat ||
    a.frames.length !== b.frames.length ||
    a.sourceSize?.width !== b.sourceSize?.width ||
    a.sourceSize?.height !== b.sourceSize?.height ||
    a.frameDurations?.length !== b.frameDurations?.length ||
    a.frameOffsets?.length !== b.frameOffsets?.length
  ) {
    return false;
  }

  return a.frames.every((frame, index) => {
    const other = b.frames[index];

    if (other === undefined) {
      return false;
    }

    return (
      frame.x === other.x &&
      frame.y === other.y &&
      frame.width === other.width &&
      frame.height === other.height &&
      a.frameDurations?.[index] === b.frameDurations?.[index] &&
      a.frameOffsets?.[index]?.x === b.frameOffsets?.[index]?.x &&
      a.frameOffsets?.[index]?.y === b.frameOffsets?.[index]?.y
    );
  });
};

const sameAnimated = (a: AnimatedInputs, b: AnimatedInputs): boolean => {
  if (a.texture !== b.texture) {
    return false;
  }

  const keys = Object.keys(a.clips);

  return (
    keys.length === Object.keys(b.clips).length &&
    keys.every(key => {
      const clip = b.clips[key];
      const previous = a.clips[key];

      return clip !== undefined && previous !== undefined && sameClip(previous, clip);
    })
  );
};

const sameBackground = (a: BackgroundSnapshot | null, b: UIBackground): boolean => {
  if (a?.kind !== b.kind) {
    return false;
  }

  switch (b.kind) {
    case 'none':
      return true;
    case 'fill': {
      const previous = a as UIFillBackground;

      return (
        previous.color.equals(b.color) &&
        previous.borderColor.equals(b.borderColor) &&
        previous.borderWidth === b.borderWidth &&
        previous.cornerRadius === b.cornerRadius
      );
    }
    case 'sprite':
      return sameSprite(a as UISpriteBackground, b);
    case 'nineSlice':
      return sameNineSlice(a as UINineSliceBackground, b);
    case 'animated':
      return sameAnimated(a as AnimatedInputs, b) && (a as AnimatedInputs).clip === b.clip;
  }
};

/** Own the mutable descriptor inputs, so mutating a reused descriptor cannot defeat the next comparison. */
const snapshotBackground = (background: UIBackground): BackgroundSnapshot => {
  if (background.kind === 'fill') {
    return { ...background, color: background.color.clone(), borderColor: background.borderColor.clone() };
  }

  if (background.kind === 'nineSlice') {
    return {
      ...background,
      slices: typeof background.slices === 'number' ? background.slices : { ...background.slices },
      ...(background.border !== undefined && {
        border: typeof background.border === 'number' ? background.border : { ...background.border },
      }),
      ...(background.modes !== undefined && { modes: { ...background.modes } }),
    };
  }

  if (background.kind === 'animated') {
    const clips: Record<string, ClipInputs> = {};

    for (const [name, clip] of Object.entries(background.clips)) {
      clips[name] = {
        ...clip,
        frames: clip.frames.map(({ x, y, width, height }) => ({ x, y, width, height })),
        ...(clip.frameDurations !== undefined && { frameDurations: [...clip.frameDurations] }),
        ...(clip.frameOffsets !== undefined && { frameOffsets: clip.frameOffsets.map(offset => ({ ...offset })) }),
        ...(clip.sourceSize !== undefined && { sourceSize: { ...clip.sourceSize } }),
      };
    }

    return { ...background, clips };
  }

  return { ...background };
};

/**
 * One painted widget surface. Owns whichever node the current
 * {@link UIBackground} needs - a {@link Graphics} for a vector fill, a
 * {@link NineSliceSprite} for a texture, an {@link AnimatedSprite} for a clip -
 * and swaps it in place when the descriptor's kind changes, keeping the node at
 * its declared child index so a widget's own content stays on top of its
 * background.
 *
 * @internal
 */
export class WidgetBackground {
  private readonly _owner: Container;
  private readonly _index: number;
  private _node: UIBackgroundNode | null = null;
  private _painted: BackgroundSnapshot | null = null;
  private _fillMesh: GraphicsMesh | null = null;
  private _fillMeshRevision = -1;
  private _width = -1;
  private _height = -1;
  private _shown = true;

  /**
   * `index` is the child slot this surface claims in `owner`. It is honoured on
   * every (re)insertion, so a background that was dropped - zero size, or a
   * `'none'` skin - comes back underneath the widget's content instead of on
   * top of it.
   */
  public constructor(owner: Container, index: number) {
    this._owner = owner;
    this._index = index;
  }

  /** The live node, or `null` while the background paints nothing. */
  public get node(): UIBackgroundNode | null {
    synchronizeNode(this._owner, true);

    return this._shown ? this._node : null;
  }

  /** Paint `background` at `width` x `height`, replacing whatever was there. */
  public apply(background: UIBackground, width: number, height: number, shown = true): void {
    this._shown = shown;

    if (!shown) {
      // Vector fills have no independent playback lifetime. Retaining them
      // avoids allocating the same Toggle fill on every off/on transition.
      if (this._node instanceof Graphics) {
        this._node.visible = false;
      } else {
        this._replaceNode(null);
        this._painted = null;
      }

      return;
    }

    const same = sameBackground(this._painted, background);

    if (same && this._width === width && this._height === height) {
      if (this._node !== null) {
        this._node.visible = true;
      }

      return;
    }

    if (background.kind === 'none' || width <= 0 || height <= 0) {
      this._replaceNode(null);
    } else if (background.kind === 'fill') {
      this._paintFill(background, width, height, same);
    } else if (background.kind === 'animated') {
      this._paintAnimated(background, width, height);
    } else if (background.kind === 'sprite') {
      this._paintSprite(background, width, height);
    } else {
      this._paintNineSlice(background, width, height);
    }

    if (this._node !== null) {
      this._node.visible = true;
    }

    this._width = width;
    this._height = height;

    if (!same) {
      this._painted = snapshotBackground(background);
    }
  }

  public destroy(): void {
    this._replaceNode(null);
    this._painted = null;
  }

  private _paintFill(background: UIFillBackground, width: number, height: number, same: boolean): void {
    const graphics = this._node instanceof Graphics ? this._node : this._replaceNode(new Graphics());
    const borderWidth = Math.min(Math.max(0, background.borderWidth), width, height);
    const inset = borderWidth / 2;
    const radius = Math.max(0, background.cornerRadius - inset);
    const mesh = this._fillMesh;

    if (
      same &&
      mesh !== null &&
      fillMeshRevision(mesh) === this._fillMeshRevision &&
      graphics._resizeSolidRoundedRectangle(mesh, width, height, radius)
    ) {
      this._fillMeshRevision = fillMeshRevision(mesh);

      return;
    }

    graphics.clear();

    if (borderWidth > 0) {
      graphics.lineWidth = borderWidth;
      graphics.lineColor = background.borderColor;
    }

    graphics.fillColor = background.color;
    graphics.drawRoundedRectangle(inset, inset, width - borderWidth, height - borderWidth, radius);
    const drawn = borderWidth === 0 ? graphics.children[0] : undefined;
    this._fillMesh = drawn instanceof GraphicsMesh ? drawn : null;
    this._fillMeshRevision = this._fillMesh === null ? -1 : fillMeshRevision(this._fillMesh);
  }

  private _paintAnimated(background: UIAnimatedBackground, width: number, height: number): void {
    const reusable =
      this._node instanceof AnimatedSprite &&
      this._painted !== null &&
      this._painted.kind === 'animated' &&
      sameAnimated(this._painted, background);
    const sprite = reusable ? (this._node as AnimatedSprite) : this._replaceNode(new AnimatedSprite(background.texture, background.clips));

    // `play` restarts the clip by default, which would rewind the animation on
    // every repaint - a hover or a value change is not a reason to start over.
    sprite.play(background.clip, { restart: !reusable || sprite.currentClip !== background.clip });
    // A sprite's width/height are scale setters, so the frame is stretched over
    // the widget box rather than laid out inside it.
    sprite.width = width;
    sprite.height = height;
  }

  private _paintSprite(background: UISpriteBackground, width: number, height: number): void {
    const reusable =
      this._node instanceof RepeatingSprite &&
      this._painted !== null &&
      this._painted.kind === 'sprite' &&
      sameSprite(this._painted, background);
    const mode = background.fit === 'tile' ? 'repeat' : 'stretch';
    const sprite = reusable
      ? (this._node as RepeatingSprite)
      : this._replaceNode(new RepeatingSprite(background.texture, { width, height, modeX: mode, modeY: mode }));

    sprite.setSize(width, height);
  }

  private _paintNineSlice(background: UINineSliceBackground, width: number, height: number): void {
    // The sampled region, slice widths and fill modes are constructor-only on
    // `NineSliceSprite`, so a descriptor that changes any of them needs a new
    // sprite rather than an in-place update.
    const reusable =
      this._node instanceof NineSliceSprite &&
      this._painted !== null &&
      this._painted.kind === 'nineSlice' &&
      sameNineSlice(this._painted, background);
    const sprite = reusable
      ? (this._node as NineSliceSprite)
      : this._replaceNode(
          new NineSliceSprite(background.texture, {
            slices: background.slices,
            width,
            height,
            ...(background.border !== undefined && { border: background.border }),
            ...(background.modes !== undefined && { modes: background.modes }),
          }),
        );

    sprite.setSize(width, height);
  }

  /** Swap the painted node, re-inserting the replacement at the declared slot. */
  private _replaceNode<T extends UIBackgroundNode | null>(next: T): T {
    const previous = this._node;

    if (previous === next) {
      return next;
    }

    if (previous !== null) {
      previous.destroy();
    }

    this._fillMesh = null;

    if (next !== null) {
      this._owner.addChildAt(next, Math.min(this._index, this._owner.children.length));
    }

    this._node = next;

    return next;
  }
}
