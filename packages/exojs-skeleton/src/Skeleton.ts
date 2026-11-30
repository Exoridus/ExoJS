import {
  type AnimationChannel,
  AnimationController,
  type AnimationControllerOptions,
  type AnimationParameters,
  type AnimationParameterShape,
  AnimationPhase,
  type AnimationSystem,
  type AnimationTarget,
  Component,
  Container,
  Mesh,
  type RenderNode,
  Signal,
  Sprite,
} from '@codexo/exojs';

import type { Attachment, MeshAttachment, RegionAttachment } from './attachments';
import { Bone } from './Bone';
import { BoneSocket, type BoneSocketOptions } from './BoneSocket';
import { ChainConstraint, type ConstraintPose, IkConstraint, type SkeletonConstraint } from './constraints';
import { apply, degrees, multiply, writeLocal } from './math';
import type { SkeletonData } from './SkeletonData';
import { Slot } from './Slot';

/** Options for a {@link Skeleton}. */
export interface SkeletonOptions {
  /** Skin to start with. Default `'default'`. */
  readonly skin?: string;
}

const local = new Float64Array(6);
const combined = new Float64Array(6);
const point = new Float64Array(2);

/** Write `(a, b, c, d, tx, ty)` into a node's transform properties, as rotation, scale and horizontal skew. */
const placeNode = (node: Container | Sprite | Mesh, m: Float64Array, o: number): void => {
  const a = m[o]!;
  const b = m[o + 1]!;
  const c = m[o + 2]!;
  const d = m[o + 3]!;
  const scaleY = Math.sqrt(b * b + d * d);
  let rotation = 0;
  let scaleX = a;
  let shear = c;

  if (scaleY > 0) {
    const sin = b / scaleY;
    const cos = d / scaleY;

    rotation = Math.atan2(b, d) * degrees;
    scaleX = a * cos - c * sin;
    shear = a * sin + c * cos;
  }

  node.position.set(m[o + 4], m[o + 5]);
  node.rotation = rotation;
  node.scale.set(scaleX, scaleY);
  node.setSkew(Math.atan(shear) * degrees, 0);
};

/** Registers its skeleton with the application's animation pass while it is in a running scene. */
class SkeletonUpdater extends Component<Skeleton> {
  private _system: AnimationSystem | null = null;

  protected override onEnable(): void {
    this._system = this.scene?.app.animations ?? null;
    this._system?.add(this.node);
  }

  protected override onDisable(): void {
    this._system?.remove(this.node);
    this._system = null;
  }
}

/**
 * A live instance of a {@link SkeletonData} rig: a scene node that renders
 * its slots as ordinary sprites and meshes (so batching, materials, filters
 * and masks apply as usual) and lets any other node follow a bone through
 * {@link attach}.
 *
 * **Pose update order.** Once per frame, in the application's animation pass
 * (pre-frame, before fixed steps):
 *
 * 1. An {@link AnimationController} targeting the skeleton writes its local
 *    bone and slot channels.
 * 2. {@link onPose} handlers adjust the pose procedurally.
 * 3. {@link constraints} run in order (IK, chains, your own).
 * 4. Skeleton-space transforms are computed; slots and {@link BoneSocket}s
 *    are moved onto them.
 * 5. The controller dispatches its timeline events, which therefore observe
 *    the finished pose.
 *
 * Physics, gameplay and rendering later in the same frame all see that pose.
 * Code that changes bones during `update()` and needs the result before the
 * next frame calls {@link updatePose} itself.
 *
 * Bones are not scene nodes: a rig of hundreds of bones costs typed-array
 * math, and only slots with an attachment and sockets become nodes.
 *
 * @example
 * ```ts
 * const titan = new Skeleton(titanRig);
 * const anim = titan.animate({ states: { idle: titanRig.animation('idle') } });
 * const muzzle = titan.attach('cannon', new PointLight({ radius: 120 }), { x: 64, inheritScale: false });
 * ```
 */
export class Skeleton extends Container implements AnimationTarget {
  public readonly bones: readonly Bone[];
  public readonly slots: readonly Slot[];
  /** Applied in order after {@link onPose}; push your own {@link SkeletonConstraint}s. */
  public readonly constraints: SkeletonConstraint[];
  /** Dispatched every pose update after animation and before constraints: the place for procedural bone control. */
  public readonly onPose = new Signal<[skeleton: Skeleton]>();
  public readonly animationPhase = AnimationPhase.Finalize;

  /** @internal Local `x, y, rotation, scaleX, scaleY` per bone. */
  public readonly _local: Float64Array;
  /** @internal Skeleton-space transforms, six numbers per bone. */
  public readonly _world: Float64Array;

  private readonly _boneByName = new Map<string, Bone>();
  private readonly _slotByName = new Map<string, Slot>();
  private readonly _sprites: Array<Sprite | null>;
  private readonly _spriteAttachments: Array<RegionAttachment | null>;
  private readonly _meshes: Array<Map<MeshAttachment, { mesh: Mesh; mapped: boolean }> | null>;
  private readonly _shown: Array<Attachment | null>;
  private readonly _sockets = new Set<BoneSocket>();
  private readonly _pose: ConstraintPose;
  private _skin: string;
  private _posedByAnimation = false;

  public constructor(
    public readonly data: SkeletonData,
    options: SkeletonOptions = {},
  ) {
    super();

    const count = data.bones.length;
    const bones: Bone[] = [];

    this._local = new Float64Array(count * 5);
    this._world = Float64Array.from(data.setupWorld);
    this._skin = options.skin ?? 'default';

    if (this._skin !== 'default' && !data.skins.has(this._skin)) {
      throw new Error(`Skeleton "${data.name}" has no skin "${this._skin}".`);
    }

    for (const boneData of data.bones) {
      const bone = new Bone(this, boneData, boneData.parent < 0 ? null : bones[boneData.parent]!);

      bone.setToSetupPose();
      bones.push(bone);
      this._boneByName.set(boneData.name, bone);
    }

    this.bones = bones;
    this.slots = data.slots.map(slotData => {
      const slot = new Slot(this, slotData, bones[slotData.bone]!);

      slot.setToSetupPose();
      this._slotByName.set(slotData.name, slot);

      return slot;
    });
    this._sprites = this.slots.map(() => null);
    this._spriteAttachments = this.slots.map(() => null);
    this._meshes = this.slots.map(() => null);
    this._shown = this.slots.map(() => null);
    this.constraints = data.constraints.map(constraint => {
      const tip = data.bones[constraint.bones[constraint.bones.length - 1]!]!.length;

      return constraint.type === 'ik' ? new IkConstraint(constraint, tip) : new ChainConstraint(constraint, tip);
    });

    const world = this._world;
    const localPose = this._local;

    this._pose = {
      local: localPose,
      world,
      parentOf: bone => data.bones[bone]!.parent,
      inheritsTranslationOnly: bone => data.bones[bone]!.inherit === 'translation',
      updateBone: bone => this._updateBone(bone),
      updateFrom: bone => this.updateWorldTransforms(bone),
    };

    (this as Skeleton).addComponent(new SkeletonUpdater());
    this.updatePose();
  }

  /** Current skin; switching re-resolves every slot's attachment by name, keeping those the new skin lacks. */
  public get skin(): string {
    return this._skin;
  }

  public set skin(skin: string) {
    if (skin !== 'default' && !this.data.skins.has(skin)) {
      throw new Error(`Skeleton "${this.data.name}" has no skin "${skin}".`);
    }

    this._skin = skin;

    for (const slot of this.slots) {
      const name = slot.attachmentName;

      if (name !== null) {
        const attachment = this.data.findAttachment(slot.index, name, skin);

        if (attachment !== undefined) {
          slot.attachment = attachment;
        }
      }
    }
  }

  /** @throws When the rig has no bone of that name. */
  public bone(name: string): Bone {
    const bone = this._boneByName.get(name);

    if (bone === undefined) {
      throw new Error(`Skeleton "${this.data.name}" has no bone "${name}".`);
    }

    return bone;
  }

  /** @throws When the rig has no slot of that name. */
  public slot(name: string): Slot {
    const slot = this._slotByName.get(name);

    if (slot === undefined) {
      throw new Error(`Skeleton "${this.data.name}" has no slot "${name}".`);
    }

    return slot;
  }

  /** The constraint called `name`, or `undefined`. */
  public constraint<T extends SkeletonConstraint = SkeletonConstraint>(name: string): T | undefined {
    return this.constraints.find(constraint => constraint.name === name) as T | undefined;
  }

  /**
   * Create an {@link AnimationController} that animates this skeleton and
   * attach it as a component. Clips address bone and slot channels such as
   * `'arm/rotation'` and `'hand/attachment'`.
   */
  public animate<P extends AnimationParameterShape<P> = AnimationParameters, S extends string = string>(
    options: AnimationControllerOptions<P, S>,
  ): AnimationController<P, S> {
    return (this as Skeleton).addComponent(new AnimationController<P, S>({ ...options, target: this }));
  }

  /**
   * Make `node` follow `bone`: returns a new {@link BoneSocket} holding it.
   * Pass no node to get an empty socket to fill later.
   */
  public attach(bone: string | Bone, node?: RenderNode | null, options: BoneSocketOptions = {}): BoneSocket {
    const target = typeof bone === 'string' ? this.bone(bone) : bone;

    if (target !== this.bones[target.index]) {
      throw new Error('Skeleton.attach(): the bone belongs to another skeleton.');
    }

    const socket = new BoneSocket(target, options);

    socket.zIndex = options.zIndex ?? this.slots.length;
    this._sockets.add(socket);
    this.addChild(socket);

    if (node) {
      socket.addChild(node);
    }

    this._placeSocket(socket);

    return socket;
  }

  /** Sockets currently following bones of this skeleton. */
  public get sockets(): readonly BoneSocket[] {
    return [...this._sockets].filter(socket => socket.parent === this && !socket.destroyed);
  }

  /** Restore every bone and slot to the rig's setup pose. */
  public setToSetupPose(): this {
    for (const bone of this.bones) {
      bone.setToSetupPose();
    }

    for (const slot of this.slots) {
      slot.setToSetupPose();
    }

    for (const constraint of this.constraints) {
      const data = this.data.findConstraint(constraint.name);

      if (data !== undefined) {
        constraint.mix = data.mix;
      }
    }

    return this;
  }

  /**
   * Run {@link onPose}, the constraints and the world-transform pass, then
   * move slots and sockets onto the result. Runs automatically every frame;
   * call it after changing bones mid-frame when the result is needed at once.
   */
  public updatePose(): this {
    if (this.destroyed) {
      return this;
    }

    this.onPose.dispatch(this);
    this.updateWorldTransforms();

    for (const constraint of this.constraints) {
      if (constraint.mix > 0) {
        constraint.apply(this._pose);
      }
    }

    this._syncSlots();

    for (const socket of this._sockets) {
      if (socket.destroyed || socket.parent !== this) {
        this._sockets.delete(socket);
      } else {
        this._placeSocket(socket);
      }
    }

    return this;
  }

  /** Recompute skeleton-space transforms from `fromBone` on, without running handlers or constraints. */
  public updateWorldTransforms(fromBone = 0): this {
    for (let bone = fromBone; bone < this.bones.length; bone++) {
      this._updateBone(bone);
    }

    return this;
  }

  /**
   * Called by the application's animation pass. A skeleton an animation
   * controller already posed this frame is not posed twice.
   */
  public update(_delta: number): this {
    if (this._posedByAnimation) {
      this._posedByAnimation = false;
    } else {
      this.updatePose();
    }

    return this;
  }

  /** The polygon of a box attachment in skeleton space, or `null` when the slot shows something else. */
  public getBoxPolygon(slot: string | Slot, out: number[] = []): number[] | null {
    const target = typeof slot === 'string' ? this.slot(slot) : slot;
    const attachment = target.attachment;

    if (attachment?.type !== 'box' || !target.visible) {
      return null;
    }

    const vertices = attachment.vertices;
    const o = target.bone.index * 6;

    out.length = vertices.length;

    for (let i = 0; i < vertices.length; i += 2) {
      apply(this._world, o, vertices[i]!, vertices[i + 1]!, point);
      out[i] = point[0]!;
      out[i + 1] = point[1]!;
    }

    return out;
  }

  /** Map a skeleton-space point to scene coordinates. */
  public skeletonToGlobal<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    const m = this.getGlobalTransform();

    out.x = m.a * x + m.b * y + m.x;
    out.y = m.c * x + m.d * y + m.y;

    return out;
  }

  /** Map a scene point to skeleton space. */
  public globalToSkeleton<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    const m = this.getGlobalTransform();
    const det = m.a * m.d - m.b * m.c;
    const dx = x - m.x;
    const dy = y - m.y;

    out.x = det === 0 ? 0 : (m.d * dx - m.b * dy) / det;
    out.y = det === 0 ? 0 : (m.a * dy - m.c * dx) / det;

    return out;
  }

  /**
   * The skeleton's animation channels: `'<bone>/x|y|rotation|scaleX|scaleY'`,
   * `'<slot>/attachment|red|green|blue|alpha|order'` and `'<constraint>/mix'`.
   * Other paths fall back to the node's own properties.
   */
  public resolveAnimationChannel(path: string): AnimationChannel | undefined {
    const separator = path.indexOf('/');

    if (separator === -1) {
      return undefined;
    }

    const owner = path.slice(0, separator);
    const property = path.slice(separator + 1);
    // A bone and a slot may share a name; their property sets do not overlap.
    const bone = this._boneByName.get(owner);
    const boneChannel = bone === undefined ? undefined : this._boneChannel(bone, property);

    if (boneChannel !== undefined) {
      return boneChannel;
    }

    const slot = this._slotByName.get(owner);
    const slotChannel = slot === undefined ? undefined : this._slotChannel(slot, property);

    if (slotChannel !== undefined) {
      return slotChannel;
    }

    const constraint = this.constraint(owner);

    if (constraint !== undefined && property === 'mix') {
      const rest = this.data.findConstraint(owner)?.mix ?? constraint.mix;

      return {
        kind: 'number',
        rest,
        write(value: number) {
          constraint.mix = Math.min(1, Math.max(0, value));
        },
      };
    }

    return undefined;
  }

  /** Finishes the pose an {@link AnimationController} just wrote, so its events observe the final result. */
  public animationApplied(): void {
    this.updatePose();
    this._posedByAnimation = true;
  }

  public override destroy(): void {
    this.onPose.destroy();
    this._sockets.clear();
    super.destroy();
  }

  private _boneChannel(bone: Bone, property: string): AnimationChannel | undefined {
    const offset = ['x', 'y', 'rotation', 'scaleX', 'scaleY'].indexOf(property);

    if (offset === -1) {
      return undefined;
    }

    const array = this._local;
    const index = bone.index * 5 + offset;
    const data = bone.data;
    const rest = [data.x, data.y, data.rotation, data.scaleX, data.scaleY][offset]!;

    return {
      kind: property === 'rotation' ? 'angle' : 'number',
      rest,
      buffer: array,
      offset: index,
      write(value: number) {
        array[index] = value;
      },
    };
  }

  private _slotChannel(slot: Slot, property: string): AnimationChannel | undefined {
    switch (property) {
      case 'attachment':
        return { kind: 'discrete', rest: slot.data.attachment, write: value => slot.setAttachment(value as string | null) };
      case 'red':
      case 'green':
      case 'blue':
      case 'alpha':
        return {
          kind: 'number',
          rest: slot.data[property],
          write(value) {
            slot[property] = value;
          },
        };
      case 'order':
        return {
          kind: 'discrete',
          rest: slot.data.index,
          write(value) {
            slot.order = value as number;
          },
        };
      default:
        return undefined;
    }
  }

  private _updateBone(bone: number): void {
    const data = this.data.bones[bone]!;
    const l = bone * 5;
    const o = bone * 6;
    const values = this._local;

    writeLocal(local, 0, values[l]!, values[l + 1]!, values[l + 2]!, values[l + 3]!, values[l + 4]!);

    if (data.parent < 0) {
      this._world.set(local, o);
    } else if (data.inherit === 'translation') {
      const p = data.parent * 6;
      const world = this._world;

      world.set(local, o);
      world[o + 4] = world[p]! * local[4]! + world[p + 1]! * local[5]! + world[p + 4]!;
      world[o + 5] = world[p + 2]! * local[4]! + world[p + 3]! * local[5]! + world[p + 5]!;
    } else {
      multiply(this._world, o, this._world, data.parent * 6, local, 0);
    }
  }

  private _syncSlots(): void {
    for (const slot of this.slots) {
      const index = slot.index;
      const attachment = slot.visible ? slot.attachment : null;
      const previous = this._shown[index]!;

      if (previous !== attachment) {
        this._hide(index, previous);
        this._shown[index] = attachment;
      }

      if (attachment?.type === 'region') {
        this._syncRegion(slot, attachment);
      } else if (attachment?.type === 'mesh') {
        this._syncMesh(slot, attachment);
      }
    }
  }

  private _hide(slot: number, attachment: Attachment | null): void {
    if (attachment?.type === 'region') {
      const sprite = this._sprites[slot];

      if (sprite) {
        sprite.visible = false;
      }
    } else if (attachment?.type === 'mesh') {
      const entry = this._meshes[slot]?.get(attachment);

      if (entry) {
        entry.mesh.visible = false;
      }
    }
  }

  private _syncRegion(slot: Slot, attachment: RegionAttachment): void {
    let sprite = this._sprites[slot.index] ?? null;
    const region = attachment.region;

    if (sprite === null) {
      sprite = new Sprite(region.texture);
      this._sprites[slot.index] = sprite;
      this.addChild(sprite);
    }

    if (this._spriteAttachments[slot.index] !== attachment) {
      this._spriteAttachments[slot.index] = attachment;
      sprite.texture = region.texture;

      if (region.frame !== null) {
        sprite.setTextureFrame(region.frame);
      }
    }

    const bounds = sprite.getLocalBounds();
    const width = bounds.width || 1;
    const height = bounds.height || 1;

    writeLocal(
      local,
      0,
      attachment.x,
      attachment.y,
      attachment.rotation,
      (attachment.scaleX * (attachment.width ?? width)) / width,
      (attachment.scaleY * (attachment.height ?? height)) / height,
    );
    local[4] = local[4]! - (local[0]! * attachment.pivotX * width + local[1]! * attachment.pivotY * height);
    local[5] = local[5]! - (local[2]! * attachment.pivotX * width + local[3]! * attachment.pivotY * height);
    multiply(combined, 0, this._world, slot.bone.index * 6, local, 0);
    placeNode(sprite, combined, 0);
    sprite.visible = true;
    sprite.zIndex = slot.order;
    sprite.tint.set(slot.red, slot.green, slot.blue, slot.alpha);
  }

  private _syncMesh(slot: Slot, attachment: MeshAttachment): void {
    let meshes = this._meshes[slot.index] ?? null;

    if (meshes === null) {
      meshes = new Map();
      this._meshes[slot.index] = meshes;
    }

    let entry = meshes.get(attachment);

    if (entry === undefined) {
      const mesh = new Mesh({
        vertices: new Float32Array(attachment.vertexCount * 2),
        uvs: Float32Array.from(attachment.uvs),
        indices: attachment.triangles,
        texture: attachment.region.texture,
      });

      entry = { mesh, mapped: attachment.region.frame === null };
      meshes.set(attachment, entry);
      this.addChild(mesh);
    }

    const { mesh } = entry;

    if (!entry.mapped) {
      entry.mapped = mapRegionUvs(attachment, mesh.uvs!);
    }

    const out = mesh.vertices;
    const world = this._world;

    if (attachment.vertices !== null) {
      const o = slot.bone.index * 6;
      const source = attachment.vertices;

      for (let i = 0; i < source.length; i += 2) {
        apply(world, o, source[i]!, source[i + 1]!, point);
        out[i] = point[0]!;
        out[i + 1] = point[1]!;
      }
    } else {
      skin(attachment, world, out);
    }

    mesh.recomputeLocalBounds();
    mesh.visible = true;
    mesh.zIndex = slot.order;
    mesh.tint.set(slot.red, slot.green, slot.blue, slot.alpha);
  }

  private _placeSocket(socket: BoneSocket): void {
    writeLocal(local, 0, socket.offsetX, socket.offsetY, socket.offsetRotation, 1, 1);
    multiply(combined, 0, this._world, socket.bone.index * 6, local, 0);

    if (!socket.inheritScale || !socket.inheritRotation) {
      const rotation = socket.inheritRotation ? Math.atan2(-combined[2]!, combined[0]!) * degrees : socket.offsetRotation;
      const scaleX = socket.inheritScale ? Math.sqrt(combined[0]! * combined[0]! + combined[2]! * combined[2]!) : 1;
      const scaleY = socket.inheritScale ? Math.sqrt(combined[1]! * combined[1]! + combined[3]! * combined[3]!) : 1;

      writeLocal(combined, 0, combined[4]!, combined[5]!, rotation, scaleX, scaleY);
    }

    placeNode(socket, combined, 0);
  }
}

/** Blend each weighted vertex from its bones' current transforms into `out`. */
const skin = (attachment: MeshAttachment, world: Float64Array, out: Float32Array): void => {
  const starts = attachment.influenceStarts!;
  const bones = attachment.influenceBones!;
  const weights = attachment.influenceWeights!;
  const offsets = attachment.influenceOffsets!;

  for (let vertex = 0; vertex < attachment.vertexCount; vertex++) {
    let x = 0;
    let y = 0;

    for (let i = starts[vertex]!; i < starts[vertex + 1]!; i++) {
      const o = bones[i]! * 6;
      const ox = offsets[i * 2]!;
      const oy = offsets[i * 2 + 1]!;
      const weight = weights[i]!;

      x += (world[o]! * ox + world[o + 1]! * oy + world[o + 4]!) * weight;
      y += (world[o + 2]! * ox + world[o + 3]! * oy + world[o + 5]!) * weight;
    }

    out[vertex * 2] = x;
    out[vertex * 2 + 1] = y;
  }
};

/** Map region-relative UVs into the atlas once the texture's size is known. */
const mapRegionUvs = (attachment: MeshAttachment, uvs: Float32Array): boolean => {
  const { texture, frame } = attachment.region;

  if (frame === null) {
    return true;
  }

  if (texture.width === 0 || texture.height === 0) {
    return false;
  }

  const source = attachment.uvs;

  for (let i = 0; i < source.length; i += 2) {
    uvs[i] = (frame.x + source[i]! * frame.width) / texture.width;
    uvs[i + 1] = (frame.y + source[i + 1]! * frame.height) / texture.height;
  }

  return true;
};
