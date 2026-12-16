struct DistortionDraw3D {
  projection: mat4x4f,
  center: vec4f, right: vec4f, up: vec4f, effect: vec4f,
  viewport: vec4f, surface: vec4f, depth: vec4f,
}
@group(0) @binding(0) var<uniform> draw: DistortionDraw3D;
@group(1) @binding(0) var colorSampler: sampler;
@group(1) @binding(1) var sceneColor: texture_2d<f32>;
@group(1) @binding(2) var sceneDepth: texture_depth_2d;
struct Vertex3D { @builtin(position) clip: vec4f, @location(0) local: vec2f }
@vertex fn vertexMain(@builtin(vertex_index) vertex: u32) -> Vertex3D {
  let corners = array<vec2f, 6>(vec2f(-1.,-1.),vec2f(1.,-1.),vec2f(1.,1.),vec2f(-1.,-1.),vec2f(1.,1.),vec2f(-1.,1.));
  let local = corners[vertex];
  let world = draw.center.xyz + draw.right.xyz * (local.x * draw.right.w) + draw.up.xyz * (local.y * draw.up.w);
  var result: Vertex3D;
  result.clip = draw.projection * vec4f(world, 1.0);
  result.local = local;
  return result;
}
fn viewDistance(depth: f32) -> f32 {
  return -(draw.depth.y - depth * draw.depth.w) / (depth * draw.depth.z - draw.depth.x);
}
fn depthAt(pixel: vec2i) -> f32 {
  let low = vec2i(draw.viewport.xy);
  let high = vec2i(draw.viewport.xy + draw.viewport.zw) - vec2i(1);
  return textureLoad(sceneDepth, clamp(pixel, low, high), 0);
}
fn filterDepth(pixel: vec2f) -> f32 {
  let base = vec2i(floor(pixel - 0.5));
  return min(min(depthAt(base), depthAt(base + vec2i(1,0))), min(depthAt(base + vec2i(0,1)), depthAt(base + vec2i(1,1))));
}
struct Weighted3D { @location(0) accumulation: vec4f, @location(1) revealage: vec4f }
@fragment fn fragmentMain(in: Vertex3D) -> Weighted3D {
  let r2 = dot(in.local, in.local);
  if (r2 >= 1.0) { discard; }
  let background = depthAt(vec2i(in.clip.xy));
  if (in.clip.z > background + 1e-6) { discard; }
  let radius = sqrt(r2);
  let edge = 1.0 - smoothstep(0.75, 1.0, radius);
  var coverage = edge;
  var offset: vec2f;
  if (draw.effect.w < 0.5) {
    let phase = draw.effect.z;
    offset = vec2f(sin(in.local.y*11.0 + in.local.x*4.0 + phase*2.0) * cos(in.local.x*7.0 - in.local.y*3.0 - phase),
                   cos(in.local.x*9.0 + in.local.y*6.0 - phase*3.0) * sin(in.local.y*5.0 + phase));
    offset /= max(1.0, length(offset));
    offset *= edge * (1.0 - r2);
  } else if (draw.effect.w < 1.5) {
    let ring = draw.effect.z / 6.28318530718;
    let distance = radius - ring;
    let band = distance / 0.09;
    coverage *= exp(-band * band) * smoothstep(0.0, 0.08, ring);
    offset = in.local / max(radius, 1e-6) * (sin(distance * 35.0) * coverage);
  } else {
    offset = in.local * (1.0 - r2) * edge;
  }
  offset *= vec2f(1.0, draw.surface.w) * draw.effect.x;
  var pixel = clamp(in.clip.xy + offset, draw.viewport.xy + 0.5, draw.viewport.xy + draw.viewport.zw - 0.5);
  if (in.clip.z > filterDepth(pixel) + 1e-6) { pixel = in.clip.xy; }
  let color = textureSampleLevel(sceneColor, colorSampler, pixel / draw.surface.xy, 0.0);
  var alpha = color.a * coverage * draw.effect.y;
  if (draw.surface.z > 0.0) { alpha *= clamp((viewDistance(background) - draw.center.w) / draw.surface.z, 0.0, 1.0); }
  if (alpha <= 1e-6) { discard; }
  let rgb = color.rgb / max(color.a, 1e-6);
  let weight = clamp(alpha * max(1e-2, 3e3 * pow(max(1.0 - max(draw.center.w, 0.1) / 90.0, 0.02), 3.0)), 1e-3, 1e3);
  var result: Weighted3D;
  result.accumulation = vec4f(rgb * alpha * weight, alpha * weight);
  result.revealage = vec4f(alpha);
  return result;
}
