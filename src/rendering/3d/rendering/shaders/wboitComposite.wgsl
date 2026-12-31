@group(0) @binding(0) var sampleLinear: sampler;
@group(0) @binding(1) var accumulation: texture_2d<f32>;
@group(0) @binding(2) var revealage: texture_2d<f32>;
@vertex fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  let x = f32((index << 1u) & 2u);
  let y = f32(index & 2u);
  return vec4<f32>(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs_main(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = position.xy / vec2<f32>(textureDimensions(accumulation));
  let accum = textureSampleLevel(accumulation, sampleLinear, uv, 0.0);
  let reveal = textureSampleLevel(revealage, sampleLinear, uv, 0.0).r;
  let alpha = 1.0 - reveal;
  return vec4<f32>(accum.rgb / max(accum.a, 1e-6) * alpha, alpha);
}
