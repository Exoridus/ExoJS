import {
  findChild,
  propertyAsNumber,
  readNodeBigInt64Array,
  readNodeInt32Array,
  readNodeNumberArray,
  readPropBigInt,
  readProperties70,
} from './fbxAst';
import { checkAbort, failFbx, FBX_LIMITS, type FbxDecodeBudget, type FbxDiagnostic, requireFbxValue } from './fbxLimits';
import {
  buildFbxCurveData,
  evaluateFbxCurve,
  evaluateFbxLocalTrs,
  type FbxCurveData,
  type FbxTransformParams,
  isZeroVec3,
  ktimeToSeconds,
  type Vec3,
} from './fbxMath';
import type { FbxNormalizedAnimation, FbxNormalizedAnimationChannel } from './fbxNormalized';
import type { FbxGraphConnection, FbxGraphObject } from './fbxSkinConvert';

interface AnimatedNodeChannels {
  readonly translation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly rotation: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
  readonly scaling: [FbxCurveData | undefined, FbxCurveData | undefined, FbxCurveData | undefined];
}

const parseAllCurves = (list: readonly FbxGraphObject[]): Map<bigint, FbxCurveData> => {
  const curveById = new Map<bigint, FbxCurveData>();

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
    const attrData = readNodeNumberArray(findChild(obj.node, 'KeyAttrDataFloat'), `AnimationCurve.${obj.id}.KeyAttrDataFloat`);
    const attrRefCount = readNodeInt32Array(findChild(obj.node, 'KeyAttrRefCount'), `AnimationCurve.${obj.id}.KeyAttrRefCount`);
    const defaultValue = propertyAsNumber(findChild(obj.node, 'Default')?.properties[0]) ?? 0;

    curveById.set(
      obj.id,
      buildFbxCurveData(keyTime, keyValue, attrFlags, attrData, attrRefCount, defaultValue, `AnimationCurve.${obj.id}`),
    );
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

const sampleNodeChannels = (
  nodeIndex: number,
  base: FbxTransformParams,
  anim: AnimatedNodeChannels,
  startTime: number,
  relTimes: Float64Array,
  stackName: string,
  budget: FbxDecodeBudget,
  channelCounter: { count: number },
): FbxNormalizedAnimationChannel[] => {
  const sampleCount = relTimes.length;
  const hasT = hasAnyCurve(anim.translation);
  const hasR = hasAnyCurve(anim.rotation);
  const hasS = hasAnyCurve(anim.scaling);
  const hasPivotCoupling = !isZeroVec3(base.rotationPivot) || !isZeroVec3(base.scalingPivot) || !isZeroVec3(base.scalingOffset);
  const emitT = hasT || (hasPivotCoupling && (hasR || hasS));

  const tValues = emitT ? new Float64Array(sampleCount * 3) : undefined;
  const rValues = hasR ? new Float64Array(sampleCount * 4) : undefined;
  const sValues = hasS ? new Float64Array(sampleCount * 3) : undefined;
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

    if (tValues !== undefined) {
      tValues.set(trs.translation, s * 3);
    }

    if (rValues !== undefined) {
      prevQ = alignHemisphere(trs.rotation, prevQ, s > 0);
      rValues.set(prevQ, s * 4);
    }

    if (sValues !== undefined) {
      sValues.set(trs.scale, s * 3);
    }
  }

  const out: FbxNormalizedAnimationChannel[] = [];

  const push = (path: 'translation' | 'rotation' | 'scale', values: Float64Array, itemSize: 3 | 4): void => {
    if (++channelCounter.count > FBX_LIMITS.maxAnimationChannels) {
      failFbx(`AnimationStack.${stackName}`, `animation channel count exceeds limit (${FBX_LIMITS.maxAnimationChannels}).`, 'limit');
    }

    budget.add((relTimes.length + values.length) * 8, `AnimationStack.${stackName}`);
    out.push({ nodeIndex, path, interpolation: 'LINEAR', times: Float64Array.from(relTimes), values, itemSize });
  };

  if (tValues !== undefined) {
    push('translation', tValues, 3);
  }

  if (rValues !== undefined) {
    push('rotation', rValues, 4);
  }

  if (sValues !== undefined) {
    push('scale', sValues, 3);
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

/** Convert FBX 7.4 AnimationStacks into sampled ExoJS-compatible TRS animation clips. */
export const convertFbxAnimations = (
  list: readonly FbxGraphObject[],
  byId: ReadonlyMap<bigint, FbxGraphObject>,
  childrenOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  parentsOf: ReadonlyMap<bigint, readonly FbxGraphConnection[]>,
  nodeIndexByModelId: ReadonlyMap<bigint, number>,
  transformParamsByModelId: ReadonlyMap<bigint, FbxTransformParams>,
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

  const curveById = parseAllCurves(list);
  const animations: FbxNormalizedAnimation[] = [];
  const channelCounter = { count: 0 };

  for (const stack of stacks) {
    checkAbort(signal);
    const stackProps = readProperties70(stack.node);
    const layers = (childrenOf.get(stack.id) ?? [])
      .filter(conn => conn.kind === 'OO')
      .map(conn => byId.get(conn.childId))
      .filter((obj): obj is FbxGraphObject => obj?.kind === 'AnimationLayer');

    if (layers.length === 0) {
      continue;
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

    const baseLayer = requireFbxValue(layers[0], `AnimationStack.${stack.name}`);
    const { animatedByModelId, minTime, maxTime } = collectLayerCurves(
      baseLayer.id,
      byId,
      childrenOf,
      parentsOf,
      nodeIndexByModelId,
      curveById,
    );

    if (animatedByModelId.size === 0) {
      continue;
    }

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
      channels.push(...sampleNodeChannels(nodeIndex, base, anim, startTime, relTimes, stack.name, budget, channelCounter));
    }

    if (channels.length > 0) {
      animations.push({ name: stack.name, duration, sampleRate, channels });
    }
  }

  return animations;
};
