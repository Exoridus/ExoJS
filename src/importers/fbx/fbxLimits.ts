import { FbxError } from './FbxError';

/** Hard validation and allocation limits for bounded FBX 7.4 parsing and conversion. */
export const FBX_LIMITS = Object.freeze({
  sourceBytes: 128 * 1024 * 1024,
  decodedBytes: 256 * 1024 * 1024,
  maxArrayBytes: 128 * 1024 * 1024,
  maxImageBytes: 32 * 1024 * 1024,
  maxStringBytes: 1024 * 1024,
  maxNodes: 262_144,
  maxDepth: 128,
  maxPropertiesPerNode: 16_384,
  maxSceneNodes: 16_384,
  maxHierarchyDepth: 256,
  maxMeshes: 4_096,
  maxPrimitives: 16_384,
  maxVerticesPerMesh: 3_145_728,
  maxIndicesPerMesh: 6_291_456,
  maxMaterials: 4_096,
  maxTextures: 4_096,
  maxSkins: 1_024,
  maxSkinJoints: 65_536,
  maxAnimations: 1_024,
  maxAnimationChannels: 16_384,
  maxAnimationSamplesPerChannel: 65_536,
  maxConnections: 524_288,
});

export type FbxDiagnosticCode =
  | 'unsupported-feature'
  | 'unsupported-deformer'
  | 'unsupported-material-channel'
  | 'unsupported-animation-layer'
  | 'unsupported-image-format'
  | 'skin-influence-truncated'
  | 'skin-unweighted-vertices'
  | 'external-texture-skipped'
  | 'degenerate-geometry'
  | 'transform-fallback'
  | 'camera-metadata'
  | 'light-metadata';

export interface FbxDiagnostic {
  readonly code: FbxDiagnosticCode;
  readonly path: string;
  readonly message: string;
}

export const failFbx = (path: string, message: string, code: 'invalid' | 'unsupported' | 'limit' = 'invalid', cause?: unknown): never => {
  throw new FbxError(code, path, message, cause === undefined ? undefined : { cause });
};

export const checkAbort = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted === true) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('FBX load aborted.', 'AbortError');
  }
};

export const requireFbxValue = <T>(value: T | undefined, path = '$fbx'): T => {
  if (value === undefined) {
    return failFbx(path, 'expected a valid FBX value.');
  }

  return value;
};

/** Checked aggregate allocation budget; stops compressed arrays or expansion from amplifying small inputs unboundedly. */
export class FbxDecodeBudget {
  private _bytes = 0;

  public constructor(private readonly _limit = FBX_LIMITS.decodedBytes) {}

  public add(bytes: number, path: string): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this._limit - this._bytes) {
      failFbx(path, `decoded FBX resource budget exceeds ${this._limit} bytes.`, 'limit');
    }

    this._bytes += bytes;
  }

  public get bytes(): number {
    return this._bytes;
  }

  public get remaining(): number {
    return this._limit - this._bytes;
  }
}
