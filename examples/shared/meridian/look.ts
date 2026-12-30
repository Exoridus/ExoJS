import { Shader } from '@codexo/exojs/rendering';
// Final image: undoes the range compression the surfaces use for multisampling, then exposure, filmic curve and a light grade.
import { ShaderFilter, UniformType } from '@codexo/exojs/rendering';

import type { Vec3 } from './types.js';

const curveWgsl = `
fn agx(value: vec3<f32>) -> vec3<f32> {
  let into = mat3x3<f32>(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let outof = mat3x3<f32>(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let x = clamp((log2(max(into * value, vec3<f32>(1e-10))) + 12.47393) / 16.5, vec3<f32>(0.0), vec3<f32>(1.0));
  let x2 = x * x; let x4 = x2 * x2;
  var c = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  c = pow(max(c, vec3<f32>(0.0)), vec3<f32>(uniforms.uGrade.x));
  c = luma + uniforms.uGrade.y * (c - luma);
  return pow(clamp(outof * c, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(2.2));
}`;
const wgsl = `
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
${curveWgsl}
fn decode(uv: vec2<f32>) -> vec3<f32> {
  let c = textureSampleLevel(uTexture, uSampler, uv, 0.0).rgb;
  return c / max(1.0 - max(c.r, max(c.g, c.b)), 0.004);
}
@fragment fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
  let px = uniforms.uPixel.xy;
  let c = textureSampleLevel(uTexture, uSampler, vUv, 0.0).rgb;
  let near = (textureSampleLevel(uTexture, uSampler, vUv + vec2<f32>(px.x, 0.0), 0.0).rgb + textureSampleLevel(uTexture, uSampler, vUv - vec2<f32>(px.x, 0.0), 0.0).rgb
    + textureSampleLevel(uTexture, uSampler, vUv + vec2<f32>(0.0, px.y), 0.0).rgb + textureSampleLevel(uTexture, uSampler, vUv - vec2<f32>(0.0, px.y), 0.0).rgb) * 0.25;
  let sharp = clamp(c + (c - near) * uniforms.uLook.z, vec3<f32>(0.0), vec3<f32>(0.996));
  var hdr = sharp / max(1.0 - max(sharp.r, max(sharp.g, sharp.b)), 0.004);
  var glow = vec3<f32>(0.0);
  let turn = 6.2831853 * fract(52.9829189 * fract(dot(floor(vUv / px), vec2<f32>(0.06711056, 0.00583715))));
  for (var i = 0; i < 48; i++) {
    let u = (f32(i) + 0.5) / 48.0; let r = pow(u, 1.4) * 0.05 / px.y; let a = f32(i) * 2.39996 + turn;
    glow += min(max(decode(vUv + vec2<f32>(cos(a), sin(a)) * r * px) * uniforms.uLook.x - 1.7, vec3<f32>(0.0)), vec3<f32>(2.5)) * (1.0 - u);
  }
  hdr += glow / 24.0 * uniforms.uLook.w / uniforms.uLook.x;
  let edge = (vUv - 0.5) * vec2<f32>(1.0, 0.8);
  hdr *= uniforms.uLook.x * (1.0 - uniforms.uLook.y * smoothstep(0.08, 0.55, dot(edge, edge) * 2.0)) * uniforms.uTint.rgb;
  var color = agx(hdr);
  if (uniforms.uTint.w > 0.5) { color = clamp(hdr, vec3<f32>(0.0), vec3<f32>(1.0)); }
  let dither = fract(52.9829189 * fract(dot(floor(vUv / px), vec2<f32>(0.06711056, 0.00583715)))) - 0.5;
  color = max(color + dither / 255.0 * max(sqrt(color), vec3<f32>(0.08)) * 1.6, vec3<f32>(0.0));
  return vec4<f32>(color, 1.0);
}`;
const glsl = `#version 300 es
precision highp float;
uniform sampler2D uTexture;
in vec2 vUv;
out vec4 fragColor;
vec3 agx(vec3 value) {
  const mat3 into = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 outof = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  vec3 x = clamp((log2(max(into * value, vec3(1e-10))) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = x * x; vec3 x4 = x2 * x2;
  vec3 c = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, vec3(0.0)), vec3(uniforms.uGrade.x));
  c = luma + uniforms.uGrade.y * (c - luma);
  return pow(clamp(outof * c, 0.0, 1.0), vec3(2.2));
}
vec3 decode(vec2 uv) { vec3 c = textureLod(uTexture, uv, 0.0).rgb; return c / max(1.0 - max(c.r, max(c.g, c.b)), 0.004); }
void main() {
  vec2 px = uniforms.uPixel.xy;
  vec3 c = textureLod(uTexture, vUv, 0.0).rgb;
  vec3 near = (textureLod(uTexture, vUv + vec2(px.x, 0.0), 0.0).rgb + textureLod(uTexture, vUv - vec2(px.x, 0.0), 0.0).rgb + textureLod(uTexture, vUv + vec2(0.0, px.y), 0.0).rgb + textureLod(uTexture, vUv - vec2(0.0, px.y), 0.0).rgb) * 0.25;
  vec3 sharp = clamp(c + (c - near) * uniforms.uLook.z, 0.0, 0.996);
  vec3 hdr = sharp / max(1.0 - max(sharp.r, max(sharp.g, sharp.b)), 0.004);
  vec3 glow = vec3(0.0);
  float turn = 6.2831853 * fract(52.9829189 * fract(dot(floor(vUv / px), vec2(0.06711056, 0.00583715))));
  for (int i = 0; i < 48; i++) {
    float u = (float(i) + 0.5) / 48.0; float r = pow(u, 1.4) * 0.05 / px.y; float a = float(i) * 2.39996 + turn;
    glow += min(max(decode(vUv + vec2(cos(a), sin(a)) * r * px) * uniforms.uLook.x - 1.7, 0.0), 2.5) * (1.0 - u);
  }
  hdr += glow / 24.0 * uniforms.uLook.w / uniforms.uLook.x;
  vec2 edge = (vUv - 0.5) * vec2(1.0, 0.8);
  hdr *= uniforms.uLook.x * (1.0 - uniforms.uLook.y * smoothstep(0.08, 0.55, dot(edge, edge) * 2.0)) * uniforms.uTint.rgb;
  vec3 color = uniforms.uTint.w > 0.5 ? clamp(hdr, 0.0, 1.0) : agx(hdr);
  float dither = fract(52.9829189 * fract(dot(floor(vUv / px), vec2(0.06711056, 0.00583715)))) - 0.5;
  color = max(color + dither / 255.0 * max(sqrt(color), vec3(0.08)) * 1.6, 0.0);
  fragColor = vec4(color, 1.0);
}`;

const shader = new Shader({
  glsl: { fragment: glsl },
  wgsl,
  uniformSchema: { uPixel: UniformType.Vec4, uLook: UniformType.Vec4, uGrade: UniformType.Vec4, uTint: UniformType.Vec4 },
});

export class Look {
  readonly filter = new ShaderFilter({ shader });
  exposure = 1;
  vignette = 0.35;
  sharpen = 0.25;
  glow = 0.25;
  contrast = 1.18;
  saturation = 1.12;
  tint: Vec3 = [1, 1, 1];
  raw = false;

  destroy(): void {
    this.filter.destroy();
  }

  update(width: number, height: number): void {
    const u = this.filter.uniforms;
    u.uPixel.set(1 / width, 1 / height, 0, 0);
    u.uLook.set(this.exposure, this.vignette, this.sharpen, this.glow);
    u.uGrade.set(this.contrast, this.saturation, 0, 0);
    u.uTint.set(...this.tint, this.raw ? 1 : 0);
  }
}
