import { meshParticleShader, quadParticleShader, stripParticleShader } from '../../../src/vfx/particles/renderModes/particleShaders';
import { RibbonParticles } from '../../../src/vfx/particles/renderModes/RibbonParticles';
import { TrailParticles } from '../../../src/vfx/particles/renderModes/TrailParticles';

test.each([meshParticleShader, quadParticleShader, stripParticleShader])(
  'particle shader $id associates samples before the tint',
  shader => {
    expect(shader.glsl!.fragment).toContain('uniform float u_associateSample;');
    expect(shader.glsl!.fragment).toContain('associateSampledColor(texel, u_associateSample > 0.5) * v_color');
    expect(shader.wgsl).toContain('associateSampledColor(sampled, uniforms.flags.x > 0.5) * input.color');
  },
);

test('strip modes share immutable code but own their materials', () => {
  const ribbon = new RibbonParticles();
  const trail = new TrailParticles();
  expect(ribbon.material).not.toBe(trail.material);
  expect(ribbon.material.shader).toBe(stripParticleShader);
  expect(trail.material.shader).toBe(stripParticleShader);
  ribbon.destroy();
  expect(trail.material.shader).toBe(stripParticleShader);
  trail.destroy();
});
