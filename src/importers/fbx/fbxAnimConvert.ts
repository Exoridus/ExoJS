import {
  findChild,
  propertyAsNumber,
  readNodeBigInt64Array,
  readNodeInt32Array,
  readNodeKeyAttrDataFloat,
  readNodeNumberArray,
  readPropBigInt,
  readProperties70,
  readPropNumber,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import {
  buildFbxCurveData,
  evaluateFbxCurve,
  evaluateFbxLocalTrs,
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

interface AnimatedNodeChannels {
  readonly translation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly rotation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly scaling: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
}

const isIdentityQuat = (q: Quat4): boolean => Math.abs(q[0]) < 1e-5 && Math.abs(q[1]) < 1e-5 && Math.abs(q[2]) < 1e-5;
const isUniformScale = (s: Vec3): boolean => Math.abs(s[0] - s[1]) < 1e-5 && Math.abs(s[0] - s[2]) < 1e-5;
const isUnitScale = (s: Vec3): boolean => Math.abs(s[0] - 1) < 1e-6 && Math.abs(s[1] - 1) < 1e-6 && Math.abs(s[2] - 1) < 1e-6;

const readExtrapolation = (node: FbxGraphObject['node'], key: 'PreExtrapolation' | 'PostExtrapolation'): number => {
  const direct = propertyAsNumber(findChild(node, key)?.properties[0]);

  if (direct !== undefined) {
    return Math.trunc(direct);
  }

  return Math.trunc(readPropNumber(readProperties70(node), key, 0));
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

    const preExt = readExtrapolation(obj.node, 'PreExtrapolation');
    const postExt = readExtrapolation(obj.node, 'PostExtrapolation');

    if ((preExt !== 0 || postExt !== 0) && !warnedExtrapolation) {
      warnedExtrapolation = true;
      diagnostics.push(
        Object.freeze({
          code: 'unsupported-feature',
          path: `AnimationCurve.${obj.id}`,
          message: `AnimationCurve uses Pre/PostExtrapolation (${preExt}/${postExt}); native sampling clamps outside key range.`,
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

const selectAnimatedProperty = (entry: AnimatedNodeChannels, property: string): CurveTriplet | undefined => {
  if (property === 'Lcl Translation') {
    return entry.translation;
  }

  if (property === 'Lcl Rotation') {
    return entry.rotation;
  }

  if (property === 'Lcl Scaling') {
    return entry.scaling;
  }

  return undefined;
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

    minTime = Math.min(minTime, read.minTime);
    maxTime = Math.max(maxTime, read.maxTime);

    for (const targetConn of targetConns) {
      let entry = animatedByModelId.get(targetConn.parentId);

      if (entry === undefined) {
        entry = {
          translation: [undefined, undefined, undefined],
          rotation: [undefined, undefined, undefined],
          scaling: [undefined, undefined, undefined],
        };
        animatedByModelId.set(targetConn.parentId, entry);
      }

      const target = selectAnimatedProperty(entry, targetConn.property);

      if (target !== undefined) {
        target[0] ??= read.axes[0];
        target[1] ??= read.axes[1];
        target[2] ??= read.axes[2];
      }
    }
  }

  return { animatedByModelId, minTime, maxTime };
};

const sampleVec3Curves = (
  curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined],
  fallback: Vec3,
  absTime: number,
): Vec3 => [
  curves[0] === undefined ? fallback[0] : evaluateFbxCurve(curves[0], absTime),
  curves[1] === undefined ? fallback[1] : evaluateFbxCurve(curves[1], absTime),
  curves[2] === undefined ? fallback[2] : evaluateFbxCurve(curves[2], absTime),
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

    if (!curve.hasConstantKeys || curve.hasNonConstantKeys) {
      return false;
    }
  }

  return any;
};

const collectStepTimes = (
  curves: readonly [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined],
  startTime: number,
  duration: number,
): Float64Array => {
  const timeSet = new Set<number>([0, duration]);

  for (const curve of curves) {
    if (curve === undefined) {
      continue;
    }

    for (let i = 0; i < curve.times.length; i++) {
      const rel = (curve.times[i] ?? 0) - startTime;

      if (rel > 1e-9 && rel < duration - 1e-9) {
        timeSet.add(rel);
      }
    }
  }

  return Float64Array.from([...timeSet].sort((a, b) => a - b));
};

const buildNodeTimeline = (baseTimes: Float64Array, anim: AnimatedNodeChannels, startTime: number, duration: number): Float64Array => {
  const extra: number[] = [];
  const allCurves = [...anim.translation, ...anim.rotation, ...anim.scaling];

  for (const curve of allCurves) {
    if (curve?.hasConstantKeys !== true) {
      continue;
    }

    for (let i = 0; i < curve.times.length - 1; i++) {
      if (((curve.flags[i] ?? 0) & FBX_CURVE_INTERP_CONSTANT) === 0) {
        continue;
      }

      const relNext = (curve.times[i + 1] ?? 0) - startTime;

      if (relNext > 2e-6 && relNext < duration - 1e-9) {
        extra.push(relNext - 1e-6, relNext);
      }
    }
  }

  if (extra.length === 0) {
    return baseTimes;
  }

  const merged = [...baseTimes, ...extra].sort((a, b) => a - b);
  const dedup: number[] = [];

  for (const t of merged) {
    if (dedup.length === 0 || t - (dedup[dedup.length - 1] ?? -1) > 1e-9) {
      dedup.push(t);
    }
  }

  return Float64Array.from(dedup);
};

interface ParentScaleContext {
  readonly inheritType: number;
  readonly parentStaticScale: Vec3;
  readonly parentScaleCurves: CurveTriplet | undefined;
  readonly modelName: string;
}

const compensateAnimatedInheritScale = (
  scale: Vec3,
  rotation: Quat4,
  parentScale: Vec3,
  modelName: string,
  warnedInherit: Set<string>,
  diagnostics: FbxDiagnostic[],
): Vec3 => {
  const nonZero = Math.abs(parentScale[0]) > 1e-9 && Math.abs(parentScale[1]) > 1e-9 && Math.abs(parentScale[2]) > 1e-9;

  if (nonZero && (isUniformScale(parentScale) || isIdentityQuat(rotation))) {
    return [scale[0] / parentScale[0], scale[1] / parentScale[1], scale[2] / parentScale[2]];
  }

  if (!warnedInherit.has(modelName)) {
    warnedInherit.add(modelName);
    diagnostics.push(
      Object.freeze({
        code: 'transform-fallback',
        path: `Models.${modelName}.InheritType`,
        message: `Node "${modelName}" uses InheritType=2 under non-uniform parent scale with rotation; native Node3D uses RSrs inheritance.`,
      }),
    );
  }

  return scale;
};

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
  duration: number,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): void => {
  const stepTimes = collectStepTimes(anim.translation, startTime, duration);
  const stepValues = new Float64Array(stepTimes.length * 3);

  for (let s = 0; s < stepTimes.length; s++) {
    const absTime = startTime + (stepTimes[s] ?? 0);
    const trs = evaluateFbxLocalTrs(
      { ...base, lclTranslation: sampleVec3Curves(anim.translation, base.lclTranslation, absTime) },
      `AnimationStack.${stackName}`,
    );
    stepValues.set(trs.translation, s * 3);
  }

  pushAnimChannel(out, nodeIndex, 'translation', 'STEP', stepTimes, stepValues, 3, stackName, budget, channelCounter);
};

const emitPureStepScale = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  startTime: number,
  duration: number,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): void => {
  const stepTimes = collectStepTimes(anim.scaling, startTime, duration);
  const stepValues = new Float64Array(stepTimes.length * 3);

  for (let s = 0; s < stepTimes.length; s++) {
    const absTime = startTime + (stepTimes[s] ?? 0);
    stepValues.set(sampleVec3Curves(anim.scaling, base.lclScaling, absTime), s * 3);
  }

  pushAnimChannel(out, nodeIndex, 'scale', 'STEP', stepTimes, stepValues, 3, stackName, budget, channelCounter);
};

const sampleLinearNodeChannels = (
  out: FbxNormalizedAnimationChannel[],
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  parentCtx: ParentScaleContext,
  startTime: number,
  relTimes: Float64Array,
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
  const sampleCount = relTimes.length;
  const tValues = sampleT ? new Float64Array(sampleCount * 3) : undefined;
  const rValues = hasR ? new Float64Array(sampleCount * 4) : undefined;
  const sValues = sampleS ? new Float64Array(sampleCount * 3) : undefined;
  let prevQ: readonly [number, number, number, number] = [0, 0, 0, 1];

  for (let s = 0; s < sampleCount; s++) {
    const absTime = startTime + (relTimes[s] ?? 0);
    const trs = evaluateFbxLocalTrs(
      {
        ...base,
        lclTranslation: hasT ? sampleVec3Curves(anim.translation, base.lclTranslation, absTime) : base.lclTranslation,
        lclRotation: hasR ? sampleVec3Curves(anim.rotation, base.lclRotation, absTime) : base.lclRotation,
        lclScaling: hasS ? sampleVec3Curves(anim.scaling, base.lclScaling, absTime) : base.lclScaling,
      },
      `AnimationStack.${stackName}`,
    );

    tValues?.set(trs.translation, s * 3);

    if (rValues !== undefined) {
      prevQ = alignHemisphere(trs.rotation, prevQ, s > 0);
      rValues.set(prevQ, s * 4);
    }

    if (sValues !== undefined) {
      let finalScale = trs.scale;

      if (needsInheritComp) {
        const pScale =
          parentCtx.parentScaleCurves !== undefined
            ? sampleVec3Curves(parentCtx.parentScaleCurves, parentCtx.parentStaticScale, absTime)
            : parentCtx.parentStaticScale;
        finalScale = compensateAnimatedInheritScale(finalScale, trs.rotation, pScale, parentCtx.modelName, warnedInherit, diagnostics);
      }

      sValues.set(finalScale, s * 3);
    }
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
  const emitS = hasS || (parentCtx.inheritType === 2 && hasParentScaleAnim);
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
    emitPureStepTranslation(out, nodeIndex, base, anim, startTime, duration, stackName, budget, channelCounter);
  }

  if (flags.pureStepS) {
    emitPureStepScale(out, nodeIndex, base, anim, startTime, duration, stackName, budget, channelCounter);
  }

  if (flags.sampleT || flags.hasR || flags.sampleS) {
    const relTimes = buildNodeTimeline(baseRelTimes, anim, startTime, duration);
    sampleLinearNodeChannels(
      out,
      nodeIndex,
      base,
      anim,
      parentCtx,
      startTime,
      relTimes,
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
): { readonly startTime: number; readonly duration: number } => {
  let startTime = 0;

  if (localStartTicks !== undefined) {
    startTime = ktimeToSeconds(localStartTicks);
  } else if (Number.isFinite(minCurveTime)) {
    startTime = minCurveTime;
  }

  let stopTime = startTime;

  if (localStopTicks !== undefined) {
    stopTime = ktimeToSeconds(localStopTicks);
  } else if (Number.isFinite(maxCurveTime)) {
    stopTime = maxCurveTime;
  }

  return { startTime, duration: Math.max(0, stopTime - startTime) };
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

  const stackProps = readProperties70(stack.node);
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

  const { startTime, duration } = resolveTimeSpan(
    readPropBigInt(stackProps, 'LocalStart'),
    readPropBigInt(stackProps, 'LocalStop'),
    minTime,
    maxTime,
  );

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
    const parentId = modelParentId.get(modelId);
    const parentBase = parentId !== undefined && parentId !== 0n ? transformParamsByModelId.get(parentId) : undefined;
    const parentAnim = parentId !== undefined && parentId !== 0n ? animatedByModelId.get(parentId) : undefined;
    const parentCtx: ParentScaleContext = {
      inheritType: inheritTypeByModelId.get(modelId) ?? 1,
      parentStaticScale: parentBase?.lclScaling ?? [1, 1, 1],
      parentScaleCurves: parentAnim?.scaling,
      modelName: byId.get(modelId)?.name ?? String(modelId),
    };
    channels.push(
      ...sampleNodeChannels(
        nodeIndex,
        base,
        anim,
        parentCtx,
        startTime,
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
