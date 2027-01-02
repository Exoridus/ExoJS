import {
  BlendModes,
  type Geometry,
  Mesh,
  MeshMaterial,
  MultiRenderTarget,
  type RenderingContext,
  type RenderNode,
  RenderTexture,
  type Shader,
  TextureFormat,
} from '@codexo/exojs/rendering';

// #region guide:render-buffers
export const createBuffers = (scene: RenderNode) => {
  const gbuffer = new MultiRenderTarget(512, 512, {
    formats: [TextureFormat.Rgba8, TextureFormat.Rgba8],
  });

  return {
    albedo: gbuffer.attachment(0),
    ids: gbuffer.attachment(1),
    draw: (context: RenderingContext) => context.renderTo(scene, { target: gbuffer }),
    destroy: () => gbuffer.destroy(),
  };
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
export const createDepthPass = (geometry: Geometry, depthShader: Shader) => {
  const target = new RenderTexture(512, 512, { depth: true });
  const material = new MeshMaterial({ shader: depthShader, writesDepth: true });
  const mesh = new Mesh({ geometry, material });

  return {
    depth: target.depthTexture,
    draw: (context: RenderingContext) => context.renderTo(mesh, { target }),
    destroy() {
      mesh.destroy();
      material.destroy();
      target.destroy();
    },
  };
};
// #endregion guide:render-depth
