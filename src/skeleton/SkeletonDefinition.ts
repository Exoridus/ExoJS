import type { AnimationClipDefinition, AnimationEvent } from '#animation/AnimationClip';
import type { BlendModes } from '#rendering/types';

/** Current version of the {@link SkeletonDefinition} format. */
export const skeletonFormatVersion = 1;

/**
 * How much of its parent's transform a bone inherits. The bone's origin
 * always follows the full parent transform; the modes differ in what its
 * rotation and scale receive.
 *
 * `'all'` (default) composes the full parent transform. `'translation'`
 * keeps the bone's own rotation and scale relative to the skeleton, for a
 * stabilized head, a turret, or a part that must stay upright.
 *
 * `'noRotationOrReflection'` receives the parent's stretch along the
 * parent's +x axis and perpendicular to it, applied in the parent's current
 * orientation, but not its rotation, shear or reflection: a foot tip that
 * stays level while the leg scales.
 *
 * `'noScale'` turns with the direction the parent maps the bone's local +x
 * axis to and mirrors with a reflecting parent, but receives no parent scale
 * or shear; a parent that maps that axis to zero collapses the bone.
 * `'noScaleOrReflection'` is `'noScale'` without the mirroring.
 */
export type BoneInherit = 'all' | 'translation' | 'noRotationOrReflection' | 'noScale' | 'noScaleOrReflection';

/** One bone of a rig. Positions are in pixels, rotations in degrees, relative to the parent. */
export interface BoneDefinition {
  readonly name: string;
  readonly parent?: string;
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  /** Length along the bone's local +x axis; the reach used by IK for a chain's last bone. */
  readonly length?: number;
  readonly inherit?: BoneInherit;
}

/** A draw-order entry that shows one attachment at a time, carried by a bone. Slots draw in declaration order. */
export interface SlotDefinition {
  readonly name: string;
  readonly bone: string;
  /** Attachment shown in the setup pose; omitted or `null` shows nothing. */
  readonly attachment?: string | null;
  /** RGB tint, `0xRRGGBB`. Default white. */
  readonly color?: number;
  /** 0..1, default 1. */
  readonly alpha?: number;
  /** How the slot's attachments composite over what is drawn before them. Default `'normal'`. */
  readonly blend?: SlotBlend;
}

/** Slot blend modes; each maps to the {@link BlendModes} of the same meaning. */
export type SlotBlend = 'normal' | 'additive' | 'multiply' | 'screen';

/** A rigid textured quad positioned relative to its slot's bone. */
export interface RegionAttachmentDefinition {
  readonly type?: 'region';
  /** Texture region name; defaults to the attachment's own name. */
  readonly region?: string;
  readonly x?: number;
  readonly y?: number;
  readonly rotation?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  /** Displayed size; defaults to the region's size. */
  readonly width?: number;
  readonly height?: number;
  /** Point of the image placed at `x`/`y`, as a fraction of its size. Default 0.5 (center). */
  readonly pivotX?: number;
  readonly pivotY?: number;
}

/**
 * A textured triangle mesh. Without `weights`, `vertices` are in the slot
 * bone's space and the mesh moves rigidly with it. With `weights`, `vertices`
 * are in skeleton space in the setup pose and every vertex blends the
 * transforms of the bones that influence it.
 */
export interface MeshAttachmentDefinition {
  readonly type: 'mesh';
  readonly region?: string;
  /** Flat `x, y` pairs. */
  readonly vertices: readonly number[];
  /** Flat `u, v` pairs in 0..1 of the region, one pair per vertex. */
  readonly uvs: readonly number[];
  /** Vertex indices, three per triangle. */
  readonly triangles: readonly number[];
  /** Per vertex: the influencing bones and their weights. Weights are normalized per vertex. */
  readonly weights?: ReadonlyArray<ReadonlyArray<readonly [bone: string, weight: number]>>;
  /**
   * Named vertex offsets (blend shapes), flat `x, y` pairs, one per vertex,
   * in the same space as `vertices`. The slot channel `'<slot>/shape:<name>'`
   * weights a shape (rest 0, unclamped); the mesh shows its setup geometry plus
   * every weighted offset, recomputed each pose, so offsets never accumulate.
   * Names are per slot: a weight applies to whichever attachment the slot
   * shows, if it has a shape of that name.
   */
  readonly shapes?: Readonly<Record<string, readonly number[]>>;
}

/** An invisible polygon in its slot bone's space - a hit area, hurt box or trigger outline. */
export interface BoxAttachmentDefinition {
  readonly type: 'box';
  /** Flat `x, y` pairs, at least three points. */
  readonly vertices: readonly number[];
}

/**
 * A clipping polygon in its slot bone's space. While its slot shows it, every
 * slot drawn after it, up to and including `end`, is clipped to the polygon;
 * the polygon itself is not drawn. The polygon may be concave but must enclose
 * an area. A clip drawn while another clip is active is ignored, and sockets
 * are never clipped.
 */
export interface ClipAttachmentDefinition {
  readonly type: 'clip';
  /** Flat `x, y` pairs, at least three points. */
  readonly vertices: readonly number[];
  /**
   * Last slot (by name) the clip applies to. Omitted, or drawn before the clip
   * in the current draw order, the clip applies to every slot drawn after it.
   */
  readonly end?: string;
}

/** Describes a region, weighted mesh, box or clipping attachment before the skeleton creates its runtime slots. */
export type AttachmentDefinition =
  | RegionAttachmentDefinition
  | MeshAttachmentDefinition
  | BoxAttachmentDefinition
  | ClipAttachmentDefinition;

/** Attachments by slot name, then attachment name. */
export type SkinDefinition = Readonly<Record<string, Readonly<Record<string, AttachmentDefinition>>>>;

/** Rotates one or two bones so the end of the chain reaches a target bone. */
export interface IkConstraintDefinition {
  readonly type: 'ik';
  readonly name: string;
  /** `[bone]` aims one bone; `[upper, lower]` solves a two-bone limb. `lower` must be a child of `upper`. */
  readonly bones: readonly [string] | readonly [string, string];
  readonly target: string;
  /** Which way a two-bone limb bends: 1 (default) or -1. */
  readonly bend?: 1 | -1;
  /** 0..1 blend between the animated pose and the solution. Default 1. */
  readonly mix?: number;
}

/**
 * Solves a longer chain (tentacles, tails, segmented bodies) with FABRIK so
 * its tip reaches a target bone. Each bone must be the child of the previous one.
 */
export interface ChainConstraintDefinition {
  readonly type: 'chain';
  readonly name: string;
  readonly bones: readonly string[];
  readonly target: string;
  /** Keep the first bone where the pose puts it (default), or let the chain trail behind its tip. */
  readonly fixedRoot?: boolean;
  /** Solver passes per update. Default 8. */
  readonly iterations?: number;
  readonly mix?: number;
}

/** Describes a skeleton constraint that solves inverse kinematics or acts along a chain. */
export type ConstraintDefinition = IkConstraintDefinition | ChainConstraintDefinition;

/**
 * The engine-native, JSON-serializable rig format: bones, slots, skins,
 * constraints and animations. Author it in code, load it with the skeleton
 * asset type, or produce it with an importer.
 *
 * Animation tracks address the skeleton's channels: `'<bone>/x'`, `'/y'`,
 * `'/rotation'`, `'/scaleX'`, `'/scaleY'`; `'<slot>/attachment'`, `'/red'`,
 * `'/green'`, `'/blue'` (0..255), `'/alpha'` (0..1), `'/order'` (draw order,
 * stepped), `'<slot>/shape:<name>'` (mesh shape weight, see
 * {@link MeshAttachmentDefinition.shapes}); `'<constraint>/mix'`.
 */
export interface SkeletonDefinition<E extends AnimationEvent = AnimationEvent> {
  readonly format?: 'exojs-skeleton';
  readonly version?: typeof skeletonFormatVersion;
  readonly name?: string;
  readonly bones: readonly BoneDefinition[];
  readonly slots?: readonly SlotDefinition[];
  /** `default` holds the attachments every skin falls back to. */
  readonly skins?: Readonly<Record<string, SkinDefinition>>;
  readonly constraints?: readonly ConstraintDefinition[];
  readonly animations?: Readonly<Record<string, AnimationClipDefinition<E>>>;
  /** Image per region name, resolved against the definition's own location when loaded as an asset. */
  readonly images?: Readonly<Record<string, string>>;
}
