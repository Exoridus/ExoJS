@group(0) @binding(0) var compSampler: sampler;
@group(0) @binding(1) var accumTex: texture_2d<f32>;
@group(0) @binding(2) var revealTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  let x = select(-1.0, 3.0, vid == 1u);
  let y = select(-1.0, 3.0, vid == 2u);
  var out: VsOut;
  out.clipPos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let accum = textureSample(accumTex, compSampler, in.uv);
  let reveal = textureSample(revealTex, compSampler, in.uv).r;
  if (reveal >= 0.9999) {
    discard;
  }
  let avg = accum.rgb / max(accum.a, 1e-4);
  let alpha = clamp(1.0 - reveal, 0.0, 1.0);
  return vec4<f32>(avg * alpha, alpha);
}
