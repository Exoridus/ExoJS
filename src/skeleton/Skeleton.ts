import type { AnimationEvent } from '#animation/AnimationClip';
import {
  AnimationController,
  type AnimationControllerOptions,
  type AnimationParameters,
  type AnimationParameterShape,
} from '#animation/AnimationController';
import type { AnimationChannel, AnimationTarget } from '#animation/AnimationPose';
import { AnimationPhase, type AnimationSystem } from '#animation/AnimationSystem';
import { Component } from '#core/Component';
import { Signal } from '#core/Signal';
import type { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import type { RenderNode } from '#rendering/RenderNode';
import { Sprite } from '#rendering/sprite/Sprite';

import type { Attachment, ClipAttachment, MeshAttachment, RegionAttachment, SkeletonRegion } from './attachments';
import { Bone } from './Bone';
import { BoneSocket, type BoneSocketOptions } from './BoneSocket';
import { ChainConstraint, type ConstraintPose, IkConstraint, type SkeletonConstraint } from './constraints';
import { apply, applyInverse, composeBone, degrees, inheritedBasis, multiply, rotationOf, writeLocal } from './math';
import type { SkeletonData, SkeletonSchema } from './SkeletonData';
import { Slot } from './Slot';

/** Options for a {@link Skeleton}. */
export interface SkeletonOptions {
  /** Skin to start with. Default `'default'`. */
  readonly skin?: string;
  /** Frame is the default. Use `fixed` for simulation-authoritative sockets, poses and events. */
  readonly clock?: 'frame' | 'fixed';
}

const local = new Float64Array(6);
const combined = new Float64Array(6);
const packedLocal = new Float64Array(6);
const atlasLocal = new Float64Array(6);
const point = new Float64Array(2);

/** Map packed sprite coordinates into the original image, preserving exact quarter turns. */
const writePackedTransform = (frame: Rectangle, atlas: NonNullable<SkeletonRegion['atlas']>, resolution: number): void => {
  const { rotation, offsetX, offsetY } = atlas;
  const quarter = rotation === 90 || rotation === 270;
  const width = quarter ? frame.height : frame.width;
  const height = quarter ? frame.width : frame.height;
  let cosine = 0;
  let sine = 0;

  switch (rotation) {
    case 0:
      cosine = resolution;
      break;
    case 90:
      sine = -resolution;
      break;
    case 180:
      cosine = -resolution;
      break;
    case 270:
      sine = resolution;
      break;
  }

  packedLocal[0] = cosine;
  packedLocal[1] = sine;
  packedLocal[2] = -sine;
  packedLocal[3] = cosine;
  packedLocal[4] = offsetX + (rotation === 90 || rotation === 180 ? width : 0);
  packedLocal[5] = offsetY + (rotation === 180 || rotation === 270 ? height : 0);
};

/** A region's transform relative to its bone, for a sprite of local size `width` x `height`. */
const regionTransform = (attachment: RegionAttachment, width: number, height: number): Float64Array => {
  const region = attachment.region;
  const atlas = region.frame === null ? undefined : region.atlas;
  const resolution = atlas === undefined ? 1 : region.frame!.width / width;
  const sourceWidth = atlas?.originalWidth ?? width;
  const sourceHeight = atlas?.originalHeight ?? height;

  // Attachment dimensions and pivot describe the original untrimmed image.
  writeLocal(
    local,
    attachment.x,
    attachment.y,
    attachment.rotation,
    (attachment.scaleX * (attachment.width ?? sourceWidth / resolution)) / sourceWidth,
    (attachment.scaleY * (attachment.height ?? sourceHeight / resolution)) / sourceHeight,
  );

  if (atlas === undefined) {
    local[4] = local[4]! - (local[0]! * attachment.pivotX * width + local[1]! * attachment.pivotY * height);
    local[5] = local[5]! - (local[2]! * attachment.pivotX * width + local[3]! * attachment.pivotY * height);

    return local;
  }

  writePackedTransform(region.frame!, atlas, resolution);
  packedLocal[4] = packedLocal[4]! - attachment.pivotX * sourceWidth;
  packedLocal[5] = packedLocal[5]! - attachment.pivotY * sourceHeight;
  multiply(atlasLocal, local, 0, packedLocal, 0);

  return atlasLocal;
};

const sameTransform = (cache: Float64Array, o: number, m: Float64Array, mo = 0): boolean =>
  cache[o] === m[mo] &&
  cache[o + 1] === m[mo + 1] &&
  cache[o + 2] === m[mo + 2] &&
  cache[o + 3] === m[mo + 3] &&
  cache[o + 4] === m[mo + 4] &&
  cache[o + 5] === m[mo + 5];

/** Write an affine pose as rotation, scale and X-basis shear toward the positive Y axis. */
const placeNode = (node: Container | Sprite | Mesh): void => {
  const a = combined[0]!;
  const b = combined[1]!;
  const c = combined[2]!;
  const d = combined[3]!;
  const scaleY = Math.hypot(b, d);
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

  node.position.set(combined[4], combined[5]);
  node.rotation = rotation;
  node.scale.set(scaleX, scaleY);
  node.setShear(Math.atan(shear) * degrees, 0);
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
 * **Pose update order.** On the frame clock (default), or on every simulation
 * step when constructed with `clock: 'fixed'`, before the corresponding physics step:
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
 * Frame-clock poses are shared by every fixed step of a render frame; fixed-clock
 * poses and events are updated before each step and rendering uses the last pose.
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
 *
 * The instance takes its rig's {@link SkeletonSchema}, so {@link bone},
 * {@link slot} and {@link attach} accept the rig's statically known names.
 */
export class Skeleton<Schema extends SkeletonSchema = SkeletonSchema> extends Container implements AnimationTarget {
  public readonly bones: readonly Bone[];
  public readonly slots: readonly Slot[];
  /** Applied in order after {@link onPose}; push your own {@link SkeletonConstraint}s. */
  public readonly constraints: SkeletonConstraint[];
  /**
   * Dispatched after copying the authored/animated bone pose and before constraints.
   * Local bone writes here are temporary; world-space reads still refer to the last
   * computed transforms until explicitly recomputed or the handler returns.
   */
  public readonly onPose = new Signal<[skeleton: Skeleton]>();
  public readonly animationPhase = AnimationPhase.Finalize;
  public readonly animationClock: 'frame' | 'fixed';

  /** @internal Local `x, y, rotation, scaleX, scaleY` per bone. */
  public readonly _local: Float64Array;
  /** @internal Skeleton-space transforms, six numbers per bone. */
  public readonly _world: Float64Array;

  private readonly _boneByName = new Map<string, Bone>();
  private readonly _slotByName = new Map<string, Slot>();
  private readonly _sprites: Array<Sprite | null>;
  private readonly _spriteAttachments: Array<RegionAttachment | null>;
  private readonly _meshes: Array<Map<MeshAttachment, MeshEntry> | null>;
  /**
   * Per bone: the local values its world transform was last composed from,
   * a revision bumped on every composition, and the parent revision it saw.
   * A bone whose inputs match is skipped by {@link updateWorldTransforms}.
   */
  private readonly _composedLocal: Float64Array;
  private readonly _revision: Uint32Array;
  private readonly _parentRevision: Uint32Array;
  /** Per slot: the region's transform relative to its bone, computed for `_regionFor` at sprite size `_regionSize`. */
  private readonly _regionLocal: Float64Array;
  private readonly _regionSize: Float64Array;
  private readonly _regionFor: Array<RegionAttachment | null>;
  /** Per slot: the transform last written to its sprite; NaN until written. */
  private readonly _placed: Float64Array;
  /** Per slot: the node last tinted and the color written to it. */
  private readonly _tinted: Array<Sprite | Mesh | null>;
  private readonly _tint: Float64Array;
  /** Per slot: the clipping container and stencil shape of the clip it shows, created on first use. */
  private readonly _clipNodes: Array<Container | null>;
  private readonly _clipShapes: Array<Geometry | null>;
  private readonly _clipFor: Array<ClipAttachment | null>;
  /** Per slot: the bone world transform its clip shape was last written for. */
  private readonly _clipPlaced: Float64Array;
  /** Per slot: the container its drawables belong to in the current pose. */
  private readonly _parents: Container[];
  /** Slot indices sorted by draw order, kept between poses. */
  private readonly _drawOrder: Int32Array;
  private readonly _shown: Array<Attachment | null>;
  private readonly _sockets = new Set<BoneSocket>();
  private readonly _pose: ConstraintPose;
  // Animation and explicit Bone writes own the base; handlers and constraints only edit the evaluated pose.
  private readonly _baseLocal: Float64Array;
  private _evaluatingPose = false;
  private _controllerFinalizing = false;
  private _skin: string;

  public constructor(
    public readonly data: SkeletonData<AnimationEvent, Schema>,
    options: SkeletonOptions = {},
  ) {
    super();

    const count = data.bones.length;
    const bones: Bone[] = [];

    this._local = new Float64Array(count * 5);
    this._baseLocal = new Float64Array(count * 5);
    this._world = Float64Array.from(data.setupWorld);
    this._composedLocal = new Float64Array(count * 5).fill(Number.NaN);
    this._revision = new Uint32Array(count);
    this._parentRevision = new Uint32Array(count);
    this._skin = options.skin ?? 'default';
    this.animationClock = options.clock ?? 'frame';

    if (this._skin !== 'default' && !data.skins.has(this._skin)) {
      throw new Error(`Skeleton "${data.name}" has no skin "${this._skin}".`);
    }

    this.constraints = data.constraints.map(constraint => {
      const tip = data.bones[constraint.bones[constraint.bones.length - 1]!]!.length;

      return constraint.type === 'ik' ? new IkConstraint(constraint, tip) : new ChainConstraint(constraint, tip);
    });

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
    this._regionLocal = new Float64Array(this.slots.length * 6);
    this._regionSize = new Float64Array(this.slots.length * 2);
    this._regionFor = this.slots.map(() => null);
    this._placed = new Float64Array(this.slots.length * 6).fill(Number.NaN);
    this._tinted = this.slots.map(() => null);
    this._tint = new Float64Array(this.slots.length * 4);
    this._clipNodes = this.slots.map(() => null);
    this._clipShapes = this.slots.map(() => null);
    this._clipFor = this.slots.map(() => null);
    this._clipPlaced = new Float64Array(this.slots.length * 6).fill(Number.NaN);
    this._parents = this.slots.map(() => this);
    this._drawOrder = Int32Array.from(this.slots, slot => slot.index);
    this._shown = this.slots.map(() => null);
    const world = this._world;
    const localPose = this._local;

    this._pose = {
      local: localPose,
      world,
      parentOf: bone => data.bones[bone]!.parent,
      inheritedBasis: (bone, out) => inheritedBasis(world, data.bones[bone]!.parent * 6, data.bones[bone]!.inherit, out),
      inheritOf: bone => data.bones[bone]!.inherit,
      updateBone: bone => this._updateBone(bone),
      updateFrom: bone => {
        // An explicit request recomposes everything from `bone` on, as constraints rely on.
        for (let b = bone; b < this.bones.length; b++) {
          this._updateBone(b);
        }
      },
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
  public bone(name: Schema['bones']): Bone {
    const bone = this._boneByName.get(name);

    if (bone === undefined) {
      throw new Error(`Skeleton "${this.data.name}" has no bone "${name}".`);
    }

    return bone;
  }

  /** @throws When the rig has no slot of that name. */
  public slot(name: Schema['slots']): Slot {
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
   * `'arm/rotation'` and `'hand/attachment'`. Its event type comes from the
   * sources; when supplying parameter and state types, also supply the event
   * union. The controller inherits this skeleton's clock unless specified.
   */
  public animate<
    P extends AnimationParameterShape<P> = AnimationParameters,
    S extends string = string,
    const E extends AnimationEvent = AnimationEvent,
  >(options: AnimationControllerOptions<P, S, E>): AnimationController<P, S, E>;
  /** Heterogeneous sources without a shared event schema keep the untyped event contract. */
  /* eslint-disable @typescript-eslint/unified-signatures -- A union signature infers E before falling back and rejects heterogeneous sources. */
  public animate<
    P extends AnimationParameterShape<P> = AnimationParameters,
    S extends string = string,
    const E extends AnimationEvent = AnimationEvent,
  >(options: AnimationControllerOptions<P, S> & (AnimationEvent extends NoInfer<E> ? unknown : never)): AnimationController<P, S, E>;
  /* eslint-enable @typescript-eslint/unified-signatures */
  public animate<
    P extends AnimationParameterShape<P> = AnimationParameters,
    S extends string = string,
    const E extends AnimationEvent = AnimationEvent,
  >(options: AnimationControllerOptions<P, S, E>): AnimationController<P, S, E> {
    if (options.clock !== undefined && options.clock !== this.animationClock) {
      throw new Error('Skeleton.animate(): the controller clock must match the skeleton clock.');
    }

    return (this as Skeleton).addComponent(new AnimationController<P, S, E>({ ...options, target: this }));
  }

  /**
   * Make `node` follow `bone`: returns a new {@link BoneSocket} holding it.
   * Pass no node to get an empty socket to fill later.
   */
  public attach(bone: Schema['bones'] | Bone, node?: RenderNode | null, options: BoneSocketOptions = {}): BoneSocket {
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

  /** @internal Write a bone component; outside evaluation the write is persistent. */
  public _writeBoneLocal(index: number, value: number): void {
    if (!this._evaluatingPose) {
      // Explicitly editing a trailing chain starts it from its authored pose again,
      // even when a write restores the previous base value.
      if (this._local[index] !== value) {
        const bone = Math.floor(index / 5);

        for (const constraint of this.constraints) {
          if (constraint instanceof ChainConstraint && !constraint.fixedRoot && constraint.bones.includes(bone)) {
            constraint._resetTrail();
          }
        }
      }

      this._baseLocal[index] = value;
    }

    this._local[index] = value;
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
      if (constraint instanceof ChainConstraint) {
        constraint._resetTrail();
      }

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

    if (this._evaluatingPose) {
      throw new Error('Skeleton.updatePose() cannot be re-entered.');
    }

    this._local.set(this._baseLocal);
    this._evaluatingPose = true;

    try {
      this.onPose.dispatch(this);

      if ((this as Skeleton).destroyed) {
        return this;
      }

      this.updateWorldTransforms();

      for (const constraint of this.constraints) {
        if (constraint.mix > 0) {
          constraint.apply(this._pose);

          if ((this as Skeleton).destroyed) {
            return this;
          }
        } else if (constraint instanceof ChainConstraint) {
          constraint._resetTrail();
        }
      }
    } finally {
      this._evaluatingPose = false;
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
    const values = this._local;
    const composed = this._composedLocal;

    for (let bone = fromBone; bone < this.bones.length; bone++) {
      const parent = this.data.bones[bone]!.parent;
      const l = bone * 5;

      if (
        (parent >= 0 && this._parentRevision[bone] !== this._revision[parent]) ||
        values[l] !== composed[l] ||
        values[l + 1] !== composed[l + 1] ||
        values[l + 2] !== composed[l + 2] ||
        values[l + 3] !== composed[l + 3] ||
        values[l + 4] !== composed[l + 4]
      ) {
        this._updateBone(bone);
      }
    }

    return this;
  }

  /** Called during the animation system's finalization phase. */
  public update(_delta: number): this {
    // A scheduled controller invokes animationApplied after overridden update
    // behavior. Standalone procedural rigs freeze with their scene.
    if (this._controllerFinalizing || this.getComponent(SkeletonUpdater)?.scene?.paused === true) {
      return this;
    }

    return this.updatePose();
  }

  /** @internal Finalize a scheduled controller pose while preserving overridden update behavior. */
  public _finalizeAnimation(delta: number): this {
    const previous = this._controllerFinalizing;

    this._controllerFinalizing = true;

    try {
      this.update(delta);
    } finally {
      this._controllerFinalizing = previous;
    }

    if (!this.destroyed) {
      this.animationApplied();
    }

    return this;
  }

  /** The polygon of a box attachment in skeleton space, or `null` when the slot shows something else. */
  public getBoxPolygon(slot: Schema['slots'] | Slot, out: number[] = []): number[] | null {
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

  /**
   * The native mesh a mesh attachment is drawn with, skinned to the current pose, or `null` when the
   * slot shows something else or has not been drawn yet. The skeleton owns the mesh and rewrites its
   * vertices on every pose update; borrow it, for example as a particle emission surface, but do not
   * destroy, reparent or edit it.
   */
  public getSlotMesh(slot: Schema['slots'] | Slot): Mesh | null {
    const target = typeof slot === 'string' ? this.slot(slot) : slot;
    const attachment = target.attachment;

    if (attachment?.type !== 'mesh' || !target.visible) {
      return null;
    }

    return this._meshes[target.index]?.get(attachment)?.mesh ?? null;
  }

  /** Map a skeleton-space point to scene coordinates. */
  public skeletonToGlobal<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    const m = this.getWorldTransform();

    out.x = m.a * x + m.b * y + m.x;
    out.y = m.c * x + m.d * y + m.y;

    return out;
  }

  /** Map a scene point to skeleton space. */
  public globalToSkeleton<T extends { x: number; y: number }>(x: number, y: number, out: T): T {
    const m = this.getWorldTransform();
    const det = m.a * m.d - m.b * m.c;
    const dx = x - m.x;
    const dy = y - m.y;

    out.x = det === 0 ? 0 : (m.d * dx - m.b * dy) / det;
    out.y = det === 0 ? 0 : (m.a * dy - m.c * dx) / det;

    return out;
  }

  /**
   * The skeleton's animation channels: `'<bone>/x|y|rotation|scaleX|scaleY'`,
   * `'<slot>/attachment|red|green|blue|alpha|order|shape:<name>'` and `'<constraint>/mix'`.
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
  }

  public override destroy(): void {
    this.onPose.destroy();
    this._sockets.clear();

    for (const shape of this._clipShapes) {
      shape?.destroy();
    }

    super.destroy();
  }

  private _boneChannel(bone: Bone, property: string): AnimationChannel | undefined {
    const offset = ['x', 'y', 'rotation', 'scaleX', 'scaleY'].indexOf(property);

    if (offset === -1) {
      return undefined;
    }

    const array = this._baseLocal;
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
      default: {
        const index = property.startsWith('shape:') ? slot.data.shapes.indexOf(property.slice(6)) : -1;
        const buffer = slot._shapes;

        return index === -1
          ? undefined
          : {
              kind: 'number',
              rest: 0,
              buffer,
              offset: index,
              write(value: number) {
                buffer[index] = value;
              },
            };
      }
    }
  }

  private _updateBone(bone: number): void {
    const data = this.data.bones[bone]!;
    const l = bone * 5;
    const values = this._local;
    const composed = this._composedLocal;

    composeBone(this._world, bone * 6, data.parent * 6, values, l, data.inherit);
    composed[l] = values[l]!;
    composed[l + 1] = values[l + 1]!;
    composed[l + 2] = values[l + 2]!;
    composed[l + 3] = values[l + 3]!;
    composed[l + 4] = values[l + 4]!;
    this._revision[bone] = this._revision[bone]! + 1;

    if (data.parent >= 0) {
      this._parentRevision[bone] = this._revision[data.parent]!;
    }
  }

  private _syncSlots(): void {
    this._syncClips();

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

  /**
   * Place each shown clip's stencil shape and assign every slot's drawables
   * to a clip or the skeleton, sweeping the slots in draw order: a shown clip
   * starts clipping the slots after it until its end slot has been drawn. A
   * clip met while another one is active is ignored, and a clip whose end slot
   * is never reached clips to the last slot.
   */
  private _syncClips(): void {
    const order = this._drawOrder;
    const slots = this.slots;

    // Draw order changes rarely between poses, so insertion sort is near linear.
    for (let i = 1; i < order.length; i++) {
      const index = order[i]!;
      const value = slots[index]!.order;
      let at = i;

      while (at > 0 && slots[order[at - 1]!]!.order > value) {
        order[at] = order[at - 1]!;
        at--;
      }

      order[at] = index;
    }

    let active = -1;
    let end = -1;

    for (let i = 0; i < order.length; i++) {
      const slot = slots[order[i]!]!;
      const index = slot.index;
      const attachment = slot.visible ? slot.attachment : null;

      this._parents[index] = active === -1 ? this : this._clipNodes[active]!;

      if (attachment?.type === 'clip' && active === -1) {
        const clip = this._clipNodes[index] ?? this._createClip(index);

        this._placeClip(slot, attachment, clip);
        active = index;
        end = attachment.end;
      } else if (this._clipNodes[index] !== null && this._clipNodes[index]!.visible) {
        this._clipNodes[index]!.visible = false;
      }

      if (index === end) {
        active = -1;
        end = -1;
      }
    }
  }

  private _createClip(slot: number): Container {
    const node = new Container();

    node.clip = true;
    this._clipNodes[slot] = node;
    this.addChild(node);

    return node;
  }

  /** Write the clip polygon in skeleton space into its stencil shape, recreating the shape for a new attachment. */
  private _placeClip(slot: Slot, attachment: ClipAttachment, node: Container): void {
    let shape = this._clipShapes[slot.index] ?? null;

    if (this._clipFor[slot.index] !== attachment) {
      shape?.destroy();
      shape = new Geometry({
        attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
        vertexData: new Float32Array(attachment.vertices.length),
        stride: 8,
        indices: attachment.triangles,
        usage: 'dynamic',
      });
      this._clipShapes[slot.index] = shape;
      this._clipFor[slot.index] = attachment;
      this._clipPlaced[slot.index * 6] = Number.NaN;
      node.clipShape = shape;
    }

    const o = slot.bone.index * 6;
    const p = slot.index * 6;

    // Rewriting an unchanged stencil would bump its version and force a re-upload every frame.
    if (!sameTransform(this._clipPlaced, p, this._world, o)) {
      const data = shape!.vertexData as Float32Array;
      const source = attachment.vertices;

      for (let i = 0; i < 6; i++) {
        this._clipPlaced[p + i] = this._world[o + i]!;
      }

      for (let i = 0; i < source.length; i += 2) {
        apply(this._world, o, source[i]!, source[i + 1]!, point);
        data[i] = point[0]!;
        data[i + 1] = point[1]!;
      }

      shape!.invalidate();
    }

    node.visible = true;
    node.zIndex = slot.order;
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
    }

    if (sprite.parent !== this._parents[slot.index]) {
      this._parents[slot.index]!.addChild(sprite);
    }

    if (this._spriteAttachments[slot.index] !== attachment) {
      this._spriteAttachments[slot.index] = attachment;
      // A texture or frame change resets sprite state the cached transform assumed.
      this._placed[slot.index * 6] = Number.NaN;
      sprite.texture = region.texture;

      if (region.frame !== null) {
        sprite.setTextureFrame(region.frame);
      } else {
        sprite.resetTextureFrame();
      }
    }

    const bounds = sprite.getLocalBounds();
    const width = bounds.width || 1;
    const height = bounds.height || 1;
    const index = slot.index;
    const o = index * 6;

    if (this._regionFor[index] !== attachment || this._regionSize[index * 2] !== width || this._regionSize[index * 2 + 1] !== height) {
      this._regionFor[index] = attachment;
      this._regionSize[index * 2] = width;
      this._regionSize[index * 2 + 1] = height;
      this._regionLocal.set(regionTransform(attachment, width, height), o);
      // The sprite itself rescales when its frame size changes (a reload at another resolution), even if the pose did not.
      this._placed[o] = Number.NaN;
    }

    multiply(combined, this._world, slot.bone.index * 6, this._regionLocal, o);

    // A static bone keeps its sprite's transform; the node setters and their dirty propagation are not free.
    if (!sameTransform(this._placed, o, combined)) {
      this._placed.set(combined, o);
      placeNode(sprite);
    }

    sprite.visible = true;
    sprite.zIndex = slot.order;
    this._tintNode(slot, sprite);
  }

  /** Write the slot's color to `node` when it or the color changed since the last write. */
  private _tintNode(slot: Slot, node: Sprite | Mesh): void {
    if (node.blendMode !== slot.blendMode) {
      node.blendMode = slot.blendMode;
    }

    const t = slot.index * 4;
    const tint = this._tint;

    if (
      this._tinted[slot.index] !== node ||
      tint[t] !== slot.red ||
      tint[t + 1] !== slot.green ||
      tint[t + 2] !== slot.blue ||
      tint[t + 3] !== slot.alpha
    ) {
      this._tinted[slot.index] = node;
      tint[t] = slot.red;
      tint[t + 1] = slot.green;
      tint[t + 2] = slot.blue;
      tint[t + 3] = slot.alpha;
      node.tint.set(slot.red, slot.green, slot.blue, slot.alpha);
    }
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

      entry = { mesh, mapped: attachment.region.frame === null, shaped: null };
      meshes.set(attachment, entry);
    }

    const { mesh } = entry;

    if (mesh.parent !== this._parents[slot.index]) {
      this._parents[slot.index]!.addChild(mesh);
    }

    if (!entry.mapped) {
      entry.mapped = mapRegionUvs(attachment, mesh.uvs!);
    }

    const out = mesh.vertices;
    const world = this._world;
    const source = shaped(slot, attachment, entry);

    if (attachment.vertices !== null) {
      const o = slot.bone.index * 6;

      for (let i = 0; i < source.length; i += 2) {
        apply(world, o, source[i]!, source[i + 1]!, point);
        out[i] = point[0]!;
        out[i + 1] = point[1]!;
      }
    } else {
      skin(attachment, world, out, source);
    }

    mesh.recomputeLocalBounds();
    mesh.visible = true;
    mesh.zIndex = slot.order;
    this._tintNode(slot, mesh);
  }

  private _placeSocket(socket: BoneSocket): void {
    writeLocal(local, socket.offsetX, socket.offsetY, socket.offsetRotation, 1, 1);
    multiply(combined, this._world, socket.bone.index * 6, local, 0);

    if (!socket.inheritScale || !socket.inheritRotation) {
      const rotation = socket.inheritRotation ? rotationOf(combined, 0) : socket.offsetRotation;
      const scaleX = socket.inheritScale ? Math.hypot(combined[0]!, combined[2]!) : 1;
      const scaleY = socket.inheritScale ? Math.hypot(combined[1]!, combined[3]!) : 1;

      writeLocal(combined, combined[4]!, combined[5]!, rotation, scaleX, scaleY);
    }

    placeNode(socket);
  }
}

interface MeshEntry {
  readonly mesh: Mesh;
  mapped: boolean;
  /** Instance-owned source geometry with the slot's shape weights applied; allocated on first use. */
  shaped: Float64Array | null;
}

/** The attachment's source geometry (rigid vertices or influence offsets) plus the slot's weighted shapes. */
const shaped = (slot: Slot, attachment: MeshAttachment, entry: MeshEntry): Float64Array => {
  const base = attachment.vertices ?? attachment.influenceOffsets!;
  const names = slot.data.shapes;
  const weights = slot._shapes;
  let out: Float64Array | null = null;

  for (let s = 0; s < names.length; s++) {
    const weight = weights[s]!;
    const shape = weight === 0 ? undefined : attachment.shapes.get(names[s]!);

    if (shape === undefined) {
      continue;
    }

    if (out === null) {
      out = entry.shaped ??= new Float64Array(base.length);
      out.set(base);
    }

    for (let i = 0; i < shape.length; i++) {
      out[i] = out[i]! + shape[i]! * weight;
    }
  }

  return out ?? base;
};

/** Blend each weighted vertex from its bones' current transforms into `out`. */
const skin = (attachment: MeshAttachment, world: Float64Array, out: Float32Array, offsets: Float64Array): void => {
  const starts = attachment.influenceStarts!;
  const bones = attachment.influenceBones!;
  const weights = attachment.influenceWeights!;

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
  const { texture, frame, atlas } = attachment.region;

  if (frame === null) {
    return true;
  }

  if (texture.width === 0 || texture.height === 0) {
    return false;
  }

  const source = attachment.uvs;

  if (atlas !== undefined) {
    writePackedTransform(frame, atlas, 1);
  }

  for (let i = 0; i < source.length; i += 2) {
    let x = source[i]! * frame.width;
    let y = source[i + 1]! * frame.height;

    if (atlas !== undefined) {
      applyInverse(packedLocal, 0, source[i]! * atlas.originalWidth, source[i + 1]! * atlas.originalHeight, point);
      x = point[0]!;
      y = point[1]!;
    }

    uvs[i] = (frame.x + x) / texture.width;
    uvs[i + 1] = (frame.y + y) / texture.height;
  }

  return true;
};
