import type { FbxDiagnostic } from './fbxLimits';

/** Normalized 3D node in ExoJS right-handed +Y-up meters coordinates. */
export interface FbxNormalizedNode {
  readonly name: string;
  readonly parentIndex: number;
  readonly children: readonly number[];
  readonly translation: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
  readonly meshIndex: number | undefined;
  readonly skinIndex: number | undefined;
  /** True when this node is a synthetic root or geometric-offset wrapper rather than an authored FBX Model. */
  readonly synthetic: boolean;
}

export interface FbxNormalizedSkinWeights {
  readonly joints: Uint16Array;
  readonly weights: Float32Array;
  readonly influences: 4 | 8;
  readonly jointCount: number;
}

/**
 * One renderable primitive packed into ExoJS's canonical 72-byte interleaved
 * float layout: position3 (0), normal3 (12), uv0_2 (24), color4 (32),
 * tangent4 (48), uv1_2 (64).
 */
export interface FbxNormalizedPrimitive {
  readonly materialIndex: number | undefined;
  readonly vertices: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly hasNormals: boolean;
  readonly hasTangents: boolean;
  readonly hasUv0: boolean;
  readonly hasUv1: boolean;
  readonly hasColors: boolean;
  readonly skinWeights: FbxNormalizedSkinWeights | undefined;
}

export interface FbxNormalizedMesh {
  readonly name: string;
  readonly primitives: readonly FbxNormalizedPrimitive[];
}

export interface FbxNormalizedTextureBinding {
  readonly textureIndex: number;
  readonly texCoord: 0 | 1;
  readonly offset: readonly [number, number];
  readonly rotation: number;
  readonly scale: readonly [number, number];
}

export interface FbxNormalizedMaterial {
  readonly name: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly emissiveFactor: readonly [number, number, number];
  readonly normalScale: number;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly baseColorTexture: FbxNormalizedTextureBinding | undefined;
  readonly metallicRoughnessTexture: FbxNormalizedTextureBinding | undefined;
  readonly normalTexture: FbxNormalizedTextureBinding | undefined;
  readonly emissiveTexture: FbxNormalizedTextureBinding | undefined;
}

export interface FbxNormalizedTexture {
  readonly name: string;
  /** Safe POSIX-normalized relative path, or undefined when embedded or unusable. */
  readonly relativePath: string | undefined;
  /** Embedded encoded image bytes (PNG/JPEG/WebP), or undefined for external files. */
  readonly embeddedBytes: Uint8Array | undefined;
  readonly mimeType: string | undefined;
  readonly wrapU: 'repeat' | 'clamp';
  readonly wrapV: 'repeat' | 'clamp';
}

export interface FbxNormalizedSkin {
  readonly name: string;
  readonly joints: readonly number[];
  /** Column-major 64-bit inverse bind matrices (`joints.length * 16`). */
  readonly inverseBindMatrices: Float64Array;
}

export interface FbxNormalizedAnimationChannel {
  readonly nodeIndex: number;
  readonly path: 'translation' | 'rotation' | 'scale';
  readonly interpolation: 'STEP' | 'LINEAR';
  readonly times: Float64Array;
  readonly values: Float64Array;
  readonly itemSize: 3 | 4;
}

export interface FbxNormalizedAnimation {
  readonly name: string;
  readonly duration: number;
  readonly sampleRate: number;
  readonly channels: readonly FbxNormalizedAnimationChannel[];
}

export interface FbxModelMetadata {
  readonly version: number;
  readonly sourceFormat: 'binary' | 'ascii';
  readonly creator: string;
  readonly unitScaleMeters: number;
  readonly upAxis: '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';
  readonly frontAxis: '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';
  readonly frameRate: number;
  readonly meshCount: number;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly skinCount: number;
  readonly animationCount: number;
}

/**
 * Canonical normalized FBX representation shared by direct runtime import
 * (`@codexo/exojs/fbx`) and offline ExoPack cooking (`@codexo/exojs/fbx/formats`
 * / `FbxAssetProcessor`). No browser or GPU resources are referenced here.
 */
export interface FbxNormalizedModel {
  readonly metadata: FbxModelMetadata;
  readonly rootNodes: readonly number[];
  readonly nodes: readonly FbxNormalizedNode[];
  readonly meshes: readonly FbxNormalizedMesh[];
  readonly materials: readonly FbxNormalizedMaterial[];
  readonly textures: readonly FbxNormalizedTexture[];
  readonly skins: readonly FbxNormalizedSkin[];
  readonly animations: readonly FbxNormalizedAnimation[];
  readonly diagnostics: readonly FbxDiagnostic[];
}

export interface FbxConvertOptions {
  /** Override animation sampling rate in Hz. Defaults to the FBX file's frame rate (clamped to [1, 120]). */
  readonly animationSampleRate?: number;
  /** Maximum decoded allocation budget in bytes. Defaults to FBX_LIMITS.decodedBytes. */
  readonly maxDecodedBytes?: number;
  readonly signal?: AbortSignal;
}
