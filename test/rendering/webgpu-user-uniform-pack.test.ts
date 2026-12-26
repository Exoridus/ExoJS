import { describe, expect, test } from 'vitest';

import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Shader } from '#rendering/shader/Shader';
import { createUserUniformState, packUserUniforms } from '#rendering/webgpu/userUniforms';

const shader = new Shader({ wgsl: 'struct Example { time: f32 }' });

describe('packUserUniforms', () => {
  test('a uniform that is not exactly representable in f32 does not report a change on repeat', () => {
    const state = createUserUniformState();
    const values = new MeshMaterial({ shader, uniforms: { time: 0.1, color: [0.2, 0.3, 0.7] } });

    expect(packUserUniforms(values, state, false)).toBe(true);
    expect(packUserUniforms(values, state, false)).toBe(false);
    expect(packUserUniforms(values, state, false)).toBe(false);
  });

  test('a real change is still reported', () => {
    const state = createUserUniformState();

    const material = new MeshMaterial({ shader, uniforms: { time: 0.1 } });
    packUserUniforms(material, state, false);
    material.setUniform('time', 0.2);

    expect(packUserUniforms(material, state, false)).toBe(true);
  });
});
