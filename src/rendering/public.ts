/// <reference types="@webgpu/types" />

// @codexo/exojs application-facing rendering surface. Re-exported by the root
// barrel (`src/index.ts`). Backend/renderer-author internals (abstract renderers,
// concrete backend renderers, VAOs, shader programs, glyph/text layout helpers)
// are intentionally NOT here - they live in their own modules under
// `#rendering/**` and, for the curated public author surface, in
// `@codexo/exojs/renderer-sdk`.

export type { BackendRenderPass } from './BackendRenderPass';
export type { CallbackRenderPassOptions } from './CallbackRenderPass';
export { CallbackRenderPass } from './CallbackRenderPass';
export { CameraAutoFrame } from './camera/CameraAutoFrame';
export { CameraAxisLock } from './camera/CameraAxisLock';
export type { CameraBehavior, CameraBehaviorApply, CameraBehaviorContext, CameraBehaviorPhase } from './camera/CameraBehavior';
export { CameraBounds } from './camera/CameraBounds';
export { CameraController, type CameraTransitionOptions } from './camera/CameraController';
export { CameraDamping } from './camera/CameraDamping';
export { CameraDeadZone } from './camera/CameraDeadZone';
export { CameraEffect } from './camera/CameraEffect';
export { CameraLookAhead } from './camera/CameraLookAhead';
export { CameraOffset } from './camera/CameraOffset';
export { CameraRig, type CameraRigOptions } from './camera/CameraRig';
export { CameraScreenAnchor } from './camera/CameraScreenAnchor';
export { CameraSpring } from './camera/CameraSpring';
export type { CameraState } from './camera/CameraState';
export {
  type CameraTarget,
  type CameraTargetEntry,
  type CameraTargetGroup,
  type CameraTargetProvider,
  CameraTargets,
  type CameraTargetSource,
} from './camera/CameraTargets';
export { CameraTransition } from './camera/CameraTransition';
export { CameraZoomLimits } from './camera/CameraZoomLimits';
export { Camera2D, type CameraFollowOptions, type CameraFollowTarget, type CameraOptions2D, type CameraShakeOptions } from './Camera2D';
export { Container, type FindNodeOptions, Container as Node2D } from './Container';
export { Drawable } from './Drawable';
export type { DrawContext, RenderToOptions } from './DrawContext';
export type { FilterPassOptions } from './FilterPass';
export { FilterPass } from './FilterPass';
export type { PipelineState } from './material/pipelineState';
export type { MultiRenderTargetOptions } from './MultiRenderTarget';
export { MultiRenderTarget } from './MultiRenderTarget';
export type { OutputToneMapping, OutputTransformOptions, WorkingColorFormat } from './OutputTransform';
export { PassContext } from './PassContext';
export type { PixelArray, PixelArrayFor, PixelDataType } from './pixelPayload';
export { PixelSnapMode } from './pixelSnap';
export type { ColorFormatCapabilities } from './RenderBackend';
export { RenderBackendType } from './RenderBackendType';
export { RenderBatch } from './RenderBatch';
export type { RenderErrorCode, RenderErrorOptions } from './RenderError';
export { formatShaderError, RenderError } from './RenderError';
export type {
  CaptureOptions,
  DrawBatchOptions,
  DrawGeometryOptions,
  PixelData,
  ReadImageDataOptions,
  ReadPixelsOptions,
  RenderOptions,
} from './RenderingContext';
export { RenderingContext } from './RenderingContext';
export type { HitArea, MaskSource } from './RenderNode';
export { RenderNode } from './RenderNode';
export type { RenderNodePassOptions } from './RenderNodePass';
export { RenderNodePass } from './RenderNodePass';
export type { RenderPassOptions } from './RenderPass';
export { RenderPass } from './RenderPass';
export { RenderPipeline } from './RenderPipeline';
export type { RenderStats } from './RenderStats';
export { createRenderStats, resetRenderStats } from './RenderStats';
export { RenderTarget } from './RenderTarget';
export { RetainedContainer, RetainedContainer as RetainedGroup } from './RetainedContainer';
export type { TextureAlphaMode, TextureColorSpace } from './texture/TextureOptions';
export type { ColorTextureFormat } from './types';
export {
  BlendModes,
  BufferTypes,
  BufferUsage,
  isAdvancedBlendMode,
  RenderingPrimitives,
  ScaleModes,
  ShaderPrimitives,
  TextureFormat,
  WrapModes,
} from './types';
export type { ViewFollowOptions, ViewFollowTarget, ViewOptions, ViewShakeOptions } from './View';
export { View } from './View';
export { shaderAssociateSample, shaderLinearToSrgb, shaderOpaqueSample, shaderSrgbToLinear } from '#rendering/colorShaderSources';
export type { BloomFilterOptions } from '#rendering/filters/BloomFilter';
export { BloomFilter } from '#rendering/filters/BloomFilter';
export type { BlurFilterOptions } from '#rendering/filters/BlurFilter';
export { BlurFilter } from '#rendering/filters/BlurFilter';
export type { ColorMatrixEntries } from '#rendering/filters/ColorMatrixFilter';
export { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
export type { CrtFilterOptions } from '#rendering/filters/CrtFilter';
export { CrtFilter } from '#rendering/filters/CrtFilter';
export type { DisplacementFilterOptions } from '#rendering/filters/DisplacementFilter';
export { DisplacementFilter } from '#rendering/filters/DisplacementFilter';
export type { DropShadowFilterOptions } from '#rendering/filters/DropShadowFilter';
export { DropShadowFilter } from '#rendering/filters/DropShadowFilter';
export { Filter } from '#rendering/filters/Filter';
export type { LutFilterOptions, LutMode } from '#rendering/filters/LutFilter';
export { LutFilter } from '#rendering/filters/LutFilter';
export type {
  ShaderFilterBlocksView,
  ShaderFilterLanguage,
  ShaderFilterOptions,
  ShaderFilterRawUniformName,
  ShaderFilterSourceOptions,
  ShaderFilterUniformsView,
  ShaderFilterUniformValue,
  ShaderFilterUniformValues,
} from '#rendering/filters/ShaderFilter';
export { createFilterShader, ShaderFilter } from '#rendering/filters/ShaderFilter';
export { ShaderFilterBackendError } from '#rendering/filters/ShaderFilterBackendError';
export { Geometry } from '#rendering/geometry/Geometry';
export type { AttributeType, GeometryAttribute, GeometryOptions, GeometryUsage, Topology } from '#rendering/geometry/GeometryAttribute';
export type { GradientStop, GradientToTextureOptions, GradientType } from '#rendering/gradient/Gradient';
export { Gradient } from '#rendering/gradient/Gradient';
export { LinearGradient } from '#rendering/gradient/LinearGradient';
export { RadialGradient } from '#rendering/gradient/RadialGradient';
export type {
  AnyMaterial,
  MaterialOptions,
  MaterialRawUniformName,
  MaterialUniformBlocksView,
  MaterialUniformsView,
  MaterialUniformValues,
  UniformValue,
} from '#rendering/material/Material';
export { Material } from '#rendering/material/Material';
export type { AnyMeshMaterial, MeshMaterialOptions } from '#rendering/material/MeshMaterial';
export { MeshMaterial } from '#rendering/material/MeshMaterial';
export type { AnySpriteMaterial } from '#rendering/material/SpriteMaterial';
export { SpriteMaterial } from '#rendering/material/SpriteMaterial';
export type { MeshIndexArray, MeshIndexFormat } from '#rendering/mesh/indices';
export { maxUint16VertexCount, meshIndexBytes, meshIndexFormatFor } from '#rendering/mesh/indices';
export type { MeshOptions } from '#rendering/mesh/Mesh';
export { Mesh } from '#rendering/mesh/Mesh';
export { Graphics } from '#rendering/primitives/Graphics';
export { GraphicsPath, type PathContour } from '#rendering/primitives/GraphicsPath';
export { type GraphicsAppearancePatch, GraphicsShape, type GraphicsShapeSource } from '#rendering/primitives/GraphicsShape';
export type { GraphicsStrokeOptions } from '#rendering/primitives/GraphicsStrokeOptions';
export { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
export {
  shaderHash,
  shaderInsideUv,
  shaderLattice,
  shaderNoiseGradient,
  shaderRandom,
  shaderSnapBoundary,
} from '#rendering/shader/nativeHelpers';
export type { AnyShader, FragmentOutputCounts, ShaderOptions } from '#rendering/shader/Shader';
export { Shader } from '#rendering/shader/Shader';
export type { ShaderHelper } from '#rendering/shader/shaderHelpers';
export { withShaderHelpers } from '#rendering/shader/shaderHelpers';
export type { AnimatedSpriteClipDefinition, AnimatedSpritePlayOptions } from '#rendering/sprite/AnimatedSprite';
export { AnimatedSprite } from '#rendering/sprite/AnimatedSprite';
export type { NineSliceInsets, NineSliceModes, NineSliceOptions } from '#rendering/sprite/nineSlice';
export { NineSliceSprite } from '#rendering/sprite/NineSliceSprite';
export type { RepeatingSpriteOptions } from '#rendering/sprite/repeatingPlan';
export { RepeatingSprite } from '#rendering/sprite/RepeatingSprite';
export { Sprite } from '#rendering/sprite/Sprite';
export type { SpritesheetData, SpritesheetDocument, SpritesheetFrame } from '#rendering/sprite/Spritesheet';
export { Spritesheet, SpritesheetAssetType, spritesheetType } from '#rendering/sprite/Spritesheet';
export { AbstractText } from '#rendering/text/AbstractText';
export type { BitmapTextOptions } from '#rendering/text/BitmapText';
export { BitmapText, BmFontAdapter } from '#rendering/text/BitmapText';
export type { BmFontChar, BmFontData, BmFontDistanceField, BmFontPadding } from '#rendering/text/BmFont';
export { BmFont } from '#rendering/text/BmFont';
export type { AtlasMode, AtlasPage } from '#rendering/text/GlyphAtlas';
export { GlyphAtlas } from '#rendering/text/GlyphAtlas';
export { GlyphMetrics } from '#rendering/text/GlyphMetrics';
export type { FontFormat, HTMLTextOptions } from '#rendering/text/HTMLText';
export { HTMLText } from '#rendering/text/HTMLText';
export type { LayoutOptions } from '#rendering/text/LayoutOptions';
export type { LineShaper, ShapingMode } from '#rendering/text/shaping';
export type { TextOptions } from '#rendering/text/Text';
export { Text } from '#rendering/text/Text';
export { TextEffectError } from '#rendering/text/TextEffectError';
export type { TextEffect, TextEffectFailureReason, TextEffectIssue } from '#rendering/text/textEffects';
export type {
  FontFamily,
  FontRegistry,
  FontWeight,
  ResolvedTextGradient,
  StyleChangeHint,
  TextGradient,
  TextStyleOptions,
} from '#rendering/text/TextStyle';
export { textGradientMaxStops, TextStyle } from '#rendering/text/TextStyle';
export type {
  FontStyle,
  FontTypefaceKey,
  FontVariant,
  FontVariantKey,
  GlyphInfo,
  GlyphKey,
  GlyphPlacement,
  GlyphProvider,
  SolidTexel,
  TextAlignment,
  TextFontMetrics,
  TextLayoutResult,
  TextLayoutStyle,
  TextLineMetrics,
  TextPageQuads,
  TextSize,
  TextTransform,
} from '#rendering/text/types';
export { AnimatedTexture } from '#rendering/texture/AnimatedTexture';
export { CanvasFrameSource } from '#rendering/texture/CanvasFrameSource';
export type { CompressedTextureLevel, CompressedTexturePayload } from '#rendering/texture/compressedPayload';
export type { CompressedTextureOptions } from '#rendering/texture/CompressedTexture';
export { CompressedTexture } from '#rendering/texture/CompressedTexture';
export type { CompressedBlockLayout } from '#rendering/texture/CompressedTextureFormat';
export {
  compressedBlockLayout,
  compressedBlocksAcross,
  compressedBlocksDown,
  compressedFormatPreference,
  compressedLevelByteLength,
  CompressedTextureFormat,
  isCompressedTextureFormat,
  orderCompressedFormats,
} from '#rendering/texture/CompressedTextureFormat';
export type { DataTextureBuffer, DataTextureDirtyRegion, DataTextureFormat, DataTextureOptions } from '#rendering/texture/DataTexture';
export { DataTexture } from '#rendering/texture/DataTexture';
export { DepthTexture } from '#rendering/texture/DepthTexture';
export type { FrameSource } from '#rendering/texture/FrameSource';
export { FrameTexture } from '#rendering/texture/FrameTexture';
export type { Rgba8TextureLevel, Rgba8TexturePayload } from '#rendering/texture/pixelPayload';
export type { PixelReaderOptions } from '#rendering/texture/PixelReader';
export { PixelRead, PixelReader } from '#rendering/texture/PixelReader';
export type { RenderTextureOptions } from '#rendering/texture/RenderTexture';
export { RenderTexture } from '#rendering/texture/RenderTexture';
export type { RepeatFit, RepeatMode, RepeatPlan, RepeatSegment } from '#rendering/texture/repeat';
export type { ResolvedTextureMetadata } from '#rendering/texture/Texture';
export { Texture } from '#rendering/texture/Texture';
export type { SamplerOptions, TextureOptions, TextureUploadOptions } from '#rendering/texture/TextureOptions';
export type { TextureRegionInsets, TextureRegionOptions } from '#rendering/texture/TextureRegion';
export { TextureRegion } from '#rendering/texture/TextureRegion';
export { VideoFrameSource } from '#rendering/texture/VideoFrameSource';
export type {
  UniformAccessorFor,
  UniformArrayAccessor,
  UniformFieldAccessors,
  UniformMatrix3,
  UniformMatrix4,
  UniformScalar,
  UniformStructAccessor,
  UniformStructWriter,
  UniformVector2,
  UniformVector3,
  UniformVector4,
} from '#rendering/uniforms/uniformAccessors';
export { UniformBlockData } from '#rendering/uniforms/UniformBlockData';
export type {
  UniformArrayElement,
  UniformBlockRecord,
  UniformFieldDeclaration,
  UniformFieldOptions,
  UniformFields,
  UniformFieldType,
  UniformInput,
  UniformMat3Input,
  UniformMat4Input,
  UniformStructInput,
  UniformVec2Input,
  UniformVec3Input,
  UniformVec4Input,
} from '#rendering/uniforms/uniformDeclarations';
export { UniformArray, UniformBlock, UniformStruct } from '#rendering/uniforms/uniformDeclarations';
export type {
  UniformArrayLayout,
  UniformBlockLayout,
  UniformLeafLayout,
  UniformMemberLayout,
  UniformNodeLayout,
  UniformSchemaLayout,
  UniformStructLayout,
} from '#rendering/uniforms/uniformLayout';
export type { UniformBlockDataRecord, UniformBlockInitialValues, UniformSchemaOptions } from '#rendering/uniforms/uniformSchema';
export { UniformType } from '#rendering/uniforms/UniformType';
export { Video } from '#rendering/video/Video';
export { VideoTexture } from '#rendering/video/VideoTexture';
