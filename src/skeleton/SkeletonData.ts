import { AnimationClip, type AnimationEvent } from '#animation/AnimationClip';
import type { AssetFactory } from '#assets/AssetFactory';
import type { AssetSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import type { Rectangle } from '#math/Rectangle';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';
import { skeletonFormat } from '#skeleton/formats/skeletonFormat';

import {
  type Attachment,
  BoxAttachment,
  ClipAttachment,
  MeshAttachment,
  polygonArea,
  RegionAttachment,
  type SkeletonRegion,
} from './attachments';
import { applyInverse, applyInverseLinear, composeBone } from './math';
import type {
  AttachmentDefinition,
  BoneDefinition,
  BoneInherit,
  ConstraintDefinition,
  MeshAttachmentDefinition,
  SkeletonDefinition,
  SlotDefinition,
} from './SkeletonDefinition';
import { skeletonFormatVersion } from './SkeletonDefinition';
import { decodeDefinition, jsonStringCodec, resolveImageUrl } from './skeletonType';

/**
 * The statically known names of a skeleton rig. Generated asset types supply
 * them from a skeleton file; each defaults to any string.
 */
export interface SkeletonSchema {
  readonly bones: string;
  readonly slots: string;
  readonly skins: string;
  readonly attachments: string;
  readonly constraints: string;
  readonly animations: string;
}

const slotBlendModes: Readonly<Record<string, BlendModes>> = {
  normal: BlendModes.Normal,
  additive: BlendModes.Additive,
  multiply: BlendModes.Multiply,
  screen: BlendModes.Screen,
};

const inheritModes: readonly BoneInherit[] = ['all', 'translation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];

/**
 * A malformed {@link SkeletonDefinition}. `path` names the offending entry,
 * such as `bones[3].parent` or `skins.default.arm.sword.region`.
 */
export class SkeletonFormatError extends Error {
  public constructor(
    public readonly path: string,
    message: string,
  ) {
    super(`[SkeletonFormatError] ${path}: ${message}`);
    this.name = 'SkeletonFormatError';
  }
}

/** Where region attachments get their images: textures or texture frames by region name, or a spritesheet's frames. */
export type SkeletonRegions =
  | Readonly<Record<string, Texture | SkeletonRegion>>
  | { readonly texture: Texture; getFrame(name: string): Rectangle; hasFrame?(name: string): boolean };

/** Options for {@link SkeletonData}. */
export interface SkeletonDataOptions {
  readonly regions?: SkeletonRegions;
}

/** Setup values of a bone. */
export interface BoneData {
  readonly name: string;
  readonly index: number;
  /** Index of the parent, -1 for a root. Parents always precede their children. */
  readonly parent: number;
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly length: number;
  readonly inherit: BoneInherit;
}

/** Setup values of a slot. */
export interface SlotData {
  readonly name: string;
  readonly index: number;
  readonly bone: number;
  readonly attachment: string | null;
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
  readonly blendMode: BlendModes;
  /** Every mesh shape name the slot's attachments define, in first-seen order. */
  readonly shapes: readonly string[];
}

/** Compiled constraint settings. */
export interface ConstraintData {
  readonly type: 'ik' | 'chain';
  readonly name: string;
  readonly bones: readonly number[];
  readonly target: number;
  readonly bend: 1 | -1;
  readonly mix: number;
  readonly fixedRoot: boolean;
  readonly iterations: number;
}

const boneProperties = new Set(['x', 'y', 'rotation', 'scaleX', 'scaleY']);
const slotProperties = new Set(['attachment', 'red', 'green', 'blue', 'alpha', 'order']);
const constraintProperties = new Set(['mix']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const finite = (value: unknown, fallback: number, path: string): number => {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SkeletonFormatError(path, `must be a finite number (got ${JSON.stringify(value)})`);
  }

  return value;
};

const nonEmptyName = (value: unknown, path: string): string => {
  if (typeof value !== 'string' || value.length === 0 || value.includes('/')) {
    throw new SkeletonFormatError(path, `must be a non-empty string without '/' (got ${JSON.stringify(value)})`);
  }

  return value;
};

const numberArray = (value: unknown, path: string): readonly number[] => {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'number' || !Number.isFinite(entry))) {
    throw new SkeletonFormatError(path, 'must be an array of finite numbers');
  }

  return value as readonly number[];
};

const shapeOffsets = (value: unknown, length: number, path: string): Array<readonly [string, readonly number[]]> => {
  if (value === undefined) {
    return [];
  }

  if (!isRecord(value)) {
    throw new SkeletonFormatError(path, 'must be an object of offset arrays');
  }

  return Object.entries(value).map(([name, offsets]) => {
    const values = numberArray(offsets, `${path}.${name}`);

    if (values.length !== length) {
      throw new SkeletonFormatError(`${path}.${name}`, `needs ${length / 2} x, y pairs`);
    }

    return [nonEmptyName(name, `${path}.${name}`), values] as const;
  });
};

/** Parents before children, otherwise in declaration order. */
const sortBones = (bones: readonly BoneDefinition[]): BoneDefinition[] => {
  const byName = new Map<string, BoneDefinition>();

  for (const [index, bone] of bones.entries()) {
    if (!isRecord(bone)) {
      throw new SkeletonFormatError(`bones[${index}]`, 'must be an object');
    }

    const name = nonEmptyName(bone.name, `bones[${index}].name`);

    if (byName.has(name)) {
      throw new SkeletonFormatError(`bones[${index}].name`, `duplicate bone "${name}"`);
    }

    if (bone.parent !== undefined && !bones.some(other => isRecord(other) && other.name === bone.parent)) {
      throw new SkeletonFormatError(`bones[${index}].parent`, `unknown bone "${String(bone.parent)}"`);
    }

    byName.set(name, bone);
  }

  const sorted: BoneDefinition[] = [];
  const state = new Map<string, 'visiting' | 'done'>();

  const visit = (bone: BoneDefinition, chain: readonly string[]): void => {
    const status = state.get(bone.name);

    if (status === 'done') {
      return;
    }

    if (status === 'visiting') {
      throw new SkeletonFormatError(`bones.${bone.name}.parent`, `cycle: ${[...chain, bone.name].join(' -> ')}`);
    }

    state.set(bone.name, 'visiting');

    if (bone.parent !== undefined) {
      visit(byName.get(bone.parent)!, [...chain, bone.name]);
    }

    state.set(bone.name, 'done');
    sorted.push(bone);
  };

  for (const bone of bones) {
    visit(bone, []);
  }

  return sorted;
};

type SheetRegions = Extract<SkeletonRegions, { getFrame(name: string): Rectangle }>;

const isSheet = (regions: SkeletonRegions): regions is SheetRegions => typeof (regions as Partial<SheetRegions>).getFrame === 'function';

const resolveRegion = (regions: SkeletonRegions | undefined, name: string, path: string): SkeletonRegion => {
  if (regions !== undefined) {
    if (isSheet(regions)) {
      if (regions.hasFrame?.(name) !== false) {
        try {
          return { texture: regions.texture, frame: regions.getFrame(name) };
        } catch {
          // Reported below with the attachment's path.
        }
      }
    } else {
      const region = (regions as Readonly<Record<string, Texture | SkeletonRegion | undefined>>)[name];

      if (region instanceof Texture) {
        return { texture: region, frame: null };
      }

      if (region !== undefined) {
        return region;
      }
    }
  }

  throw new SkeletonFormatError(path, `region "${name}" is not provided; pass it in options.regions or list it in "images"`);
};

/**
 * A validated, immutable rig: bones, slots, skins, constraints and animation
 * clips. Build it once - in code, from a loaded asset or from an importer -
 * and instantiate it any number of times with {@link Skeleton}.
 *
 * @throws {@link SkeletonFormatError} for unknown references, cycles,
 *   duplicate names, invalid numbers, malformed meshes and animation tracks
 *   that address channels the rig does not have.
 *
 * `Schema` names the rig's bones, slots, skins, attachments, constraints and
 * animations when they are known statically - generated asset types supply it
 * from the skeleton file. It narrows the name parameters of the lookups; the
 * lookups keep their runtime behaviour for names the rig does not contain.
 */
export class SkeletonData<const E extends AnimationEvent = AnimationEvent, Schema extends SkeletonSchema = SkeletonSchema> {
  /**
   * The asset type that loads native skeleton files with their images.
   * Naming the class in a descriptor is enough to load one; no extension is
   * needed: `load({ type: SkeletonData, source: 'titan.skeleton.json' })`.
   */
  public static get assetType(): SkeletonAssetType {
    return skeletonType;
  }

  public readonly name: string;
  public readonly bones: readonly BoneData[];
  public readonly slots: readonly SlotData[];
  public readonly constraints: readonly ConstraintData[];
  /** Attachments by skin name, then slot index, then attachment name. */
  public readonly skins: ReadonlyMap<Schema['skins'], ReadonlyMap<number, ReadonlyMap<Schema['attachments'], Attachment>>>;
  /** Compiled clips retain the definition's authored event union; format validation does not validate game-specific payloads. */
  public readonly animations: ReadonlyMap<Schema['animations'], AnimationClip<E>>;
  /** Skeleton-space setup transforms, six numbers per bone. */
  public readonly setupWorld: Float64Array;

  private readonly _boneIndex = new Map<string, number>();
  private readonly _slotIndex = new Map<string, number>();
  private readonly _constraintIndex = new Map<string, number>();

  public constructor(definition: SkeletonDefinition<E>, options?: SkeletonDataOptions);
  /** Heterogeneous definitions without a shared event schema keep the untyped event contract. */
  /* eslint-disable @typescript-eslint/unified-signatures -- A union signature infers E before falling back and rejects heterogeneous definitions. */
  public constructor(definition: SkeletonDefinition & (AnimationEvent extends NoInfer<E> ? unknown : never), options?: SkeletonDataOptions);
  /* eslint-enable @typescript-eslint/unified-signatures */
  public constructor(definition: SkeletonDefinition<E>, options: SkeletonDataOptions = {}) {
    if (!isRecord(definition)) {
      throw new SkeletonFormatError('$', 'a skeleton definition must be an object');
    }

    // Typed input still arrives from JSON files and importers, so the literal fields are checked as data.
    const { format, version } = definition as { readonly format?: unknown; readonly version?: unknown };

    if (format !== undefined && format !== 'exojs-skeleton') {
      throw new SkeletonFormatError('format', `expected "exojs-skeleton" (got ${JSON.stringify(format)})`);
    }

    if (version !== undefined && version !== skeletonFormatVersion) {
      throw new SkeletonFormatError(
        'version',
        `unsupported version ${JSON.stringify(version)}; this runtime reads version ${skeletonFormatVersion}`,
      );
    }

    if (!Array.isArray(definition.bones) || definition.bones.length === 0) {
      throw new SkeletonFormatError('bones', 'must be a non-empty array');
    }

    this.name = definition.name ?? '';
    this.bones = this._compileBones(definition.bones);
    this.setupWorld = this._computeSetupWorld();
    const slots = this._compileSlots(definition.slots ?? []);

    this.skins = this._compileSkins(definition.skins ?? {}, options.regions);
    this.slots = slots.map(slot => {
      const shapes = new Set<string>();

      for (const skin of this.skins.values()) {
        for (const attachment of skin.get(slot.index)?.values() ?? []) {
          if (attachment.type === 'mesh') {
            for (const name of attachment.shapes.keys()) {
              shapes.add(name);
            }
          }
        }
      }

      return Object.freeze({ ...slot, shapes: [...shapes] });
    });
    this.constraints = this._compileConstraints(definition.constraints ?? []);
    this.animations = this._compileAnimations(definition.animations ?? {});

    this._checkSetupAttachments();
  }

  /** @throws When no bone has that name. */
  public boneIndex(name: Schema['bones']): number {
    const index = this._boneIndex.get(name);

    if (index === undefined) {
      throw new Error(`Skeleton "${this.name}" has no bone "${name}".`);
    }

    return index;
  }

  /** @throws When no slot has that name. */
  public slotIndex(name: Schema['slots']): number {
    const index = this._slotIndex.get(name);

    if (index === undefined) {
      throw new Error(`Skeleton "${this.name}" has no slot "${name}".`);
    }

    return index;
  }

  public findBone(name: Schema['bones']): BoneData | undefined {
    const index = this._boneIndex.get(name);

    return index === undefined ? undefined : this.bones[index];
  }

  public findSlot(name: Schema['slots']): SlotData | undefined {
    const index = this._slotIndex.get(name);

    return index === undefined ? undefined : this.slots[index];
  }

  public findConstraint(name: Schema['constraints']): ConstraintData | undefined {
    const index = this._constraintIndex.get(name);

    return index === undefined ? undefined : this.constraints[index];
  }

  /** @throws When the rig has no such animation. */
  public animation(name: Schema['animations']): AnimationClip<E> {
    const clip = this.animations.get(name);

    if (clip === undefined) {
      throw new Error(`Skeleton "${this.name}" has no animation "${name}". Animations: ${[...this.animations.keys()].join(', ')}.`);
    }

    return clip;
  }

  /** The attachment `name` of a slot in `skin`, falling back to the default skin. */
  public findAttachment(slot: number, name: Schema['attachments'], skin: Schema['skins'] = 'default'): Attachment | undefined {
    return this.skins.get(skin)?.get(slot)?.get(name) ?? this.skins.get('default')?.get(slot)?.get(name);
  }

  private _compileBones(definitions: readonly BoneDefinition[]): BoneData[] {
    return sortBones(definitions).map((bone, index) => {
      const path = `bones.${bone.name}`;
      const inherit: unknown = bone.inherit ?? 'all';

      if (!inheritModes.includes(inherit as BoneInherit)) {
        throw new SkeletonFormatError(
          `${path}.inherit`,
          `must be one of ${inheritModes.map(mode => `"${mode}"`).join(', ')} (got ${JSON.stringify(inherit)})`,
        );
      }

      this._boneIndex.set(bone.name, index);

      return Object.freeze({
        name: bone.name,
        index,
        parent: bone.parent === undefined ? -1 : this._boneIndex.get(bone.parent)!,
        x: finite(bone.x, 0, `${path}.x`),
        y: finite(bone.y, 0, `${path}.y`),
        rotation: finite(bone.rotation, 0, `${path}.rotation`),
        scaleX: finite(bone.scaleX, 1, `${path}.scaleX`),
        scaleY: finite(bone.scaleY, 1, `${path}.scaleY`),
        length: finite(bone.length, 0, `${path}.length`),
        inherit: inherit as BoneInherit,
      });
    });
  }

  private _computeSetupWorld(): Float64Array {
    const world = new Float64Array(this.bones.length * 6);
    const local = new Float64Array(5);

    for (const bone of this.bones) {
      local[0] = bone.x;
      local[1] = bone.y;
      local[2] = bone.rotation;
      local[3] = bone.scaleX;
      local[4] = bone.scaleY;
      composeBone(world, bone.index * 6, bone.parent * 6, local, 0, bone.inherit);
    }

    return world;
  }

  private _compileSlots(definitions: readonly SlotDefinition[]): Array<Omit<SlotData, 'shapes'>> {
    if (!Array.isArray(definitions)) {
      throw new SkeletonFormatError('slots', 'must be an array');
    }

    return definitions.map((definition, index) => {
      const path = `slots[${index}]`;

      if (!isRecord(definition)) {
        throw new SkeletonFormatError(path, 'must be an object');
      }

      const slot = definition as unknown as SlotDefinition;

      const name = nonEmptyName(slot.name, `${path}.name`);

      if (this._slotIndex.has(name)) {
        throw new SkeletonFormatError(`${path}.name`, `duplicate slot "${name}"`);
      }

      const bone = this._boneIndex.get(slot.bone);

      if (bone === undefined) {
        throw new SkeletonFormatError(`${path}.bone`, `unknown bone "${String(slot.bone)}"`);
      }

      const color = finite(slot.color, 0xffffff, `${path}.color`);
      const alpha = finite(slot.alpha, 1, `${path}.alpha`);
      const blendMode = slotBlendModes[(slot.blend as string | undefined) ?? 'normal'];

      if (blendMode === undefined) {
        throw new SkeletonFormatError(
          `${path}.blend`,
          `must be one of ${Object.keys(slotBlendModes).join(', ')} (got ${JSON.stringify(slot.blend)})`,
        );
      }

      this._slotIndex.set(name, index);

      return Object.freeze({
        name,
        index,
        bone,
        attachment: slot.attachment ?? null,
        red: (color >> 16) & 0xff,
        green: (color >> 8) & 0xff,
        blue: color & 0xff,
        alpha: Math.min(1, Math.max(0, alpha)),
        blendMode,
      });
    });
  }

  private _compileSkins(
    definitions: NonNullable<SkeletonDefinition['skins']>,
    regions: SkeletonRegions | undefined,
  ): Map<string, Map<number, Map<string, Attachment>>> {
    const skins = new Map<string, Map<number, Map<string, Attachment>>>();

    for (const [skinName, skin] of Object.entries(definitions)) {
      const slots = new Map<number, Map<string, Attachment>>();

      for (const [slotName, attachments] of Object.entries(skin)) {
        const slot = this._slotIndex.get(slotName);

        if (slot === undefined) {
          throw new SkeletonFormatError(`skins.${skinName}.${slotName}`, `unknown slot "${slotName}"`);
        }

        const compiled = new Map<string, Attachment>();

        for (const [attachmentName, attachment] of Object.entries(attachments)) {
          compiled.set(
            attachmentName,
            this._compileAttachment(attachmentName, attachment, regions, `skins.${skinName}.${slotName}.${attachmentName}`),
          );
        }

        slots.set(slot, compiled);
      }

      skins.set(skinName, slots);
    }

    return skins;
  }

  private _compileAttachment(
    name: string,
    definition: AttachmentDefinition,
    regions: SkeletonRegions | undefined,
    path: string,
  ): Attachment {
    if (!isRecord(definition)) {
      throw new SkeletonFormatError(path, 'must be an object');
    }

    switch (definition.type ?? 'region') {
      case 'region': {
        const region = definition as Exclude<AttachmentDefinition, { type: 'mesh' | 'box' | 'clip' }>;

        return new RegionAttachment(name, resolveRegion(regions, region.region ?? name, `${path}.region`), {
          x: finite(region.x, 0, `${path}.x`),
          y: finite(region.y, 0, `${path}.y`),
          rotation: finite(region.rotation, 0, `${path}.rotation`),
          scaleX: finite(region.scaleX, 1, `${path}.scaleX`),
          scaleY: finite(region.scaleY, 1, `${path}.scaleY`),
          ...(region.width !== undefined ? { width: finite(region.width, 0, `${path}.width`) } : {}),
          ...(region.height !== undefined ? { height: finite(region.height, 0, `${path}.height`) } : {}),
          pivotX: finite(region.pivotX, 0.5, `${path}.pivotX`),
          pivotY: finite(region.pivotY, 0.5, `${path}.pivotY`),
        });
      }
      case 'mesh':
        return this._compileMesh(name, definition as unknown as MeshAttachmentDefinition, regions, path);
      case 'box': {
        const vertices = numberArray(definition.vertices, `${path}.vertices`);

        if (vertices.length < 6 || vertices.length % 2 !== 0) {
          throw new SkeletonFormatError(`${path}.vertices`, 'needs at least three x, y pairs');
        }

        return new BoxAttachment(name, Float64Array.from(vertices));
      }
      case 'clip': {
        const vertices = numberArray(definition.vertices, `${path}.vertices`);
        const end: unknown = (definition as { end?: unknown }).end;
        let endIndex: number | undefined = -1;

        if (end !== undefined) {
          endIndex = typeof end === 'string' ? this._slotIndex.get(end) : undefined;
        }

        if (vertices.length < 6 || vertices.length % 2 !== 0) {
          throw new SkeletonFormatError(`${path}.vertices`, 'needs at least three x, y pairs');
        }

        if (endIndex === undefined) {
          throw new SkeletonFormatError(`${path}.end`, `unknown slot ${JSON.stringify(end)}`);
        }

        if (Math.abs(polygonArea(vertices)) < 1e-9) {
          throw new SkeletonFormatError(`${path}.vertices`, 'must enclose an area');
        }

        return new ClipAttachment(name, Float64Array.from(vertices), endIndex);
      }
      default:
        throw new SkeletonFormatError(`${path}.type`, `unknown attachment type ${JSON.stringify(definition.type)}`);
    }
  }

  private _compileMesh(
    name: string,
    definition: MeshAttachmentDefinition,
    regions: SkeletonRegions | undefined,
    path: string,
  ): MeshAttachment {
    const vertices = numberArray(definition.vertices, `${path}.vertices`);
    const uvs = numberArray(definition.uvs, `${path}.uvs`);
    const triangles = numberArray(definition.triangles, `${path}.triangles`);
    const vertexCount = vertices.length / 2;

    if (vertexCount < 3 || !Number.isInteger(vertexCount)) {
      throw new SkeletonFormatError(`${path}.vertices`, 'needs at least three x, y pairs');
    }

    if (uvs.length !== vertices.length) {
      throw new SkeletonFormatError(`${path}.uvs`, `has ${uvs.length / 2} pairs for ${vertexCount} vertices`);
    }

    if (
      triangles.length === 0 ||
      triangles.length % 3 !== 0 ||
      triangles.some(index => !Number.isInteger(index) || index < 0 || index >= vertexCount)
    ) {
      throw new SkeletonFormatError(`${path}.triangles`, `must be a non-empty multiple of 3 indices below ${vertexCount}`);
    }

    const region = resolveRegion(regions, definition.region ?? name, `${path}.region`);
    const indexArray = vertexCount > 65536 ? Uint32Array.from(triangles) : Uint16Array.from(triangles);

    const shapes = shapeOffsets(definition.shapes, vertices.length, `${path}.shapes`);

    if (definition.weights === undefined) {
      return new MeshAttachment(
        name,
        region,
        vertexCount,
        Float32Array.from(uvs),
        indexArray,
        Float64Array.from(vertices),
        null,
        null,
        null,
        null,
        new Map(shapes.map(([shape, offsets]) => [shape, Float64Array.from(offsets)])),
      );
    }

    return this._compileWeightedMesh(name, definition, region, vertexCount, vertices, Float32Array.from(uvs), indexArray, path, shapes);
  }

  private _compileWeightedMesh(
    name: string,
    definition: MeshAttachmentDefinition,
    region: SkeletonRegion,
    vertexCount: number,
    vertices: readonly number[],
    uvs: Float32Array,
    indexArray: Uint16Array | Uint32Array,
    path: string,
    shapes: ReadonlyArray<readonly [string, readonly number[]]>,
  ): MeshAttachment {
    const influencesByVertex: unknown = definition.weights;

    if (!Array.isArray(influencesByVertex) || influencesByVertex.length !== vertexCount) {
      throw new SkeletonFormatError(`${path}.weights`, `needs one entry per vertex (${vertexCount})`);
    }

    const starts = new Int32Array(vertexCount + 1);
    const bones: number[] = [];
    const weights: number[] = [];
    const offsets: number[] = [];
    const point = new Float64Array(2);

    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const influences: unknown = influencesByVertex[vertex];
      const where = `${path}.weights[${vertex}]`;

      if (!Array.isArray(influences) || influences.length === 0) {
        throw new SkeletonFormatError(where, 'needs at least one [bone, weight] influence');
      }

      starts[vertex] = bones.length;
      let total = 0;

      for (const influence of influences as ReadonlyArray<readonly [unknown, unknown]>) {
        const bone = typeof influence[0] === 'string' ? this._boneIndex.get(influence[0]) : undefined;
        const weight = influence[1];

        if (bone === undefined) {
          throw new SkeletonFormatError(where, `unknown bone ${JSON.stringify(influence[0])}`);
        }

        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
          throw new SkeletonFormatError(where, `weight for "${String(influence[0])}" must be a finite number >= 0`);
        }

        applyInverse(this.setupWorld, bone * 6, vertices[vertex * 2]!, vertices[vertex * 2 + 1]!, point, this.bones[bone]!.inherit);
        bones.push(bone);
        weights.push(weight);
        offsets.push(point[0]!, point[1]!);
        total += weight;
      }

      if (total <= 0) {
        throw new SkeletonFormatError(where, 'weights must not all be zero');
      }

      for (let i = starts[vertex]!; i < bones.length; i++) {
        weights[i]! /= total;
      }
    }

    starts[vertexCount] = bones.length;

    // A setup-space offset becomes, per influence, the offset in that bone's setup frame.
    const influenceShapes = new Map<string, Float64Array>();

    for (const [shape, delta] of shapes) {
      const out = new Float64Array(bones.length * 2);

      for (let vertex = 0; vertex < vertexCount; vertex++) {
        for (let i = starts[vertex]!; i < starts[vertex + 1]!; i++) {
          const bone = bones[i]!;

          point[0] = delta[vertex * 2]!;
          point[1] = delta[vertex * 2 + 1]!;
          applyInverseLinear(this.setupWorld, bone * 6, point, this.bones[bone]!.inherit);
          out.set(point, i * 2);
        }
      }

      influenceShapes.set(shape, out);
    }

    return new MeshAttachment(
      name,
      region,
      vertexCount,
      uvs,
      indexArray,
      null,
      starts,
      Int32Array.from(bones),
      Float64Array.from(weights),
      Float64Array.from(offsets),
      influenceShapes,
    );
  }

  private _compileConstraints(definitions: readonly ConstraintDefinition[]): ConstraintData[] {
    return definitions.map((constraint, index) => this._compileConstraint(constraint, `constraints[${index}]`, index));
  }

  private _constraintBones(constraint: ConstraintDefinition, path: string): number[] {
    const names: unknown = constraint.bones;
    const bones = (Array.isArray(names) ? (names as unknown[]) : []).map((bone, at) => {
      const resolved = typeof bone === 'string' ? this._boneIndex.get(bone) : undefined;

      if (resolved === undefined) {
        throw new SkeletonFormatError(`${path}.bones[${at}]`, `unknown bone ${JSON.stringify(bone)}`);
      }

      return resolved;
    });
    const minimum = constraint.type === 'ik' ? 1 : 2;
    const maximum = constraint.type === 'ik' ? 2 : Infinity;

    if (bones.length < minimum || bones.length > maximum) {
      throw new SkeletonFormatError(`${path}.bones`, constraint.type === 'ik' ? 'needs one or two bones' : 'needs at least two bones');
    }

    for (let at = 1; at < bones.length; at++) {
      if (this.bones[bones[at]!]!.parent !== bones[at - 1]) {
        throw new SkeletonFormatError(
          `${path}.bones[${at}]`,
          `"${this.bones[bones[at]!]!.name}" must be a child of "${this.bones[bones[at - 1]!]!.name}"`,
        );
      }
    }

    return bones;
  }

  private _compileConstraint(constraint: ConstraintDefinition, path: string, index: number): ConstraintData {
    const type: unknown = isRecord(constraint) ? constraint.type : undefined;

    if (type !== 'ik' && type !== 'chain') {
      throw new SkeletonFormatError(`${path}.type`, 'must be "ik" or "chain"');
    }

    const name = nonEmptyName(constraint.name, `${path}.name`);

    if (this._constraintIndex.has(name)) {
      throw new SkeletonFormatError(`${path}.name`, `duplicate constraint "${name}"`);
    }

    const bones = this._constraintBones(constraint, path);

    const target = this._boneIndex.get(constraint.target);

    if (target === undefined) {
      throw new SkeletonFormatError(`${path}.target`, `unknown bone ${JSON.stringify(constraint.target)}`);
    }

    for (let ancestor = target; ancestor >= 0; ancestor = this.bones[ancestor]!.parent) {
      if (bones.includes(ancestor)) {
        throw new SkeletonFormatError(`${path}.target`, `"${constraint.target}" is constrained by its own chain`);
      }
    }

    const iterations = constraint.type === 'chain' ? finite(constraint.iterations, 8, `${path}.iterations`) : 1;

    if (!Number.isInteger(iterations) || iterations < 1) {
      throw new SkeletonFormatError(`${path}.iterations`, 'must be a positive integer');
    }

    this._constraintIndex.set(name, index);

    return Object.freeze({
      type: constraint.type,
      name,
      bones,
      target,
      bend: constraint.type === 'ik' && constraint.bend === -1 ? -1 : 1,
      mix: Math.min(1, Math.max(0, finite(constraint.mix, 1, `${path}.mix`))),
      fixedRoot: constraint.type !== 'chain' || constraint.fixedRoot !== false,
      iterations,
    } satisfies ConstraintData);
  }

  private _compileAnimations(definitions: NonNullable<SkeletonDefinition<E>['animations']>): Map<string, AnimationClip<E>> {
    const animations = new Map<string, AnimationClip<E>>();

    for (const [name, definition] of Object.entries(definitions)) {
      let clip: AnimationClip<E>;

      try {
        clip = new AnimationClip<E>({ ...definition, name });
      } catch (error) {
        throw new SkeletonFormatError(`animations.${name}`, error instanceof Error ? error.message : String(error));
      }

      for (const channel of clip.paths) {
        this._checkChannel(channel, `animations.${name}.tracks["${channel}"]`);
      }

      animations.set(name, clip);
    }

    return animations;
  }

  private _checkChannel(channel: string, path: string): void {
    const separator = channel.indexOf('/');
    const owner = channel.slice(0, separator);
    const property = channel.slice(separator + 1);
    let valid = false;

    // A bone and a slot may share a name (Spine rigs often do); their property sets do not overlap.
    if (separator > 0) {
      valid =
        (this._boneIndex.has(owner) && boneProperties.has(property)) ||
        (this._slotIndex.has(owner) &&
          (slotProperties.has(property) ||
            (property.startsWith('shape:') && this.slots[this._slotIndex.get(owner)!]!.shapes.includes(property.slice(6))))) ||
        (this._constraintIndex.has(owner) && constraintProperties.has(property));
    }

    if (!valid) {
      throw new SkeletonFormatError(
        path,
        `not a channel of this skeleton; use "<bone>/x|y|rotation|scaleX|scaleY", "<slot>/attachment|red|green|blue|alpha|order|shape:<name>" or "<constraint>/mix"`,
      );
    }
  }

  private _checkSetupAttachments(): void {
    for (const slot of this.slots) {
      if (slot.attachment !== null && ![...this.skins.values()].some(skin => skin.get(slot.index)?.has(slot.attachment!) === true)) {
        throw new SkeletonFormatError(
          `slots[${slot.index}].attachment`,
          `"${slot.attachment}" is not an attachment of slot "${slot.name}" in any skin`,
        );
      }
    }
  }
}

/**
 * Engine-native skeleton files (`.skeleton.json`, a {@link SkeletonDefinition}).
 * Every entry of `images` is loaded as a texture, resolved against the
 * file's own location. The loader retains these dependencies while a scope
 * claims the skeleton asset. Keep that claim while using the resulting
 * {@link SkeletonData} or its instances; independently claimed images can
 * outlive it.
 */
export class SkeletonAssetType extends AssetType<SkeletonDefinition, SkeletonData, undefined, string> {
  public readonly id = skeletonFormat.id;
  public override readonly extensions = skeletonFormat.extensions;
  public override readonly _token = SkeletonData;
  public override readonly codec: AssetSourceCodec<SkeletonDefinition, string> = {
    fromResponse: (response, context) => jsonStringCodec.fromResponse(response, context),
    fromBytes: (bytes, context) => jsonStringCodec.fromBytes(bytes, context),
    decode: stored => Promise.resolve(decodeDefinition(JSON.parse(stored))),
  };

  public createFactory(): AssetFactory<SkeletonDefinition, SkeletonData> {
    return {
      async create(definition, context) {
        const entries = Object.entries(definition.images ?? {});
        const textures = await Promise.all(
          entries.map(async ([, image]): Promise<Texture> =>
            context.dependencies.load({ type: 'texture', source: resolveImageUrl(image, context.source) }),
          ),
        );
        const regions: Record<string, Texture> = {};

        for (const [index, [name]] of entries.entries()) {
          regions[name] = textures[index]!;
        }

        return new SkeletonData(definition, { regions });
      },
    };
  }
}

/** The skeleton asset type, installed on first use through {@link SkeletonData.assetType}. */
export const skeletonType = new SkeletonAssetType();
