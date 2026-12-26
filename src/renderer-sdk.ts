// @codexo/exojs/renderer-sdk - curated backend-author surface.
// Advanced symbols for renderer and backend authors (abstract renderers, render
// backends, low-level GL/GPU building blocks). Ordinary application code should
// import from the root `@codexo/exojs` barrel. A few shared primitives (Drawable,
// Texture, BlendModes, View, ...) are part of that application surface as well;
// the rest is intentionally kept out of it (see src/rendering/public.ts).
//
// Custom renderers extend the ABSTRACT renderers below (AbstractWebGl2Renderer /
// AbstractWebGl2BatchedRenderer / AbstractWebGpuRenderer) - the subclass-stable
// contract used by the exojs-particles and exojs-tilemap packages. The engine's
// built-in CONCRETE renderers (WebGl2SpriteRenderer, WebGpuMeshRenderer, ...) are
// internal and intentionally NOT exported here: they are coupled to internal
// sprite/mesh data paths and are not a stable subclassing surface pre-1.0.

export { defineRendererBinding } from '#extensions/defineRendererBinding';
export { packAffineMat4, packedGroupChanged } from '#rendering/affinePacking';
export {
  colorShaderSourcesGlsl,
  colorShaderSourcesWgsl,
  shaderAssociateSample,
  shaderSrgbToLinear,
  spliceGlslPrologue,
} from '#rendering/colorShaderSources';
export { Drawable } from '#rendering/Drawable';
export type { GpuResourceAccounting } from '#rendering/GpuResourceAccounting';
export type { MaterialKey } from '#rendering/material/MaterialKey';
export { observeNativeBackendLifetime } from '#rendering/observeNativeBackendLifetime';
export type { RenderPassCoordinator, RenderPassCoordinatorHost } from '#rendering/pass/RenderPassCoordinator';
export type { RenderPassDescriptor, RenderPassLoad } from '#rendering/pass/RenderPassDescriptor';
export { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
export type { PixelReadback } from '#rendering/PixelReadback';
export { PixelSnapMode } from '#rendering/pixelSnap';
export type { DrawCommand, SharedTransformRenderer } from '#rendering/plan/renderCommand';
export type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
export type { RetainedBatchCapableRenderer, RetainedGroupBundle } from '#rendering/plan/RetainedInstructionSet';
export type { ColorFormatCapabilities, RenderBackend } from '#rendering/RenderBackend';
export { RenderBackendType } from '#rendering/RenderBackendType';
export type { InstanceAttributeBinding, InstanceDataView } from '#rendering/RenderBatch';
export type { DrawableConstructor, Renderer } from '#rendering/Renderer';
export { RendererRegistry } from '#rendering/RendererRegistry';
export type { WebGl2ShaderProgram } from '#rendering/webgl2/WebGl2Shader';
export { WebGl2Shader } from '#rendering/webgl2/WebGl2Shader';
export { WebGl2ShaderAttribute } from '#rendering/webgl2/WebGl2ShaderAttribute';
export { WebGl2ShaderUniform } from '#rendering/webgl2/WebGl2ShaderUniform';
// A renderer whose vertex stage reads the shared transform buffer must carry
// this directive. The engine expands it at compile time into helpers that map a
// logical `nodeIndex` onto whatever the transform/tint stores currently look
// like - that mapping is ALL this contract guarantees. The stores' dimensions,
// their packing, and the helpers' bodies are internal and change without notice,
// which is exactly why a renderer takes the directive instead of addressing
// texels itself.
export { fillShaderSource } from '#rendering/shader/fillShaderSource';
export { TRANSFORM_TEXTURE_GLSL_INCLUDE } from '#rendering/shader/transformTextureLayout';
export { Spritesheet } from '#rendering/sprite/Spritesheet';
// `isSampleableTexture` is that guard, written once: it answers "can this be
// sampled right now" across every texture kind, so a renderer neither binds a
// loader handle that has not delivered nor silently drops a procedurally
// generated one. `DataTexture` stays exported for renderers that additionally
// need to tell a CPU-buffer texture apart for their own reasons.
export type { PipelineState } from '#rendering/material/pipelineState';
export { resolveShaderIncludes } from '#rendering/shader/shaderIncludes';
export { DataTexture } from '#rendering/texture/DataTexture';
export type { TextureChangeObserver } from '#rendering/texture/deferredTexture';
export { isSampleableTexture, observeTextureChanges } from '#rendering/texture/deferredTexture';
export { RenderTexture } from '#rendering/texture/RenderTexture';
export { Texture } from '#rendering/texture/Texture';
export { BlendModes, BufferTypes, BufferUsage, RenderingPrimitives } from '#rendering/types';
export { View } from '#rendering/View';
export { AbstractWebGl2BatchedRenderer } from '#rendering/webgl2/AbstractWebGl2BatchedRenderer';
export { AbstractWebGl2Renderer } from '#rendering/webgl2/AbstractWebGl2Renderer';
export { createWebGl2ShaderProgram } from '#rendering/webgl2/shaderProgram';
export { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
export type { WebGl2RenderBufferRuntime } from '#rendering/webgl2/WebGl2RenderBuffer';
export { uploadBufferRange, uploadBufferStore, WebGl2RenderBuffer } from '#rendering/webgl2/WebGl2RenderBuffer';
export type {
  WebGl2RetainedBatchPayload,
  WebGl2RetainedBatchReplayer,
  WebGl2RetainedGeometryRef,
  WebGl2RetainedNodeIndexRange,
} from '#rendering/webgl2/WebGl2RetainedGroupResources';
export { WebGl2ShaderBlock } from '#rendering/webgl2/WebGl2ShaderBlock';
export type { WebGl2VertexArrayObjectRuntime } from '#rendering/webgl2/WebGl2VertexArrayObject';
export { WebGl2VertexArrayObject } from '#rendering/webgl2/WebGl2VertexArrayObject';
export { AbstractWebGpuRenderer } from '#rendering/webgpu/AbstractWebGpuRenderer';
export { getWebGpuBlendState } from '#rendering/webgpu/blendState';
export type { ComputeBindGroupEntry, ComputeBinding } from '#rendering/webgpu/compute/index';
export { reflectComputeBindings, WebGpuComputePipeline, WebGpuStorageBuffer, WebGpuUniformBuffer } from '#rendering/webgpu/compute/index';
export {
  retainedGroupUniformBytes,
  type WebGpuRetainedBatchPayload,
  type WebGpuRetainedBatchReplayer,
  type WebGpuRetainedGeometryRef,
  type WebGpuRetainedNodeIndexRange,
} from '#rendering/webgpu/retainedGroupResources';
export { packSnapViewport } from '#rendering/webgpu/snapViewport';
export { stencilContentDepthStencilState, WebGpuStencilMode } from '#rendering/webgpu/stencilState';
export { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
export { WebGpuPassArena } from '#rendering/webgpu/WebGpuPassArena';
export type { WebGpuActiveRenderPass } from '#rendering/webgpu/WebGpuPassCoordinator';
