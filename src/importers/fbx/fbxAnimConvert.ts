import {
  type FbxProperty70,
  findChild,
  propertyAsCharByte,
  propertyAsNumber,
  readNodeBigInt64Array,
  readNodeInt32Array,
  readNodeKeyAttrDataFloat,
  readNodeNumberArray,
  readPropBigInt,
  readProperties70,
  readProperties70WithTemplate,
  readPropNumber,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import {
  buildFbxCurveData,
  evaluateFbxCurve,
  evaluateFbxLocalTrs,
  FBX_CURVE_CONSTANT_NEXT,
  FBX_CURVE_INTERP_CONSTANT,
  type FbxCurveData,
  type FbxTransformParams,
  isZeroVec3,
  ktimeToSeconds,
  type Quat4,
  type Vec3,
} from './fbxMath';
import type { FbxNormalizedAnimation, FbxNormalizedAnimationChannel } from './fbxNormalized';
import type { FbxGraphConnection, FbxGraphObject } from './fbxSkinConvert';

type OptionalDefaults = [number | undefined, number | undefined, number | undefined];

interface AnimatedNodeChannels {
  readonly translation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly rotation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly scaling: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly translationDefaults: OptionalDefaults;
  readonly rotationDefaults: OptionalDefaults;
  readonly scalingDefaults: OptionalDefaults;
}

const isIdentityQuat = (q: Quat4): boolean => Math.abs(q[0]) < 1e-5 && Math.abs(q[1]) < 1e-5 && Math.abs(q[2]) < 1e-5;
const isUniformScale = (s: Vec3): boolean => Math.abs(s[0] - s[1]) < 1e-5 && Math.abs(s[0] - s[2]) < 1e-5;
const isUnitScale = (s: Vec3): boolean => Math.abs(s[0] - 1) < 1e-6 && Math.abs(s[1] - 1) < 1e-6 && Math.abs(s[2] - 1) < 1e-6;

const isNonConstantExtrapolation = (
  node: FbxGraphObject['node'],
  nestedKey: 'Pre-Extrapolation' | 'Post-Extrapolation',
  propKey: 'PreExtrapolation' | 'PostExtrapolation',
): string | undefined => {
  const nested = findChild(node, nestedKey);

  if (nested !== undefined) {
    const typeProp = findChild(nested, 'Type')?.properties[0];
    const code = propertyAsCharByte(typeProp);

    // FBX uses 'C' (0x43) or 0/1 for Constant; 'R' (Repeat), 'M' (Mirror), 'K' (KeepSlope), 'E' (Reset), etc. are non-constant.
    if (code !== undefined && code !== 0 && code !== 1 && code !== 0x43) {
      return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : String(code);
    }
  }

  const direct = propertyAsNumber(findChild(node, propKey)?.properties[0]);

  if (direct !== undefined && Math.trunc(direct) !== 0) {
    return String(Math.trunc(direct));
  }

  const p70Val = Math.trunc(readPropNumber(readProperties70(node), propKey, 0));

  return p70Val !== 0 ? String(p70Val) : undefined;
};

const parseAllCurves = (list: readonly FbxGraphObject[], isAscii: boolean, diagnostics: FbxDiagnostic[]): Map<bigint, FbxCurveData> => {
  const curveById = new Map<bigint, FbxCurveData>();
  let warnedTangents = false;
  let warnedExtrapolation = false;

  for (const obj of list) {
    if (obj.kind !== 'AnimationCurve') {
      continue;
    }

    const keyTime = readNodeBigInt64Array(findChild(obj.node, 'KeyTime'), `AnimationCurve.${obj.id}.KeyTime`);
    const keyValue = readNodeNumberArray(findChild(obj.node, 'KeyValueFloat'), `AnimationCurve.${obj.id}.KeyValueFloat`);

    if (keyTime === undefined || keyValue === undefined || keyTime.length === 0) {
      continue;
    }

    const attrFlags = readNodeInt32Array(findChild(obj.node, 'KeyAttrFlags'), `AnimationCurve.${obj.id}.KeyAttrFlags`);
    const attrDataDecoded = readNodeKeyAttrDataFloat(
      findChild(obj.node, 'KeyAttrDataFloat'),
      isAscii,
      `AnimationCurve.${obj.id}.KeyAttrDataFloat`,
    );
    const attrRefCount = readNodeInt32Array(findChild(obj.node, 'KeyAttrRefCount'), `AnimationCurve.${obj.id}.KeyAttrRefCount`);
    const defaultValue = propertyAsNumber(findChild(obj.node, 'Default')?.properties[0]) ?? 0;

    const curve = buildFbxCurveData(
      keyTime,
      keyValue,
      attrFlags,
      attrDataDecoded?.values,
      attrRefCount,
      defaultValue,
      `AnimationCurve.${obj.id}`,
      attrDataDecoded?.bits,
    );

    if (curve.hasUnsupportedTangents && !warnedTangents) {
      warnedTangents = true;
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-feature',
          path: `AnimationCurve.${obj.id}`,
          message: 'AnimationCurve uses TCB or velocity tangent modes; evaluated as cubic Hermite.',
        }),
      );
    }

    const preExt = isNonConstantExtrapolation(obj.node, 'Pre-Extrapolation', 'PreExtrapolation');
    const postExt = isNonConstantExtrapolation(obj.node, 'Post-Extrapolation', 'PostExtrapolation');

    if ((preExt !== undefined || postExt !== undefined) && !warnedExtrapolation) {
      warnedExtrapolation = true;
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-feature',
          path: `AnimationCurve.${obj.id}`,
          message: `AnimationCurve uses Pre/Post-Extrapolation (${preExt ?? 'C'}/${postExt ?? 'C'}); native sampling clamps outside key range.`,
        }),
      );
    }

    curveById.set(obj.id, curve);
  }

  return curveById;
};

type CurveTriplet = [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];

const readCurveNodeAxes = (
  curveNodeId: bigint,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  curveById: ReadonlyMap<bigint, FbxCurveData>,
): { readonly axes: CurveTriplet; readonly minTime: number; readonly maxTime: number; readonly any: boolean } => {
  const axes: CurveTriplet = [undefined, undefined, undefined];
  let minTime = Infinity;
  let maxTime = -Infinity;

  for (const cConn of childrenOf.get(curveNodeId) ?? []) {
    if (cConn.kind !== 'OP') {
      continue;
    }

    const curve = curveById.get(cConn.childId);

    if (curve === undefined) {
      continue;
    }

    const axisProp = cConn.property.toLowerCase();

    if (axisProp.endsWith('|x') || axisProp === 'x') {
      axes[0] = curve;
    } else if (axisProp.endsWith('|y') || axisProp === 'y') {
      axes[1] = curve;
    } else if (axisProp.endsWith('|z') || axisProp === 'z') {
      axes[2] = curve;
    }

    if (curve.times.length > 0) {
      minTime = Math.min(minTime, curve.times[0] ?? 0);
      maxTime = Math.max(maxTime, curve.times[curve.times.length - 1] ?? 0);
    }
  }

  return { axes, minTime, maxTime, any: axes[0] !== undefined || axes[1] !== undefined || axes[2] !== undefined };
};

const selectAnimatedProperty = (
  entry: AnimatedNodeChannels,
  property: string,
): { readonly curves: CurveTriplet; readonly defaults: OptionalDefaults } | undefined => {
  if (property === 'Lcl Translation') {
    return { curves: entry.translation, defaults: entry.translationDefaults };
  }

  if (property === 'Lcl Rotation') {
    return { curves: entry.rotation, defaults: entry.rotationDefaults };
  }

  if (property === 'Lcl Scaling') {
    return { curves: entry.scaling, defaults: entry.scalingDefaults };
  }

  return undefined;
};

const readCurveNodeDefaults = (node: FbxGraphObject['node']): OptionalDefaults => {
  const props = readProperties70(node);
  const dx = props.has('d|X') ? readPropNumber(props, 'd|X', Number.NaN) : Number.NaN;
  const dy = props.has('d|Y') ? readPropNumber(props, 'd|Y', Number.NaN) : Number.NaN;
  const dz = props.has('d|Z') ? readPropNumber(props, 'd|Z', Number.NaN) : Number.NaN;

  return [Number.isFinite(dx) ? dx : undefined, Number.isFinite(dy) ? dy : undefined, Number.isFinite(dz) ? dz : undefined];
};

const collectLayerCurves = (
  baseLayerId: bigint,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  parentsOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  curveById: ReadonlyMap<bigint, FbxCurveData>,
): { readonly animatedByModelId: Map<bigint, AnimatedNodeChannels>; readonly minTime: number; readonly maxTime: number } => {
  const animatedByModelId = new Map<bigint, AnimatedNodeChannels>();
  let minTime = Infinity;
  let maxTime = -Infinity;

  for (const conn of childrenOf.get(baseLayerId) ?? []) {
    if (conn.kind !== 'OO') {
      continue;
    }

    const curveNode = byId.get(conn.childId);

    if (curveNode?.kind !== 'AnimationCurveNode') {
      continue;
    }

    const targetConns = (parentsOf.get(curveNode.id) ?? []).filter(c => c.kind === 'OP' && nodeIndexByModelId.has(c.parentId));

    if (targetConns.length === 0) {
      continue;
    }

    const read = readCurveNodeAxes(curveNode.id, childrenOf, curveById);

    if (!read.any) {
      continue;
    }

    const nodeDefaults = readCurveNodeDefaults(curveNode.node);
    minTime = Math.min(minTime, read.minTime);
    maxTime = Math.max(maxTime, read.maxTime);

    for (const targetConn of targetConns) {
      let entry = animatedByModelId.get(targetConn.parentId);

      if (entry === undefined) {
        entry = {
          translation: [undefined, undefined, undefined],
          rotation: [undefined, undefined, undefined],
          scaling: [undefined, undefined, undefined],
          translationDefaults: [undefined, undefined, undefined],
          rotationDefaults: [undefined, undefined, undefined],
          scalingDefaults: [undefined, undefined, undefined],
        };
        animatedByModelId.set(targetConn.parentId, entry);
      }

      const target = selectAnimatedProperty(entry, targetConn.property);

      if (target !== undefined) {
        target.curves[0] ??= read.axes[0];
        target.curves[1] ??= read.axes[1];
        target.curves[2] ??= read.axes[2];
        target.defaults[0] ??= nodeDefaults[0];
        target.defaults[1] ??= nodeDefaults[1];
        target.defaults[2] ??= nodeDefaults[2];
      }
    }
  }

  return { animatedByModelId, minTime, maxTime };
};

const sampleVec3Curves = (
  curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined],
  fallback: Vec3,
  absTime: number,
  curveDefaults?: readonly [number | undefined, number | undefined, number | undefined],
): Vec3 => [
  curves[0] === undefined ? (curveDefaults?.[0] ?? fallback[0]) : evaluateFbxCurve(curves[0], absTime),
  curves[1] === undefined ? (curveDefaults?.[1] ?? fallback[1]) : evaluateFbxCurve(curves[1], absTime),
  curves[2] === undefined ? (curveDefaults?.[2] ?? fallback[2]) : evaluateFbxCurve(curves[2], absTime),
];

const hasAnyCurve = (curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined]): boolean =>
  curves[0] !== undefined || curves[1] !== undefined || curves[2] !== undefined;

const alignHemisphere = (
  q: readonly [number, number, number, number],
  prev: readonly [number, number, number, number],
  align: boolean,
): readonly [number, number, number, number] => {
  if (align && q[0] * prev[0] + q[1] * prev[1] + q[2] * prev[2] + q[3] * prev[3] < 0) {
    return [-q[0], -q[1], -q[2], -q[3]];
  }

  return q;
};

const isPureStepCurves = (curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined]): boolean => {
  let any = false;

  for (const curve of curves) {
    if (curve === undefined) {
      continue;
    }

    any = true;

    // Native STEP is left-continuous (ConstantStandard); ConstantNext requires sampled boundary points.
    if (!curve.hasConstantKeys || curve.hasNonConstantKeys || curve.hasConstantNext) {
      return false;
    }
  }

  return any;
};

interface SampleTimeline {
  readonly relTimes: Float64Array;
  readonly absTimes: Float64Array;
}

const dedupTimelinePoints = (points: Array<{ readonly rel: number; readonly abs: number }>): SampleTimeline => {
  points.sort((a, b) => a.rel - b.rel);
  const rels: number[] = [];
  const abss: number[] = [];

  for (const pt of points) {
    if (rels.length === 0 || pt.rel - (rels[rels.length - 1] ?? -1) > 1e-9) {
      rels.push(pt.rel);
      abss.push(pt.abs);
    } else {
      // Prefer exact key timestamps when colliding with a uniform grid point.
      abss[abss.length - 1] = pt.abs;
    }
  }

  return { relTimes: Float64Array.from(rels), absTimes: Float64Array.from(abss) };
};

const collectStepTimes = (
  curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined],
  startTime: number,
  stopTime: number,
  duration: number,
): SampleTimeline => {
  const points: Array<{ readonly rel: number; readonly abs: number }> = [
    { rel: 0, abs: startTime },
    ...(duration > 0 ? [{ rel: duration, abs: stopTime }] : []),
  ];

  for (const curve of curves) {
    if (curve === undefined) {
      continue;
    }

    for (let i = 0; i < curve.times.length; i++) {
      const abs = curve.times[i] ?? 0;
      const rel = abs - startTime;

      if (rel > 1e-9 && rel <= duration + 1e-9) {
        points.push({ rel: Math.min(duration, rel), abs });
      }
    }
  }

  return dedupTimelinePoints(points);
};

const appendCurveStepBoundaries = (
  curve: FbxCurveData | undefined,
  startTime: number,
  duration: number,
  extra: Array<{ readonly rel: number; readonly abs: number }>,
): void => {
  if (curve?.hasConstantKeys !== true) {
    return;
  }

  for (let i = 0; i < curve.times.length - 1; i++) {
    const flag = curve.flags[i] ?? 0;

    if ((flag & FBX_CURVE_INTERP_CONSTANT) === 0) {
      continue;
    }

    // ConstantNext jumps right before times[i] (or right after start when i=0); ConstantStandard jumps right before times[i + 1].
    const isNext = (flag & FBX_CURVE_CONSTANT_NEXT) !== 0;
    const jumpAbs = isNext ? (curve.times[i] ?? 0) : (curve.times[i + 1] ?? 0);
    const jumpRel = jumpAbs - startTime;

    if (isNext && Math.abs(jumpRel) <= 1e-9 && duration > 2e-6) {
      extra.push({ rel: 1e-6, abs: jumpAbs + 1e-6 });
    } else if (jumpRel > 2e-6 && jumpRel <= duration + 1e-9) {
      const clampedRel = Math.min(duration, jumpRel);
      extra.push({ rel: clampedRel - 1e-6, abs: jumpAbs - 1e-6 }, { rel: clampedRel, abs: jumpAbs });
    }
  }
};

const buildNodeTimeline = (
  baseTimes: Float64Array,
  anim: AnimatedNodeChannels,
  parentScaleCurves: CurveTriplet | undefined,
  startTime: number,
  stopTime: number,
  duration: number,
): SampleTimeline => {
  const extra: Array<{ readonly rel: number; readonly abs: number }> = [];

  for (const curve of [...anim.translation, ...anim.rotation, ...anim.scaling, ...(parentScaleCurves ?? [])]) {
    appendCurveStepBoundaries(curve, startTime, duration, extra);
  }

  const lastIdx = baseTimes.length - 1;

  if (extra.length === 0) {
    const absTimes = new Float64Array(baseTimes.length);

    for (let i = 0; i < baseTimes.length; i++) {
      absTimes[i] = i === lastIdx && duration > 0 ? stopTime : startTime + (baseTimes[i] ?? 0);
    }

    return { relTimes: baseTimes, absTimes };
  }

  const points: Array<{ readonly rel: number; readonly abs: number }> = [];

  for (let i = 0; i < baseTimes.length; i++) {
    const rel = baseTimes[i] ?? 0;
    points.push({ rel, abs: i === lastIdx && duration > 0 ? stopTime : startTime + rel });
  }

  points.push(...extra);

  return dedupTimelinePoints(points);
};

interface ParentScaleContext {
  readonly inheritType: number;
  readonly parentStaticScale: Vec3;
  readonly parentScaleCurves: CurveTriplet | undefined;
  readonly parentScaleDefaults: OptionalDefaults | undefined;
  readonly modelName: string;
}

const pushAnimChannel = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  path: 'translation' | 'rotation' | 'scale',
  interpolation: 'STEP' | 'LINEAR',
  times: Float64Array,
  values: Float64Array,
  itemSize: 3 | 4,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): void => {
  if (++channelCounter.count > FBX_LIMITS.maxAnimationChannels) {
    failFbx(`AnimationStack.${stackName}`, `animation channel count exceeds limit (${FBX_LIMITS.maxAnimationChannels}).`, 'limit');
  }

  budget.add((times.length + values.length) * 8, `AnimationStack.${stackName}`);
  out.push({ nodeIndex, path, interpolation, times, values, itemSize });
};

const emitPureStepTranslation = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  startTime: number,
  stopTime: number,
  duration: number,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): void => {
  const { relTimes, absTimes } = collectStepTimes(anim.translation, startTime, stopTime, duration);
  const stepValues = new Float64Array(relTimes.length * 3);

  for (let s = 0; s < relTimes.length; s++) {
    const absTime = absTimes[s] ?? startTime;
    const trs = evaluateFbxLocalTrs(
      { ...base, lclTranslation: sampleVec3Curves(anim.translation, base.lclTranslation, absTime, anim.translationDefaults) },
      `AnimationStack.${stackName}`,
    );
    stepValues.set(trs.translation, s * 3);
  }

  pushAnimChannel(out, nodeIndex, 'translation', 'STEP', relTimes, stepValues, 3, stackName, budget, channelCounter);
};

const emitPureStepScale = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  startTime: number,
  stopTime: number,
  duration: number,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): void => {
  const { relTimes, absTimes } = collectStepTimes(anim.scaling, startTime, stopTime, duration);
  const stepValues = new Float64Array(relTimes.length * 3);

  for (let s = 0; s < relTimes.length; s++) {
    const absTime = absTimes[s] ?? startTime;
    stepValues.set(sampleVec3Curves(anim.scaling, base.lclScaling, absTime, anim.scalingDefaults), s * 3);
  }

  pushAnimChannel(out, nodeIndex, 'scale', 'STEP', relTimes, stepValues, 3, stackName, budget, channelCounter);
};

const applyChannelInheritScale = (
  sValues: Float64Array,
  rawScales: readonly Vec3[],
  parentScales: readonly Vec3[],
  canCompensateAll: boolean,
  modelName: string,
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): void => {
  if (!canCompensateAll && !warnedInherit.has(modelName)) {
    warnedInherit.add(modelName);
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${modelName}.InheritType`,
        message: `Animated node "${modelName}" uses InheritType=2 under non-uniform or zero parent scale with rotation; native Node3D uses RSrs inheritance.`,
      }),
    );
  }

  for (let s = 0; s < rawScales.length; s++) {
    const sc = rawScales[s] ?? [1, 1, 1];
    const ps = parentScales[s] ?? [1, 1, 1];
    const finalScale: Vec3 = canCompensateAll ? [sc[0] / ps[0], sc[1] / ps[1], sc[2] / ps[2]] : sc;
    sValues.set(finalScale, s * 3);
  }
};

const isShearFreeSample = (pScale: Vec3, rotation: Quat4): boolean => {
  const nonZero = Math.abs(pScale[0]) > 1e-9 && Math.abs(pScale[1]) > 1e-9 && Math.abs(pScale[2]) > 1e-9;

  return nonZero && (isUniformScale(pScale) || isIdentityQuat(rotation));
};

const sampleLinearNodeChannels = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  parentCtx: ParentScaleContext,
  timeline: SampleTimeline,
  sampleT: boolean,
  hasR: boolean,
  sampleS: boolean,
  needsInheritComp: boolean,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): void => {
  const hasT = hasAnyCurve(anim.translation);
  const hasS = hasAnyCurve(anim.scaling);
  const { relTimes, absTimes } = timeline;
  const sampleCount = relTimes.length;
  const tValues = sampleT ? new Float64Array(sampleCount * 3) : undefined;
  const rValues = hasR ? new Float64Array(sampleCount * 4) : undefined;
  const sValues = sampleS ? new Float64Array(sampleCount * 3) : undefined;
  const rawScales: Vec3[] = [];
  const parentScales: Vec3[] = [];
  let canCompensateAll = true;
  let prevQ: readonly [number, number, number, number] = [0, 0, 0, 1];

  for (let s = 0; s < sampleCount; s++) {
    const absTime = absTimes[s] ?? 0;
    const trs = evaluateFbxLocalTrs(
      {
        ...base,
        lclTranslation: hasT
          ? sampleVec3Curves(anim.translation, base.lclTranslation, absTime, anim.translationDefaults)
          : base.lclTranslation,
        lclRotation: hasR ? sampleVec3Curves(anim.rotation, base.lclRotation, absTime, anim.rotationDefaults) : base.lclRotation,
        lclScaling: hasS ? sampleVec3Curves(anim.scaling, base.lclScaling, absTime, anim.scalingDefaults) : base.lclScaling,
      },
      `AnimationStack.${stackName}`,
    );

    tValues?.set(trs.translation, s * 3);

    if (rValues !== undefined) {
      prevQ = alignHemisphere(trs.rotation, prevQ, s > 0);
      rValues.set(prevQ, s * 4);
    }

    if (sValues !== undefined) {
      if (needsInheritComp) {
        const pScale =
          parentCtx.parentScaleCurves !== undefined
            ? sampleVec3Curves(parentCtx.parentScaleCurves, parentCtx.parentStaticScale, absTime, parentCtx.parentScaleDefaults)
            : parentCtx.parentStaticScale;
        canCompensateAll &&= isShearFreeSample(pScale, trs.rotation);
        rawScales.push(trs.scale);
        parentScales.push(pScale);
      } else {
        sValues.set(trs.scale, s * 3);
      }
    }
  }

  if (sValues !== undefined && needsInheritComp) {
    applyChannelInheritScale(sValues, rawScales, parentScales, canCompensateAll, parentCtx.modelName, warnedInherit, diagnostics);
  }

  if (tValues !== undefined) {
    pushAnimChannel(out, nodeIndex, 'translation', 'LINEAR', Float64Array.from(relTimes), tValues, 3, stackName, budget, channelCounter);
  }

  if (rValues !== undefined) {
    pushAnimChannel(out, nodeIndex, 'rotation', 'LINEAR', Float64Array.from(relTimes), rValues, 4, stackName, budget, channelCounter);
  }

  if (sValues !== undefined) {
    pushAnimChannel(out, nodeIndex, 'scale', 'LINEAR', Float64Array.from(relTimes), sValues, 3, stackName, budget, channelCounter);
  }
};

const warnInherit0IfNeeded = (
  parentCtx: ParentScaleContext,
  hasParentScaleAnim: boolean,
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): void => {
  if (parentCtx.inheritType === 0 && hasParentScaleAnim && !warnedInherit.has(parentCtx.modelName)) {
    warnedInherit.add(parentCtx.modelName);
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${parentCtx.modelName}.InheritType`,
        message: `Node "${parentCtx.modelName}" uses InheritType=0 under animated parent scale; native Node3D uses RSrs inheritance.`,
      }),
    );
  }
};

interface NodeChannelFlags {
  readonly hasR: boolean;
  readonly hasParentScaleAnim: boolean;
  readonly needsInheritComp: boolean;
  readonly pureStepT: boolean;
  readonly pureStepS: boolean;
  readonly sampleT: boolean;
  readonly sampleS: boolean;
}

const computeNodeChannelFlags = (base: FbxTransformParams, anim: AnimatedNodeChannels, parentCtx: ParentScaleContext): NodeChannelFlags => {
  const hasT = hasAnyCurve(anim.translation);
  const hasR = hasAnyCurve(anim.rotation);
  const hasS = hasAnyCurve(anim.scaling);
  const hasParentScaleAnim = parentCtx.parentScaleCurves !== undefined && hasAnyCurve(parentCtx.parentScaleCurves);
  const needsInheritComp = parentCtx.inheritType === 2 && (hasParentScaleAnim || !isUnitScale(parentCtx.parentStaticScale));
  const hasPivotCoupling = !isZeroVec3(base.rotationPivot) || !isZeroVec3(base.scalingPivot) || !isZeroVec3(base.scalingOffset);
  const emitT = hasT || (hasPivotCoupling && (hasR || hasS));
  const emitS = hasS || (needsInheritComp && (hasParentScaleAnim || hasR));
  const pureStepT = emitT && !hasPivotCoupling && isPureStepCurves(anim.translation);
  const pureStepS = emitS && !needsInheritComp && isPureStepCurves(anim.scaling);

  return {
    hasR,
    hasParentScaleAnim,
    needsInheritComp,
    pureStepT,
    pureStepS,
    sampleT: emitT && !pureStepT,
    sampleS: emitS && !pureStepS,
  };
};

const sampleNodeChannels = (
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  parentCtx: ParentScaleContext,
  startTime: number,
  stopTime: number,
  duration: number,
  baseRelTimes: Float64Array,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): FbxNormalizedAnimationChannel[] => {
  const flags = computeNodeChannelFlags(base, anim, parentCtx);
  warnInherit0IfNeeded(parentCtx, flags.hasParentScaleAnim, warnedInherit, diagnostics);
  const out: FbxNormalizedAnimationChannel[] = [];

  if (flags.pureStepT) {
    emitPureStepTranslation(out, nodeIndex, base, anim, startTime, stopTime, duration, stackName, budget, channelCounter);
  }

  if (flags.pureStepS) {
    emitPureStepScale(out, nodeIndex, base, anim, startTime, stopTime, duration, stackName, budget, channelCounter);
  }

  if (flags.sampleT || flags.hasR || flags.sampleS) {
    const timeline = buildNodeTimeline(
      baseRelTimes,
      anim,
      flags.needsInheritComp ? parentCtx.parentScaleCurves : undefined,
      startTime,
      stopTime,
      duration,
    );
    sampleLinearNodeChannels(
      out,
      nodeIndex,
      base,
      anim,
      parentCtx,
      timeline,
      flags.sampleT,
      flags.hasR,
      flags.sampleS,
      flags.needsInheritComp,
      stackName,
      budget,
      channelCounter,
      warnedInherit,
      diagnostics,
    );
  }

  return out;
};

const resolveTimeSpan = (
  localStartTicks: bigint | undefined,
  localStopTicks: bigint | undefined,
  minCurveTime: number,
  maxCurveTime: number,
): { readonly startTime: number; readonly stopTime: number; readonly duration: number } => {
  let startTime = 0;

  if (localStartTicks !== undefined) {
    startTime = ktimeToSeconds(localStartTicks);
  } else if (localStopTicks === undefined && Number.isFinite(minCurveTime)) {
    startTime = minCurveTime;
  }

  let stopTime = startTime;

  if (localStopTicks !== undefined) {
    stopTime = ktimeToSeconds(localStopTicks);
  } else if (Number.isFinite(maxCurveTime)) {
    stopTime = maxCurveTime;
  }

  return { startTime, stopTime: Math.max(startTime, stopTime), duration: Math.max(0, stopTime - startTime) };
};

const includeInheritChildren = (
  animatedByModelId: Map<bigint, AnimatedNodeChannels>,
  inheritTypeByModelId: ReadonlyMap<bigint, number>,
  modelParentId: ReadonlyMap<bigint, bigint>,
): void => {
  for (const [childId, inheritType] of inheritTypeByModelId) {
    if (inheritType !== 2 && inheritType !== 0) {
      continue;
    }

    const parentId = modelParentId.get(childId);
    const parentAnim = parentId === undefined ? undefined : animatedByModelId.get(parentId);

    if (parentAnim !== undefined && hasAnyCurve(parentAnim.scaling) && !animatedByModelId.has(childId)) {
      animatedByModelId.set(childId, {
        translation: [undefined, undefined, undefined],
        rotation: [undefined, undefined, undefined],
        scaling: [undefined, undefined, undefined],
        translationDefaults: [undefined, undefined, undefined],
        rotationDefaults: [undefined, undefined, undefined],
        scalingDefaults: [undefined, undefined, undefined],
      });
    }
  }
};

const resolveStackBaseLayer = (
  stack: FbxGraphObject,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  diagnostics: FbxDiagnostic[],
): FbxGraphObject | undefined => {
  const layers = (childrenOf.get(stack.id) ?? [])
    .filter(conn => conn.kind === 'OO')
    .map(conn => byId.get(conn.childId))
    .filter((obj): obj is FbxGraphObject => obj?.kind === 'AnimationLayer');

  if (layers.length === 0) {
    return undefined;
  }

  if (layers.length > 1) {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-animation-layer',
        path: `AnimationStack.${stack.name}`,
        message: `AnimationStack "${stack.name}" has ${layers.length} AnimationLayers; only the base layer is sampled.`,
      }),
    );
  }

  return requireFbxValue(layers[0], `AnimationStack.${stack.name}`);
};

const buildParentScaleContext = (
  modelId: bigint,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  modelParentId: ReadonlyMap<bigint, bigint>,
  inheritTypeByModelId: ReadonlyMap<bigint, number>,
  transformParamsByModelId: ReadonlyMap<bigint, FbxTransformParams>,
  animatedByModelId: ReadonlyMap<bigint, AnimatedNodeChannels>,
): ParentScaleContext => {
  const parentId = modelParentId.get(modelId);
  const hasParent = parentId !== undefined && parentId !== 0n;
  const parentBase = hasParent ? transformParamsByModelId.get(parentId) : undefined;
  const parentAnim = hasParent ? animatedByModelId.get(parentId) : undefined;

  return {
    inheritType: inheritTypeByModelId.get(modelId) ?? 0,
    parentStaticScale: parentBase?.lclScaling ?? [1, 1, 1],
    parentScaleCurves: parentAnim?.scaling,
    parentScaleDefaults: parentAnim?.scalingDefaults,
    modelName: byId.get(modelId)?.name ?? String(modelId),
  };
};

const convertOneAnimationStack = (
  stack: FbxGraphObject,
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  parentsOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  modelParentId: ReadonlyMap<bigint, bigint>,
  inheritTypeByModelId: ReadonlyMap<bigint, number>,
  transformParamsByModelId: ReadonlyMap<bigint, FbxTransformParams>,
  curveById: ReadonlyMap<bigint, FbxCurveData>,
  animStackTemplateProps: ReadonlyMap<string, FbxProperty70> | undefined,
  sampleRate: number,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): FbxNormalizedAnimation | undefined => {
  const baseLayer = resolveStackBaseLayer(stack, byId, childrenOf, diagnostics);

  if (baseLayer === undefined) {
    return undefined;
  }

  const stackProps = readProperties70WithTemplate(stack.node, animStackTemplateProps);
  const { animatedByModelId, minTime, maxTime } = collectLayerCurves(
    baseLayer.id,
    byId,
    childrenOf,
    parentsOf,
    nodeIndexByModelId,
    curveById,
  );

  if (animatedByModelId.size === 0) {
    return undefined;
  }

  includeInheritChildren(animatedByModelId, inheritTypeByModelId, modelParentId);

  const ownStackProps = readProperties70(stack.node);
  const localStop = readPropBigInt(ownStackProps, 'LocalStop');
  const localStart =
    readPropBigInt(ownStackProps, 'LocalStart') ?? (localStop !== undefined ? readPropBigInt(stackProps, 'LocalStart') : undefined);
  const { startTime, stopTime, duration } = resolveTimeSpan(localStart, localStop, minTime, maxTime);

  const stepCount = duration === 0 ? 0 : Math.max(1, Math.ceil(duration * sampleRate - 1e-9));
  const sampleCount = stepCount + 1;

  if (sampleCount > FBX_LIMITS.maxAnimationSamplesPerChannel) {
    return failFbx(
      `AnimationStack.${stack.name}`,
      `sampled keyframe count (${sampleCount}) exceeds limit (${FBX_LIMITS.maxAnimationSamplesPerChannel}).`,
      'limit',
    );
  }

  const relTimes = new Float64Array(sampleCount);

  for (let s = 0; s < sampleCount; s++) {
    relTimes[s] = s === sampleCount - 1 ? duration : Math.min(duration, s / sampleRate);
  }

  const channels: FbxNormalizedAnimationChannel[] = [];

  for (const [modelId, anim] of animatedByModelId) {
    const nodeIndex = requireFbxValue(nodeIndexByModelId.get(modelId), `AnimationStack.${stack.name}`);
    const base = requireFbxValue(transformParamsByModelId.get(modelId), `AnimationStack.${stack.name}`);
    const parentCtx = buildParentScaleContext(
      modelId,
      byId,
      modelParentId,
      inheritTypeByModelId,
      transformParamsByModelId,
      animatedByModelId,
    );
    channels.push(
      ...sampleNodeChannels(
        nodeIndex,
        base,
        anim,
        parentCtx,
        startTime,
        stopTime,
        duration,
        relTimes,
        stack.name,
        budget,
        channelCounter,
        warnedInherit,
        diagnostics,
      ),
    );
  }

  return channels.length > 0 ? { name: stack.name, duration, sampleRate, channels } : undefined;
};

/** Convert FBX 7.4 AnimationStacks into sampled ExoJS-compatible TRS animation clips. */
export const convertFbxAnimations = (
  list: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  parentsOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  modelParentId: ReadonlyMap<bigint, bigint>,
  inheritTypeByModelId: ReadonlyMap<bigint, number>,
  transformParamsByModelId: ReadonlyMap<bigint, FbxTransformParams>,
  isAscii: boolean,
  rawSampleRate: number,
  budget: FbxDecodeBudget,
  diagnostics: FbxDiagnostic[],
  signal: AbortSignal | undefined,
  animStackTemplateProps?: ReadonlyMap<string, FbxProperty70>,
): FbxNormalizedAnimation[] => {
  const sampleRate = Math.max(1, Math.min(120, Number.isFinite(rawSampleRate) && rawSampleRate > 0 ? rawSampleRate : 30));
  const stacks = list.filter(obj => obj.kind === 'AnimationStack');

  if (stacks.length > FBX_LIMITS.maxAnimations) {
    return failFbx('Objects.AnimationStack', `animation stack count (${stacks.length}) exceeds limit.`, 'limit');
  }

  const curveById = parseAllCurves(list, isAscii, diagnostics);
  const animations: FbxNormalizedAnimation[] = [];
  const channelCounter = { count: 0 };
  const warnedInherit = new Set<string>();

  for (const stack of stacks) {
    checkAbort(signal);
    const converted = convertOneAnimationStack(
      stack,
      byId,
      childrenOf,
      parentsOf,
      nodeIndexByModelId,
      modelParentId,
      inheritTypeByModelId,
      transformParamsByModelId,
      curveById,
      animStackTemplateProps,
      sampleRate,
      budget,
      channelCounter,
      warnedInherit,
      diagnostics,
    );

    if (converted !== undefined) {
      animations.push(converted);
    }
  }

  return animations;
};
