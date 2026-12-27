import type { BlendModes } from '@codexo/exojs/rendering';

import type { Attachment } from './attachments';
import type { Bone } from './Bone';
import type { Skeleton } from './Skeleton';
import type { SlotData } from './SkeletonData';

/**
 * One slot of a {@link Skeleton} instance: which attachment it shows, its
 * color and its draw order. Changes are rendered on the next pose update.
 */
export class Slot {
  /** RGB 0..255, like {@link Color}. */
  public red: number;
  public green: number;
  public blue: number;
  /** 0..1. */
  public alpha: number;
  /** Draw order among the skeleton's slots and sockets; the slot index in the setup pose. */
  public order: number;
  /** Hide the slot without changing its attachment. */
  public visible = true;
  /** How the slot's attachments composite; starts from `SlotDefinition.blend`. */
  public blendMode: BlendModes;
  /** @internal Mesh shape weights, indexed like `data.shapes`. */
  public readonly _shapes: Float64Array;

  private _attachment: Attachment | null = null;
  private _attachmentName: string | null = null;

  /** @internal */
  public constructor(
    private readonly _skeleton: Skeleton,
    public readonly data: SlotData,
    public readonly bone: Bone,
  ) {
    this.red = data.red;
    this.green = data.green;
    this.blue = data.blue;
    this.alpha = data.alpha;
    this.order = data.index;
    this.blendMode = data.blendMode;
    this._shapes = new Float64Array(data.shapes.length);
  }

  public get name(): string {
    return this.data.name;
  }

  public get index(): number {
    return this.data.index;
  }

  /** The shown attachment, or `null`. Assign any attachment, including one created at runtime. */
  public get attachment(): Attachment | null {
    return this._attachment;
  }

  public set attachment(attachment: Attachment | null) {
    this._attachment = attachment;
    this._attachmentName = attachment?.name ?? null;
  }

  /** Name of the shown attachment, or `null`. */
  public get attachmentName(): string | null {
    return this._attachmentName;
  }

  /**
   * Show the attachment called `name` in the skeleton's current skin (falling
   * back to the default skin), or nothing for `null`.
   *
   * @throws When neither skin has that attachment for this slot.
   */
  public setAttachment(name: string | null): this {
    if (name === null) {
      this.attachment = null;

      return this;
    }

    const attachment = this._skeleton.data.findAttachment(this.data.index, name, this._skeleton.skin);

    if (attachment === undefined) {
      throw new Error(`Slot "${this.data.name}" has no attachment "${name}" in skin "${this._skeleton.skin}" or the default skin.`);
    }

    this.attachment = attachment;

    return this;
  }

  /**
   * Weight of a mesh shape (see `MeshAttachmentDefinition.shapes`), the value
   * of the `'<slot>/shape:<name>'` channel. An animation that owns the channel
   * overwrites a weight set outside `Skeleton.onPose` on its next pose.
   *
   * @throws When no attachment of this slot has a shape of that name.
   */
  public shapeWeight(name: string): number {
    return this._shapes[this._shapeIndex(name)]!;
  }

  /** @throws When no attachment of this slot has a shape of that name. */
  public setShapeWeight(name: string, weight: number): this {
    this._shapes[this._shapeIndex(name)] = weight;

    return this;
  }

  /** Restore attachment, color, order, blend mode and shape weights to the rig's setup values. */
  public setToSetupPose(): this {
    this._shapes.fill(0);
    this.blendMode = this.data.blendMode;
    this.red = this.data.red;
    this.green = this.data.green;
    this.blue = this.data.blue;
    this.alpha = this.data.alpha;
    this.order = this.data.index;

    return this.setAttachment(this.data.attachment);
  }

  private _shapeIndex(name: string): number {
    const index = this.data.shapes.indexOf(name);

    if (index === -1) {
      throw new Error(`Slot "${this.data.name}" has no mesh shape "${name}".`);
    }

    return index;
  }
}
