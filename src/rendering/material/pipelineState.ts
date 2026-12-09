/** Fixed-function state shared by compatible native material renderers. */
export interface PipelineState {
  /** Test fragment depth against the target's depth attachment. Defaults to false. */
  readonly depthTest: boolean;
  /** Write passing fragments' depth. Defaults to false; independent of depthTest. */
  readonly depthWrite: boolean;
  /** Depth comparison when depthTest is enabled. Defaults to less-equal. */
  readonly depthCompare: 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
  /** Triangle faces to discard. Defaults to none. */
  readonly cullMode: 'none' | 'front' | 'back';
  /** Front-facing triangle winding in clip coordinates. Defaults to ccw. */
  readonly frontFace: 'ccw' | 'cw';
}

/** Shared immutable state for materials that only use painter ordering. @internal */
export const defaultPipelineState: PipelineState = Object.freeze({
  depthTest: false,
  depthWrite: false,
  depthCompare: 'less-equal',
  cullMode: 'none',
  frontFace: 'ccw',
});

const depthComparisons: readonly string[] = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];

/** Copy and validate once at material construction; never retain mutable caller state. @internal */
export const resolvePipelineState = (state: Partial<PipelineState> | undefined, writesDepth: boolean): PipelineState => {
  if (state !== undefined && (state === null || typeof state !== 'object' || Array.isArray(state))) {
    throw new TypeError('Material pipeline state must be an object.');
  }

  if (state === undefined && !writesDepth) {
    return defaultPipelineState;
  }

  const resolved: PipelineState = {
    depthTest: state?.depthTest ?? false,
    depthWrite: state?.depthWrite ?? writesDepth,
    depthCompare: state?.depthCompare ?? 'less-equal',
    cullMode: state?.cullMode ?? 'none',
    frontFace: state?.frontFace ?? 'ccw',
  };

  if (
    typeof resolved.depthTest !== 'boolean' ||
    typeof resolved.depthWrite !== 'boolean' ||
    !depthComparisons.includes(resolved.depthCompare) ||
    !['none', 'front', 'back'].includes(resolved.cullMode) ||
    !['ccw', 'cw'].includes(resolved.frontFace)
  ) {
    throw new RangeError('Invalid material pipeline state.');
  }

  return Object.freeze(resolved);
};

/** Descriptor suffix for state that changes the native pipeline. @internal */
export const pipelineStateDescriptor = (state: PipelineState): string =>
  !state.depthTest && state.cullMode === 'none' && state.frontFace === 'ccw'
    ? ''
    : `${state.depthTest ? state.depthCompare : 'always'}:${state.cullMode}:${state.frontFace}`;
