import {
  BlendModes,
  MeshMaterial,
  MultiRenderTarget,
  type RenderingContext,
  type RenderNode,
  RenderTexture,
  type Shader,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:render-buffers
export const renderBuffers = (context: RenderingContext, scene: RenderNode) => {
  const gbuffer = new MultiRenderTarget(512, 512, {
    formats: [TextureFormat.Rgba8, TextureFormat.Rgba8],
  });

  context.renderTo(scene, { target: gbuffer });

  const albedo = gbuffer.attachment(0);
  const ids = gbuffer.attachment(1);
};
// #endregion guide:render-buffers

// #region guide:create-material
export const createMaterial = (gbufferShader: Shader) => {
  const material = new MeshMaterial({
    shader: gbufferShader,
    blendModes: [BlendModes.Normal, BlendModes.Additive],
  });

  return material;
};
// #endregion guide:create-material

// #region guide:render-depth
export const renderDepth = (context: RenderingContext, scene: RenderNode, depthShader: Shader) => {
  const target = new RenderTexture(512, 512, { depth: true });
  const material = new MeshMaterial({ shader: depthShader, writesDepth: true });

  context.renderTo(scene, { target });

  const depth = target.depthTexture;
};
// #endregion guide:render-depth
