// Entry of the @codexo/exojs/spine subpath: the Spine importer, kept apart from the runtime.

import type { AnimationClipDefinition, AnimationEvent, AnimationInterpolation, AnimationKey } from '#animation/AnimationClip';
import { Rectangle } from '#math/Rectangle';
import type { Texture } from '#rendering/texture/Texture';

import { polygonArea, type SkeletonRegion } from '#skeleton/attachments';
import { apply, composeBone } from '#skeleton/math';
import type {
  AttachmentDefinition,
  BoneDefinition,
  BoneInherit,
  ConstraintDefinition,
  MeshAttachmentDefinition,
  SkeletonDefinition,
  SkinDefinition,
  SlotDefinition,
} from '#skeleton/SkeletonDefinition';

/** Result of {@link convertSpineSkeleton}. */
export interface SpineConversion {
  readonly definition: SkeletonDefinition;
  /** Spine features the conversion dropped or approximated, one human-readable line each. */
  readonly warnings: readonly string[];
}

/** Options for {@link convertSpineSkeleton}. */
export interface SpineConversionOptions {
  /** Multiplies every position, length and size. Default 1. */
  readonly scale?: number;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
/** Spine is y-up; the engine is y-down. Avoids producing `-0`. */
const flip = (value: number): number => (value === 0 ? 0 : -value);

/** `RRGGBBAA` hex to engine channels. */
const parseColor = (hex: string | undefined): { rgb: number; alpha: number } => {
  if (hex === undefined || (hex.length !== 6 && hex.length !== 8) || !/^[\da-f]+$/i.test(hex)) {
    return { rgb: 0xffffff, alpha: 1 };
  }

  return { rgb: Number.parseInt(hex.slice(0, 6), 16), alpha: hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1 };
};

/** A cubic Bezier easing through (0,0), (x1,y1), (x2,y2), (1,1), solved for x by Newton iteration with a bisection fallback. */
const bezierEase = (x1: number, y1: number, x2: number, y2: number): ((t: number) => number) => {
  const coordinate = (t: number, a: number, b: number): number => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  const slope = (t: number, a: number, b: number): number => 3 * (1 - t) * (1 - t) * a + 6 * (1 - t) * t * (b - a) + 3 * t * t * (1 - b);

  return (x: number) => {
    if (x <= 0 || x >= 1) {
      return x <= 0 ? 0 : 1;
    }

    let t = x;

    for (let i = 0; i < 6; i++) {
      const derivative = slope(t, x1, x2);

      if (Math.abs(derivative) < 1e-6) {
        break;
      }

      t -= (coordinate(t, x1, x2) - x) / derivative;
    }

    if (!(t >= 0 && t <= 1) || Math.abs(coordinate(t, x1, x2) - x) > 1e-4) {
      let low = 0;
      let high = 1;

      t = x;

      for (let i = 0; i < 30; i++) {
        if (coordinate(t, x1, x2) < x) {
          low = t;
        } else {
          high = t;
        }

        t = (low + high) / 2;
      }
    }

    return coordinate(t, y1, y2);
  };
};

/**
 * The interpolation of the segment that starts at `key`, for value channel
 * `channel` (0 for x or a single value, 1 for y). Spine 4 stores absolute
 * `[time, value]` control points, four numbers per channel; Spine 3.8 stores
 * normalized points in `curve`, `c2`, `c3`, `c4`.
 */
const curveOf = (key: Json, next: Json | undefined, channel: number, from: number, to: number): AnimationInterpolation => {
  const curve = key.curve;

  if (curve === 'stepped') {
    return 'stepped';
  }

  if (next === undefined) {
    return 'linear';
  }

  if (Array.isArray(curve)) {
    const points = curve as number[];
    const o = channel * 4;

    if (points.length < o + 4) {
      return 'linear';
    }

    const start = num(key.time, 0);
    const span = num(next.time, 0) - start;
    const range = to - from;
    const nx = (value: number): number => (span > 0 ? (value - start) / span : 0);
    const ny = (value: number): number => (range !== 0 ? (value - from) / range : 0);
    const cx1 = nx(points[o]!);
    const cx2 = nx(points[o + 2]!);

    // A flat channel has no value curve to follow; its timing still eases.
    return range === 0 ? bezierEase(cx1, cx1, cx2, cx2) : bezierEase(cx1, ny(points[o + 1]!), cx2, ny(points[o + 3]!));
  }

  if (typeof curve === 'number') {
    return bezierEase(curve, num(key.c2, 0), num(key.c3, 1), num(key.c4, 1));
  }

  return 'linear';
};

const inheritOf = (transform: unknown, bone: string, warnings: string[]): BoneInherit => {
  if (transform === undefined || transform === 'normal') {
    return 'all';
  }

  if (transform === 'onlyTranslation') {
    return 'translation';
  }

  if (transform === 'noRotationOrReflection' || transform === 'noScale' || transform === 'noScaleOrReflection') {
    return transform;
  }

  warnings.push(`bone "${bone}": transform mode ${JSON.stringify(transform)} is not supported; it inherits everything.`);

  return 'all';
};

/**
 * Convert Spine skeleton JSON (the format of Spine 3.8 to 4.2 exports) into a
 * native {@link SkeletonDefinition}, for loading with {@link SkeletonData}.
 *
 * This is an independent reader of the documented export format; it contains
 * no Spine Runtimes code, and the result plays on the native runtime.
 * Authoring the source data still requires a Spine Editor license.
 *
 * Supported: bones (position, rotation, scale, length and every transform
 * mode as the matching {@link BoneInherit}), slots (color, setup attachment, draw
 * order and blend mode), skins in both the 3.8 object and the 4.x array form, region, mesh
 * (rigid and weighted), linked mesh, bounding box and clipping attachments, IK
 * constraints, and animations with bone rotate/translate/scale, slot
 * attachment and color, draw order, IK mix, event and deform timelines, with
 * linear, stepped and Bezier curves. Each deform key with offsets becomes a
 * mesh shape (see `MeshAttachmentDefinition.shapes`) named
 * `'<animation>#<attachment>#<key>'` (the skin precedes the attachment outside
 * the default skin, and `/` is written as `%2F`), shared with linked meshes that inherit timelines.
 * A weighted vertex receives the weight-blended offset of its influences, with
 * a warning when they disagree.
 *
 * Dropped with a warning: shear, unknown transform modes and blend modes, dark
 * (two-color) tint, path and point attachments, transform and path
 * constraints, sequence timelines, IK softness/stretch/compress, and weighted
 * bounding boxes and clipping polygons (converted to their setup pose on the
 * slot bone). Spine is
 * y-up; positions are mirrored into the engine's y-down space and rotations
 * keep their sign, which preserves the on-screen direction.
 *
 * @throws When `json` has no bone list.
 */
export const convertSpineSkeleton = (json: unknown, options: SpineConversionOptions = {}): SpineConversion => {
  if (!isObject(json) || !Array.isArray(json.bones)) {
    throw new Error('convertSpineSkeleton(): the input is not Spine skeleton JSON (no "bones" array).');
  }

  const scale = options.scale ?? 1;
  const warnings: string[] = [];
  const header = isObject(json.skeleton) ? json.skeleton : {};
  const version = str(header.spine) ?? 'unknown';

  if (!/^(3\.8|4\.[0-2])\b/.test(version)) {
    warnings.push(`Spine version ${version} is outside the tested 3.8 to 4.2 range.`);
  }

  const spineBones = list(json.bones).filter(isObject);
  const boneNames = spineBones.map(bone => String(bone.name));
  const bones: BoneDefinition[] = spineBones.map(bone => {
    const name = String(bone.name);

    if (num(bone.shearX, 0) !== 0 || num(bone.shearY, 0) !== 0) {
      warnings.push(`bone "${name}": shear is not supported and was dropped.`);
    }

    return {
      name,
      ...(str(bone.parent) !== undefined ? { parent: str(bone.parent)! } : {}),
      x: num(bone.x, 0) * scale,
      y: flip(num(bone.y, 0) * scale),
      rotation: num(bone.rotation, 0),
      scaleX: num(bone.scaleX, 1),
      scaleY: num(bone.scaleY, 1),
      length: num(bone.length, 0) * scale,
      inherit: inheritOf(bone.transform ?? bone.inherit, name, warnings),
    };
  });

  const setupWorld = computeSetupWorld(bones);
  const slotBone = new Map<string, number>();
  const slots: SlotDefinition[] = list(json.slots)
    .filter(isObject)
    .map(slot => {
      const name = String(slot.name);
      const color = parseColor(str(slot.color));

      const blend = slot.blend ?? 'normal';

      if (blend !== 'normal' && blend !== 'additive' && blend !== 'multiply' && blend !== 'screen') {
        warnings.push(`slot "${name}": blend mode ${JSON.stringify(slot.blend)} is not supported.`);
      }

      if (slot.dark !== undefined) {
        warnings.push(`slot "${name}": two-color tint is not supported.`);
      }

      slotBone.set(name, boneNames.indexOf(String(slot.bone)));

      return {
        name,
        bone: String(slot.bone),
        attachment: str(slot.attachment) ?? null,
        color: color.rgb,
        alpha: color.alpha,
        ...(blend === 'additive' || blend === 'multiply' || blend === 'screen' ? { blend } : {}),
      };
    });

  const droppedAttachments = new Map<string, Set<string>>();
  const skins = convertSkins(json.skins, { scale, warnings, boneNames, setupWorld, slotBone, droppedAttachments });

  for (const [index, slot] of slots.entries()) {
    if (slot.attachment != null && droppedAttachments.get(slot.name)?.has(slot.attachment) === true) {
      warnings.push(`slot "${slot.name}": setup attachment "${slot.attachment}" was dropped; the slot starts empty.`);
      slots[index] = { ...slot, attachment: null };
    }
  }

  const constraints: ConstraintDefinition[] = list(json.ik)
    .filter(isObject)
    .sort((a, b) => num(a.order, 0) - num(b.order, 0))
    .map(ik => ({
      type: 'ik',
      name: String(ik.name),
      bones: list(ik.bones).map(String) as [string] | [string, string],
      target: String(ik.target),
      bend: ik.bendPositive === false ? -1 : 1,
      mix: num(ik.mix, 1),
    }));

  for (const key of ['transform', 'path'] as const) {
    if (list(json[key]).length > 0) {
      warnings.push(`${key} constraints are not supported and were dropped.`);
    }
  }

  const eventDefaults = isObject(json.events) ? json.events : {};
  const animations: Record<string, AnimationClipDefinition> = {};

  for (const [name, animation] of Object.entries(isObject(json.animations) ? json.animations : {})) {
    if (isObject(animation)) {
      animations[name] = convertAnimation(name, animation, {
        scale,
        warnings,
        spineBones,
        slots,
        constraints,
        eventDefaults,
        droppedAttachments,
      });
    }
  }

  convertDeforms(json, skins, animations, { scale, warnings, setupWorld });

  return {
    definition: { format: 'exojs-skeleton', version: 1, name: str(header.name) ?? '', bones, slots, skins, constraints, animations },
    warnings,
  };
};

const computeSetupWorld = (bones: readonly BoneDefinition[]): Float64Array => {
  const world = new Float64Array(bones.length * 6);
  const local = new Float64Array(5);
  const index = new Map(bones.map((bone, i) => [bone.name, i]));

  for (const [i, bone] of bones.entries()) {
    const parent = bone.parent === undefined ? -1 : (index.get(bone.parent) ?? -1);

    local[0] = bone.x ?? 0;
    local[1] = bone.y ?? 0;
    local[2] = bone.rotation ?? 0;
    local[3] = bone.scaleX ?? 1;
    local[4] = bone.scaleY ?? 1;
    composeBone(world, i * 6, parent * 6, local, 0, bone.inherit ?? 'all');
  }

  return world;
};

interface SkinContext {
  readonly scale: number;
  readonly warnings: string[];
  readonly boneNames: readonly string[];
  readonly setupWorld: Float64Array;
  readonly slotBone: ReadonlyMap<string, number>;
  readonly droppedAttachments: Map<string, Set<string>>;
}

// 3.8: { skinName: { slot: { attachment } } }; 4.x: [{ name, attachments }].
const skinEntries = (input: unknown): Array<[string, Json]> =>
  Array.isArray(input)
    ? input.filter(isObject).map(skin => [String(skin.name), isObject(skin.attachments) ? skin.attachments : {}])
    : Object.entries(isObject(input) ? input : {}).map(([name, skin]) => [name, isObject(skin) ? skin : {}]);

const convertSkins = (input: unknown, context: SkinContext): Record<string, SkinDefinition> => {
  const entries = skinEntries(input);
  const skins: Record<string, Record<string, Record<string, AttachmentDefinition>>> = {};
  const meshes = new Map<string, Map<string, Json>>();

  for (const [skinName, slotsOfSkin] of entries) {
    const skinMeshes = new Map<string, Json>();

    meshes.set(skinName, skinMeshes);

    for (const [slot, attachments] of Object.entries(slotsOfSkin)) {
      for (const [name, attachment] of Object.entries(isObject(attachments) ? attachments : {})) {
        if (isObject(attachment) && (attachment.type ?? 'region') === 'mesh') {
          skinMeshes.set(`${slot}/${name}`, attachment);
        }
      }
    }
  }

  for (const [skinName, slotsOfSkin] of entries) {
    const skin: Record<string, Record<string, AttachmentDefinition>> = {};

    for (const [slot, attachments] of Object.entries(slotsOfSkin)) {
      const converted: Record<string, AttachmentDefinition> = {};

      for (const [name, attachment] of Object.entries(isObject(attachments) ? attachments : {})) {
        if (!isObject(attachment)) {
          continue;
        }

        const result = convertAttachment(slot, name, attachment, meshes, context);

        if (result !== null) {
          converted[name] = result;
        } else {
          let dropped = context.droppedAttachments.get(slot);

          if (dropped === undefined) {
            dropped = new Set();
            context.droppedAttachments.set(slot, dropped);
          }

          dropped.add(name);
        }
      }

      skin[slot] = converted;
    }

    skins[skinName] = skin;
  }

  // A shared attachment key remains usable when another skin supplies a supported image.
  for (const skin of Object.values(skins)) {
    for (const [slot, attachments] of Object.entries(skin)) {
      for (const name of Object.keys(attachments)) {
        context.droppedAttachments.get(slot)?.delete(name);
      }
    }
  }

  return skins;
};

const convertAttachment = (
  slot: string,
  name: string,
  attachment: Json,
  meshes: ReadonlyMap<string, ReadonlyMap<string, Json>>,
  context: SkinContext,
): AttachmentDefinition | null => {
  const { scale, warnings } = context;
  const type = str(attachment.type) ?? 'region';
  const path = str(attachment.path) ?? str(attachment.name) ?? name;

  switch (type) {
    case 'region':
      return {
        region: path,
        x: num(attachment.x, 0) * scale,
        y: flip(num(attachment.y, 0) * scale),
        rotation: num(attachment.rotation, 0),
        scaleX: num(attachment.scaleX, 1),
        scaleY: num(attachment.scaleY, 1),
        width: num(attachment.width, 32) * scale,
        height: num(attachment.height, 32) * scale,
      };
    case 'mesh':
      return convertMesh(slot, name, path, attachment, context);
    case 'linkedmesh': {
      const parent = meshes.get(str(attachment.skin) ?? 'default')?.get(`${slot}/${String(attachment.parent)}`);

      if (parent === undefined) {
        warnings.push(`slot "${slot}" attachment "${name}": linked mesh parent "${String(attachment.parent)}" not found.`);

        return null;
      }

      return convertMesh(slot, name, path, parent, context);
    }
    case 'boundingbox': {
      const vertices = vertexPositions(slot, name, list(attachment.vertices).map(Number), num(attachment.vertexCount, 0), context, true);

      return vertices === null ? null : { type: 'box', vertices: vertices.local };
    }
    case 'clipping': {
      const vertices = vertexPositions(slot, name, list(attachment.vertices).map(Number), num(attachment.vertexCount, 0), context, true);
      const end = str(attachment.end);

      if (vertices === null || vertices.local.length < 6 || Math.abs(polygonArea(vertices.local)) < 1e-9) {
        context.warnings.push(`slot "${slot}" attachment "${name}": clipping polygon encloses no area; dropped.`);

        return null;
      }

      return { type: 'clip', vertices: vertices.local, ...(end === undefined ? {} : { end }) };
    }
    default:
      warnings.push(`slot "${slot}" attachment "${name}": ${type} attachments are not supported.`);

      return null;
  }
};

const convertMesh = (slot: string, name: string, path: string, mesh: Json, context: SkinContext): AttachmentDefinition | null => {
  const uvs = list(mesh.uvs).map(Number);
  const vertexCount = uvs.length / 2;
  const positions = vertexPositions(slot, name, list(mesh.vertices).map(Number), vertexCount, context, false);

  if (positions === null) {
    return null;
  }

  return {
    type: 'mesh',
    region: path,
    uvs,
    triangles: list(mesh.triangles).map(Number),
    vertices: positions.weights === null ? positions.local : positions.skeleton,
    ...(positions.weights === null ? {} : { weights: positions.weights }),
  };
};

/**
 * Decode Spine vertices: `x, y` pairs (rigid), or per vertex
 * `count, (bone, x, y, weight) * count` in each bone's setup space (weighted).
 * Weighted positions are resolved into skeleton space with the setup pose.
 */
const vertexPositions = (
  slot: string,
  name: string,
  raw: readonly number[],
  vertexCount: number,
  context: SkinContext,
  rigidOnly: boolean,
): { local: number[]; skeleton: number[]; weights: Array<Array<[string, number]>> | null } | null => {
  const { scale, warnings, boneNames, setupWorld, slotBone } = context;

  if (raw.length === vertexCount * 2) {
    const local = raw.map((value, index) => (index % 2 === 0 ? value * scale : flip(value * scale)));

    return { local, skeleton: local, weights: null };
  }

  const skeleton: number[] = [];
  const weights: Array<Array<[string, number]>> = [];
  const point = new Float64Array(2);
  let cursor = 0;

  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const count = raw[cursor++] ?? 0;
    const influences: Array<[string, number]> = [];
    let x = 0;
    let y = 0;

    for (let i = 0; i < count; i++) {
      const bone = raw[cursor]!;
      const weight = raw[cursor + 3]!;

      apply(setupWorld, bone * 6, raw[cursor + 1]! * scale, flip(raw[cursor + 2]! * scale), point);
      x += point[0]! * weight;
      y += point[1]! * weight;
      influences.push([boneNames[bone] ?? String(bone), weight]);
      cursor += 4;
    }

    skeleton.push(x, y);
    weights.push(influences);
  }

  if (cursor !== raw.length) {
    warnings.push(`slot "${slot}" attachment "${name}": malformed weighted vertices; skipped.`);

    return null;
  }

  if (!rigidOnly) {
    return { local: skeleton, skeleton, weights };
  }

  // A box cannot be weighted natively: keep its setup shape on the slot bone.
  warnings.push(`slot "${slot}" attachment "${name}": weighted polygon (bounding box or clipping) follows its slot bone only.`);

  const bone = slotBone.get(slot) ?? 0;
  const a = setupWorld[bone * 6]!;
  const b = setupWorld[bone * 6 + 1]!;
  const c = setupWorld[bone * 6 + 2]!;
  const d = setupWorld[bone * 6 + 3]!;
  const det = a * d - b * c || 1;
  const local: number[] = [];

  for (let i = 0; i < skeleton.length; i += 2) {
    const dx = skeleton[i]! - setupWorld[bone * 6 + 4]!;
    const dy = skeleton[i + 1]! - setupWorld[bone * 6 + 5]!;

    local.push((d * dx - b * dy) / det, (a * dy - c * dx) / det);
  }

  return { local, skeleton: local, weights: null };
};

interface AnimationContext {
  readonly scale: number;
  readonly warnings: string[];
  readonly spineBones: readonly Json[];
  readonly slots: readonly SlotDefinition[];
  readonly constraints: readonly ConstraintDefinition[];
  readonly eventDefaults: Json;
  readonly droppedAttachments: ReadonlyMap<string, ReadonlySet<string>>;
}

const keysOf = (timeline: unknown): Json[] => list(timeline).filter(isObject);

/** Retain setup values before delayed imported keys without changing native first-key holding. */
const withSetupKey = (keys: AnimationKey[], setup: unknown): AnimationKey[] => {
  if (keys.length > 0 && keys[0]![0] > 0) {
    keys.unshift([0, setup, 'stepped']);
  }

  return keys;
};

/** Convert one value channel of a timeline into absolute engine keys. */
const channel = (
  keys: readonly Json[],
  read: (key: Json) => number,
  index: number,
  toEngine: (value: number) => number,
  setup = toEngine(read({})),
): AnimationKey[] =>
  withSetupKey(
    keys.map((key, i) => {
      const next = keys[i + 1];
      const value = read(key);

      return [num(key.time, 0), toEngine(value), curveOf(key, next, index, value, next === undefined ? value : read(next))];
    }),
    setup,
  );

const setupMix = (constraints: readonly ConstraintDefinition[], name: string): number =>
  constraints.find(constraint => constraint.name === name)?.mix ?? 1;

const convertAnimation = (name: string, animation: Json, context: AnimationContext): AnimationClipDefinition => {
  const { scale, warnings, spineBones, slots, constraints, eventDefaults, droppedAttachments } = context;
  const tracks: Record<string, AnimationKey[]> = {};
  let end = 0;

  const track = (path: string, keys: AnimationKey[]): void => {
    if (keys.length > 0) {
      tracks[path] = keys;
      end = Math.max(end, keys[keys.length - 1]![0]);
    }
  };

  for (const [boneName, timelines] of Object.entries(isObject(animation.bones) ? animation.bones : {})) {
    const bone = spineBones.find(candidate => candidate.name === boneName) ?? {};
    const setup = {
      x: num(bone.x, 0),
      y: num(bone.y, 0),
      rotation: num(bone.rotation, 0),
      scaleX: num(bone.scaleX, 1),
      scaleY: num(bone.scaleY, 1),
    };
    const groups = isObject(timelines) ? timelines : {};

    // Spine bone timelines are relative to the setup pose: rotation and translation add, scale multiplies.
    const rotate = keysOf(groups.rotate);

    track(
      `${boneName}/rotation`,
      channel(
        rotate,
        key => num(key.value ?? key.angle, 0),
        0,
        value => setup.rotation + value,
      ),
    );

    const translate = keysOf(groups.translate);

    track(
      `${boneName}/x`,
      channel(
        translate,
        key => num(key.x, 0),
        0,
        value => (setup.x + value) * scale,
      ),
    );
    track(
      `${boneName}/y`,
      channel(
        translate,
        key => num(key.y, 0),
        1,
        value => flip((setup.y + value) * scale),
      ),
    );

    const scaling = keysOf(groups.scale);

    track(
      `${boneName}/scaleX`,
      channel(
        scaling,
        key => num(key.x, 1),
        0,
        value => setup.scaleX * value,
      ),
    );
    track(
      `${boneName}/scaleY`,
      channel(
        scaling,
        key => num(key.y, 1),
        1,
        value => setup.scaleY * value,
      ),
    );

    for (const [kind, keys] of [
      ['translatex', 'x'],
      ['translatey', 'y'],
    ] as const) {
      const single = keysOf(groups[kind]);

      track(
        `${boneName}/${keys}`,
        channel(
          single,
          key => num(key.value, 0),
          0,
          value => (keys === 'x' ? (setup.x + value) * scale : flip((setup.y + value) * scale)),
        ),
      );
    }

    for (const unsupported of Object.keys(groups).filter(
      kind => !['rotate', 'translate', 'scale', 'translatex', 'translatey'].includes(kind),
    )) {
      warnings.push(`animation "${name}" bone "${boneName}": ${unsupported} timelines are not supported.`);
    }
  }

  for (const [slotName, timelines] of Object.entries(isObject(animation.slots) ? animation.slots : {})) {
    const setup = { attachment: null, color: 0xffffff, alpha: 1, ...slots.find(slot => slot.name === slotName) };
    const groups = isObject(timelines) ? timelines : {};
    const attachment = keysOf(groups.attachment);

    if (attachment.length > 0) {
      track(
        `${slotName}/attachment`,
        withSetupKey(
          attachment.map(key => {
            const attachmentName = str(key.name) ?? null;

            if (attachmentName !== null && droppedAttachments.get(slotName)?.has(attachmentName) === true) {
              warnings.push(`animation "${name}" slot "${slotName}": attachment "${attachmentName}" was dropped; its key shows nothing.`);

              return [num(key.time, 0), null];
            }

            return [num(key.time, 0), attachmentName];
          }),
          setup.attachment,
        ),
      );
    }

    const color = keysOf(groups.rgba ?? groups.color);

    if (color.length > 0) {
      const decoded = color.map(key => ({ key, color: parseColor(str(key.color)) }));
      const channelKeys = (pick: (rgb: number, alpha: number) => number, index: number): AnimationKey[] =>
        withSetupKey(
          decoded.map(({ key, color: value }, i) => {
            const next = decoded[i + 1];
            const current = pick(value.rgb, value.alpha);
            const divisor = index === 3 ? 1 : 255;

            return [
              num(key.time, 0),
              current,
              curveOf(
                key,
                next?.key,
                index,
                current / divisor,
                (next === undefined ? current : pick(next.color.rgb, next.color.alpha)) / divisor,
              ),
            ];
          }),
          pick(setup.color, setup.alpha),
        );

      track(
        `${slotName}/red`,
        channelKeys(rgb => (rgb >> 16) & 0xff, 0),
      );
      track(
        `${slotName}/green`,
        channelKeys(rgb => (rgb >> 8) & 0xff, 1),
      );
      track(
        `${slotName}/blue`,
        channelKeys(rgb => rgb & 0xff, 2),
      );
      track(
        `${slotName}/alpha`,
        channelKeys((_rgb, alpha) => alpha, 3),
      );
    }

    for (const unsupported of Object.keys(groups).filter(kind => !['attachment', 'rgba', 'color'].includes(kind))) {
      warnings.push(`animation "${name}" slot "${slotName}": ${unsupported} timelines are not supported.`);
    }
  }

  for (const [constraint, keys] of Object.entries(isObject(animation.ik) ? animation.ik : {})) {
    track(
      `${constraint}/mix`,
      channel(
        keysOf(keys),
        key => num(key.mix, 1),
        0,
        value => value,
        setupMix(constraints, constraint),
      ),
    );
  }

  const drawOrder = keysOf(animation.drawOrder ?? animation.draworder);

  if (drawOrder.length > 0) {
    const orders = drawOrder.map(key => ({ time: num(key.time, 0), order: resolveDrawOrder(slots, list(key.offsets).filter(isObject)) }));

    for (const [index, slot] of slots.entries()) {
      track(
        `${slot.name}/order`,
        withSetupKey(
          orders.map(({ time, order }) => [time, order[index]!, 'stepped']),
          index,
        ),
      );
    }
  }

  const events: AnimationEvent[] = keysOf(animation.events).map(key => {
    const eventName = String(key.name);
    const defaults = isObject(eventDefaults[eventName]) ? eventDefaults[eventName] : {};
    const time = num(key.time, 0);

    end = Math.max(end, time);

    return {
      name: eventName,
      time,
      data: {
        int: num(key.int ?? defaults.int, 0),
        float: num(key.float ?? defaults.float, 0),
        string: str(key.string ?? defaults.string) ?? '',
      },
    };
  });

  for (const unsupported of ['transform', 'path'].filter(kind => animation[kind] !== undefined)) {
    warnings.push(`animation "${name}": ${unsupported} timelines are not supported.`);
  }

  return { duration: end, tracks, events };
};

interface DeformContext {
  readonly scale: number;
  readonly warnings: string[];
  readonly setupWorld: Float64Array;
}

type MutableMesh = { -readonly [K in keyof MeshAttachmentDefinition]: MeshAttachmentDefinition[K] };

/**
 * Deform timelines become native mesh shapes: every key with offsets is a
 * shape, weighted 1 at its own time and cross-fading to its neighbours with
 * the key's curve, so the weights of adjacent keys always sum to 1. Weighted
 * offsets are stored per influence in Spine and per vertex natively; each
 * vertex receives the weight-blended setup-space offset of its influences.
 */
const convertDeforms = (
  json: Json,
  skins: Record<string, SkinDefinition>,
  animations: Record<string, AnimationClipDefinition>,
  context: DeformContext,
): void => {
  const sources = new Map(skinEntries(json.skins));

  for (const [animationName, animation] of Object.entries(isObject(json.animations) ? json.animations : {})) {
    const clip = animations[animationName];

    if (!isObject(animation) || clip === undefined) {
      continue;
    }

    const tracks = clip.tracks as Record<string, AnimationKey[]>;
    let end = clip.duration ?? 0;

    for (const timeline of deformTimelines(animationName, animation, context.warnings)) {
      for (const [path, keys] of convertDeform(animationName, timeline, sources, skins, context)) {
        tracks[path] = keys;
        end = Math.max(end, keys[keys.length - 1]![0]);
      }
    }

    (clip as { duration?: number }).duration = end;
  }
};

type DeformTimeline = readonly [skin: string, slot: string, attachment: string, keys: Json[]];

/** 3.8: `deform/<skin>/<slot>/<attachment>`; 4.x: `attachments/<skin>/<slot>/<attachment>/deform`. */
const deformTimelines = (animationName: string, animation: Json, warnings: string[]): DeformTimeline[] => {
  const timelines: DeformTimeline[] = [];

  const visit = (root: unknown, read: (slot: string, attachment: string, entry: unknown) => Json[] | undefined): void => {
    for (const [skin, slots] of Object.entries(isObject(root) ? root : {})) {
      for (const [slot, attachments] of Object.entries(isObject(slots) ? slots : {})) {
        for (const [attachment, entry] of Object.entries(isObject(attachments) ? attachments : {})) {
          const keys = read(slot, attachment, entry);

          if (keys !== undefined) {
            timelines.push([skin, slot, attachment, keys]);
          }
        }
      }
    }
  };

  visit(animation.deform, (_slot, _attachment, keys) => keysOf(keys));
  visit(animation.attachments, (slot, attachment, groups) => {
    const entries = isObject(groups) ? groups : {};

    for (const unsupported of Object.keys(entries).filter(name => name !== 'deform')) {
      warnings.push(`animation "${animationName}" slot "${slot}" attachment "${attachment}": ${unsupported} timelines are not supported.`);
    }

    return entries.deform === undefined ? undefined : keysOf(entries.deform);
  });

  return timelines;
};

/** Add one timeline's shapes to its mesh and the linked meshes sharing it; returns the weight tracks. */
const convertDeform = (
  animationName: string,
  [skin, slot, attachment, keys]: DeformTimeline,
  sources: ReadonlyMap<string, Json>,
  skins: Record<string, SkinDefinition>,
  context: DeformContext,
): Array<[string, AnimationKey[]]> => {
  const slotSources = sources.get(skin)?.[slot];
  const own = isObject(slotSources) ? slotSources[attachment] : undefined;
  // A linked mesh that keeps its own timelines stores no vertices; its offsets index the parent's.
  const source = isObject(own) && own.type === 'linkedmesh' ? meshSourceOf(sources, slot, own) : own;
  const target = skins[skin]?.[slot]?.[attachment] as MutableMesh | undefined;

  if (!isObject(source) || target?.type !== 'mesh' || keys.length === 0) {
    context.warnings.push(
      `animation "${animationName}" slot "${slot}": deform of "${attachment}" in skin "${skin}" has no converted mesh; dropped.`,
    );

    return [];
  }

  const offsets = deformOffsets(list(source.vertices).map(Number), target.vertices.length / 2, keys, context);

  if (offsets.disagreement > 1e-3 * context.scale) {
    context.warnings.push(
      `animation "${animationName}" slot "${slot}": weighted deform of "${attachment}" moves influences of one vertex differently (up to ${offsets.disagreement.toFixed(3)} px); their weighted average is used.`,
    );
  }

  // One weight track per slot: the name must tell apart every animation, skin and attachment it serves. Names cannot contain '/'.
  const prefix = `${animationName}#${skin === 'default' ? '' : `${skin}:`}${attachment}`.replaceAll('/', '%2F');
  const tracks: Array<[string, AnimationKey[]]> = [];

  for (const mesh of [target, ...linkedMeshes(sources, skins, skin, slot, attachment)]) {
    const shapes: Record<string, readonly number[]> = { ...mesh.shapes };

    for (const [k, shape] of offsets.keys.entries()) {
      if (shape !== null) {
        shapes[`${prefix}#${k}`] = shape;
      }
    }

    mesh.shapes = shapes;
  }

  for (const [k, shape] of offsets.keys.entries()) {
    if (shape !== null) {
      tracks.push([`${slot}/shape:${prefix}#${k}`, shapeWeightKeys(keys, k)]);
    }
  }

  return tracks;
};

/** Weight of the shape of key `k`: rising from the previous key, 1 at its own, falling to the next, each with the earlier key's curve. */
const shapeWeightKeys = (keys: readonly Json[], k: number): AnimationKey[] => {
  const time = (index: number): number => num(keys[index]!.time, 0);
  const ease = (index: number): AnimationInterpolation => curveOf(keys[index]!, keys[index + 1], 0, 0, 1);
  const weights: AnimationKey[] = [];

  if (k > 0) {
    weights.push([time(k - 1), 0, ease(k - 1)]);
  } else if (time(0) > 0) {
    weights.push([0, 0, 'stepped']);
  }

  if (k + 1 < keys.length) {
    weights.push([time(k), 1, ease(k)], [time(k + 1), 0]);
  } else {
    weights.push([time(k), 1]);
  }

  return weights;
};

/** The mesh source a linked mesh takes its geometry from. */
const meshSourceOf = (sources: ReadonlyMap<string, Json>, slot: string, linked: Json): unknown => {
  const slots = sources.get(str(linked.skin) ?? 'default')?.[slot];

  return isObject(slots) ? slots[str(linked.parent) ?? ''] : undefined;
};

/** Native meshes converted from linked meshes of `slot/attachment` in `skin` that share its deform timelines. */
const linkedMeshes = (
  sources: ReadonlyMap<string, Json>,
  skins: Record<string, SkinDefinition>,
  skin: string,
  slot: string,
  attachment: string,
): MutableMesh[] => {
  const result: MutableMesh[] = [];

  for (const [skinName, slots] of sources) {
    for (const [name, raw] of Object.entries(isObject(slots[slot]) ? slots[slot] : {})) {
      const shares = isObject(raw) && raw.type === 'linkedmesh' && raw.parent === attachment && (str(raw.skin) ?? 'default') === skin;
      const mesh = skins[skinName]?.[slot]?.[name] as MutableMesh | undefined;

      if (shares && raw.timelines !== false && raw.deform !== false && mesh?.type === 'mesh') {
        result.push(mesh);
      }
    }
  }

  return result;
};

/**
 * Per deform key, the native per-vertex offsets (`null` for a key without
 * offsets, which shows the setup geometry), and the largest disagreement
 * between the setup-space offsets of one weighted vertex's influences.
 */
const deformOffsets = (
  raw: readonly number[],
  vertexCount: number,
  keys: readonly Json[],
  context: DeformContext,
): { keys: Array<number[] | null>; disagreement: number } => {
  const { scale, setupWorld } = context;
  const weighted = raw.length !== vertexCount * 2;
  let disagreement = 0;

  const converted = keys.map(key => {
    const values = list(key.vertices).map(Number);

    if (values.every(value => value === 0)) {
      return null;
    }

    const start = num(key.offset, 0);

    const delta = (index: number): number => values[index - start] ?? 0;

    const out: number[] = [];

    if (!weighted) {
      for (let i = 0; i < vertexCount * 2; i += 2) {
        out.push(delta(i) * scale, flip(delta(i + 1) * scale));
      }

      return out;
    }

    let cursor = 0;
    let influence = 0;

    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const count = raw[cursor++] ?? 0;
      let x = 0;
      let y = 0;
      const xs: number[] = [];
      const ys: number[] = [];

      for (let i = 0; i < count; i++, influence++, cursor += 4) {
        const o = raw[cursor]! * 6;
        const dx = delta(influence * 2) * scale;
        const dy = flip(delta(influence * 2 + 1) * scale);
        const weight = raw[cursor + 3]!;
        const wx = setupWorld[o]! * dx + setupWorld[o + 1]! * dy;
        const wy = setupWorld[o + 2]! * dx + setupWorld[o + 3]! * dy;

        xs.push(wx);
        ys.push(wy);
        x += wx * weight;
        y += wy * weight;
      }

      for (let i = 0; i < xs.length; i++) {
        disagreement = Math.max(disagreement, Math.hypot(xs[i]! - x, ys[i]! - y));
      }

      out.push(x, y);
    }

    return out;
  });

  return { keys: converted, disagreement };
};

/**
 * Each slot's draw position for one draw-order key. Every listed slot moves
 * `offset` places from its setup position; the remaining positions are filled
 * by the other slots in setup order.
 */
const resolveDrawOrder = (slots: readonly SlotDefinition[], offsets: readonly Json[]): number[] => {
  const position = Array.from({ length: slots.length }, () => -1);
  const taken = new Set<number>();

  for (const offset of offsets) {
    const index = slots.findIndex(slot => slot.name === offset.slot);
    const target = index + num(offset.offset, 0);

    if (index !== -1 && target >= 0 && target < slots.length && !taken.has(target)) {
      position[index] = target;
      taken.add(target);
    }
  }

  let free = 0;

  for (let index = 0; index < slots.length; index++) {
    if (position[index] !== -1) {
      continue;
    }

    while (taken.has(free)) {
      free++;
    }

    position[index] = free;
    taken.add(free);
  }

  return position;
};

/** One region of a Spine (libGDX) texture atlas. */
export interface SpineAtlasRegion {
  readonly page: string;
  readonly x: number;
  readonly y: number;
  /** Packed dimensions before atlas rotation. */
  readonly width: number;
  readonly height: number;
  /** Layout for rotated or whitespace-stripped regions, when present. */
  readonly atlas?: NonNullable<SkeletonRegion['atlas']>;
}

/** A parsed Spine `.atlas` file: its page image names and regions. */
export interface SpineAtlas {
  readonly pages: readonly string[];
  readonly regions: ReadonlyMap<string, SpineAtlasRegion>;
}

const atlasRotation = (name: string, value: string | undefined): 0 | 90 | 180 | 270 => {
  if (value === 'true') {
    return 90;
  }

  const angle = value === undefined || value === 'false' ? 0 : Number(value);
  const rotation = ((angle % 360) + 360) % 360;

  if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) {
    throw new Error(`Spine atlas region "${name}" has an unsupported rotation; expected a quarter turn.`);
  }

  return rotation;
};

const atlasBounds = (name: string, bounds: number[]): [number, number, number, number] => {
  const [x, y, width, height] = bounds;

  if (bounds.length !== 4 || !bounds.every(Number.isSafeInteger) || x! < 0 || y! < 0 || width! <= 0 || height! <= 0) {
    throw new Error(`Spine atlas region "${name}" has no readable bounds.`);
  }

  return [x!, y!, width!, height!];
};

/**
 * Parse a Spine (libGDX format) `.atlas` file, the 4.x `bounds` form and the
 * 3.8 `xy`/`size` form. Rotation and whitespace stripping are normalized
 * into native atlas metadata; the original page texture remains shared.
 *
 * @throws On invalid bounds, offsets, or rotations other than quarter turns.
 */
export const parseSpineAtlas = (text: string): SpineAtlas => {
  const pages: string[] = [];
  const regions = new Map<string, SpineAtlasRegion>();
  let page: string | null = null;
  let region: { name: string; values: Map<string, string> } | null = null;

  const flush = (): void => {
    if (region === null || page === null) {
      return;
    }

    const values = region.values;
    const numbers = (key: string): number[] =>
      (values.get(key) ?? '').split(',').map(part => (part.trim() === '' ? Number.NaN : Number(part.trim())));
    const rotation = atlasRotation(region.name, values.get('rotate'));
    const bounds = values.has('bounds') ? numbers('bounds') : [...numbers('xy'), ...numbers('size')];
    const [x, y, width, height] = atlasBounds(region.name, bounds);

    const offset = values.has('offset') ? numbers('offset') : [0, 0];
    const original = values.has('orig') ? numbers('orig') : [width, height];
    const offsets = values.has('offsets') ? numbers('offsets') : [...offset, ...original];
    const [offsetX, bottom, originalWidth, originalHeight] = offsets;
    const offsetY = originalHeight! - height - bottom!;

    const validOffsets = offsets.length === 4 && offsets.every(Number.isSafeInteger);
    const fits = offsetX! >= 0 && bottom! >= 0 && offsetY >= 0 && offsetX! + width <= originalWidth!;

    if (!validOffsets || !fits) {
      throw new Error(`Spine atlas region "${region.name}" has invalid trim offsets.`);
    }

    const packed = rotation !== 0 || originalWidth !== width || originalHeight !== height;
    const metadata = { rotation, originalWidth: originalWidth!, originalHeight: originalHeight!, offsetX: offsetX!, offsetY } as const;
    const atlas = packed ? metadata : undefined;

    if (regions.has(region.name)) {
      throw new Error(`Spine atlas region "${region.name}" is repeated; indexed atlas sequences are not supported.`);
    }

    regions.set(region.name, { page, x, y, width, height, ...(atlas === undefined ? {} : { atlas }) });
    region = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();

    if (line.trim() === '') {
      flush();
      page = null;
      continue;
    }

    const colon = line.indexOf(':');

    if (colon !== -1 && (region !== null || page !== null)) {
      const key = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();

      if (region !== null) {
        region.values.set(key, value);
      }

      continue;
    }

    if (page === null) {
      page = line.trim();
      pages.push(page);
    } else {
      flush();
      region = { name: line.trim(), values: new Map() };
    }
  }

  flush();

  return { pages, regions };
};

/** Turn a parsed atlas into the `regions` option of {@link SkeletonData}, given a texture per page name. */
export const spineAtlasRegions = (atlas: SpineAtlas, pages: Readonly<Record<string, Texture>>): Record<string, SkeletonRegion> => {
  const regions: Record<string, SkeletonRegion> = {};

  for (const [name, region] of atlas.regions) {
    const texture = pages[region.page];

    if (texture === undefined) {
      throw new Error(`Spine atlas page "${region.page}" has no texture.`);
    }

    const rotated = region.atlas?.rotation === 90 || region.atlas?.rotation === 270;
    const frame = new Rectangle(region.x, region.y, rotated ? region.height : region.width, rotated ? region.width : region.height);

    regions[name] = { texture, frame, ...(region.atlas === undefined ? {} : { atlas: region.atlas }) };
  }

  return regions;
};
