import { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import { createFilterShader, ShaderFilter } from '#rendering/filters/ShaderFilter';
import { shaderInsideUv, shaderNoiseGradient, shaderSnapBoundary } from '#rendering/shader/nativeHelpers';
import { withShaderHelpers } from '#rendering/shader/shaderHelpers';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { UniformArray, UniformBlock, UniformStruct } from '#rendering/uniforms/uniformDeclarations';
import { UniformType } from '#rendering/uniforms/UniformType';

import { noiseGradient } from '../../../packages/exojs-particles/src/modules/CurlNoise';
import { pixelAt } from './_pixels';

const helpers = [shaderNoiseGradient, shaderSnapBoundary, shaderInsideUv];
export const probeShader = createFilterShader({
  uniformBlocks: {
    camera: new UniformBlock({ basis: UniformType.Mat3 }),
    probe: new UniformBlock({
      seed: UniformType.Uint,
      cases: new UniformArray(new UniformStruct({ point: UniformType.Vec2, expected: UniformType.Vec2 }), 2),
    }),
  },
  glsl: {
    vertex: `#version 300 es
in vec2 aPosition;
in vec2 aUv;
out vec2 vUv;
void main() {
    gl_Position = vec4(aPosition * camera.basis[1][2], 0.0, 1.0);
    vUv = aUv;
}`,
    fragment: withShaderHelpers(
      'glsl',
      `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D pattern;
out vec4 color;
void main() {
    int i = int(vUv.x > 0.5);
    vec2 delta = abs(ejs_noiseGradient(probe.cases[i].point) - probe.cases[i].expected);
    bool gradient = all(lessThanEqual(delta, vec2(0.000001)));
    bool hashOk = ejs_hash(probe.seed) == 0x688990c0u;
    bool edge = ejs_insideUv(vec2(0,1)) == 1.0 && ejs_insideUv(vec2(-0.1,1)) == 0.0
        && ejs_snapBoundary(-1.25, 2.0) == -1.0 && ejs_snapBoundary(0.125, 0.0) == 0.125;
    color = vec4(float(gradient), float(hashOk), float(edge), 1.0) * texture(pattern, vUv);
}`,
      ...helpers,
    ),
  },
  wgsl: withShaderHelpers(
    'wgsl',
    `
@group(1) @binding(2) var pattern: texture_2d<f32>;
@group(1) @binding(3) var patternSampler: sampler;
struct Output { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vertexMain(@location(0) p: vec2f, @location(1) uv: vec2f) -> Output {
    return Output(vec4f(p * camera.basis[1][2], 0, 1), uv);
}
@fragment fn fragmentMain(@location(0) uv: vec2f) -> @location(0) vec4f {
    let i = u32(uv.x > 0.5);
    let delta = abs(ejs_noiseGradient(probe.cases[i].point) - probe.cases[i].expected);
    let gradient = all(delta <= vec2f(0.000001));
    let hashOk = ejs_hash(probe.seed) == 0x688990c0u;
    let edge = ejs_insideUv(vec2f(0,1)) == 1.0 && ejs_insideUv(vec2f(-0.1,1)) == 0.0
        && ejs_snapBoundary(-1.25, 2.0) == -1.0 && ejs_snapBoundary(0.125, 0.0) == 0.125;
    return vec4f(f32(gradient), f32(hashOk), f32(edge), 1.0) * textureSample(pattern, patternSampler, uv);
}`,
    ...helpers,
  ),
});

export const probeSize = 16;

const gradientCase = (x: number, y: number) => {
  const gradient = { x: 0, y: 0 };
  noiseGradient(x, y, gradient);

  return { point: [x, y], expected: [gradient.x, gradient.y] } as const;
};

/** Each channel reports one check directly so output encoding cannot hide a numerical mismatch. */
export const probeShaderHelpers = async (render: (root: Container) => Promise<ArrayLike<number> | null>): Promise<void> => {
  const filter = ShaderFilter.from(probeShader, {
    uniformBlocks: {
      camera: { basis: new Matrix(0, 0, 0, 0, 0, 0, 0, 1, 0) },
      probe: { seed: 1, cases: [gradientCase(-3.625, 0.125), gradientCase(7.5, -8.25)] },
    },
    textures: { pattern: Texture.white },
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = probeSize;
  const texture = new Texture(canvas);
  const root = new Container();
  root.addChild(new Sprite(texture));
  root.filters = [filter];

  try {
    const frame = await render(root);

    if (frame === null) {
      return;
    }

    for (const x of [3, 12]) {
      const pixel = pixelAt(frame, probeSize, x, 8);
      expect(pixel, 'R = CPU noise gradient, G = exact uint hash, B = UV and rounding boundaries').toEqual([255, 255, 255, 255]);
    }
  } finally {
    root.destroy();
    texture.destroy();
    filter.destroy();
  }
};
