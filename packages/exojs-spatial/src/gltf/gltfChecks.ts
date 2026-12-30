import { GltfError } from './GltfError';

/** Checked access to an entry whose range or presence was validated at the source boundary. */
export const requireGltfValue = <T>(value: T | null | undefined): T => {
  if (value === undefined || value === null) {
    throw new Error('Missing validated glTF data.');
  }

  return value;
};

/** Fixed per-model budgets, applied before allocating decoded arrays. */
export const GLTF_LIMITS = Object.freeze({
  sourceBytes: 32 * 1024 * 1024,
  bufferBytes: 256 * 1024 * 1024,
  decodedBytes: 256 * 1024 * 1024,
  encodedImageBytes: 32 * 1024 * 1024,
  imageDimension: 16_384,
  accessors: 16_384,
  accessorElements: 3_145_728,
  bufferViews: 16_384,
  buffers: 256,
  nodes: 16_384,
  hierarchyDepth: 256,
  meshes: 4096,
  primitives: 16_384,
  instancePrimitives: 16_384,
  skinJoints: 65_536,
  materials: 4096,
  textures: 4096,
  skins: 1024,
  animations: 1024,
  animationChannels: 16_384,
  morphTargets: 64,
});

export const fail = (path: string, message: string, code: GltfError['code'] = 'invalid'): never => {
  throw new GltfError(code, path, message);
};

export const integer = (value: unknown, path: string, minimum = 0, maximum = 0xffff_ffff): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    return fail(path, `expected an integer in [${minimum}, ${maximum}].`);
  }

  return value;
};

export const checkAbort = (signal?: AbortSignal): void => {
  if (signal?.aborted === true) {
    throw new DOMException('glTF loading was cancelled.', 'AbortError');
  }
};
