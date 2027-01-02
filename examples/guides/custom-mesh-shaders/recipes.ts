import { Matrix } from '@codexo/exojs/math';
import { MeshMaterial, Shader, UniformStruct, UniformType } from '@codexo/exojs/rendering';

// #region guide:create-wave-material
export const createWaveMaterial = (glsl: { vertex: string; fragment: string }, wgsl: string) => {
  const waveShader = new Shader({
    uniformSchema: {
      u_time: UniformType.Float,
      u_wave: new UniformStruct({
        amplitude: { type: UniformType.Float, default: 12 },
        frequency: UniformType.Float,
      }),
      u_uvTransform: UniformType.Mat3,
    },
    glsl,
    wgsl,
  });

  const waveMaterial = new MeshMaterial({ shader: waveShader });
  const uvTransform = new Matrix();

  waveMaterial.uniforms.u_time.set(1.5);
  waveMaterial.uniforms.u_wave.amplitude.set(18);
  waveMaterial.uniforms.u_uvTransform.set(uvTransform.rotate(0.4, 0.5, 0.5));

  return waveMaterial;
};
// #endregion guide:create-wave-material
