struct Draw3D {
  projection: mat4x4f, world: mat4x4f, view: mat4x4f,
  right: vec4f, up: vec4f, render: vec4u, effects: vec4f,
  sheet: vec4f, depth: vec4f, surface: vec4f,
  ambient: vec4f, sunDirection: vec4f, sunColor: vec4f,
  textureFlags: vec4u, uvRect: vec4f,
}
@group(0) @binding(0) var<uniform> draw: Draw3D;
@group(0) @binding(1) var<storage, read> state: array<u32>;
@group(0) @binding(2) var<storage, read> arena: array<u32>;
@group(1) @binding(0) var colorSampler: sampler;
@group(1) @binding(1) var colorTexture: texture_2d<f32>;
__DEPTH_BINDING__
struct Vertex3D {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
  @location(2) normal: vec3f,
  @location(3) distance: f32,
  @location(4) local: vec2f,
}
fn f3D(slot: u32, member: u32) -> f32 { return bitcast<f32>(state[member * draw.render.x + slot]); }
fn linear3D(srgb: vec3f) -> vec3f { return select(pow((srgb + 0.055) / 1.055, vec3f(2.4)), srgb / 12.92, srgb <= vec3f(0.04045)); }
fn safeNormalize3D(value: vec3f, fallback: vec3f) -> vec3f { return select(fallback, value * inverseSqrt(max(dot(value, value), 1e-20)), dot(value, value) > 1e-12); }
@vertex fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32 __MESH_INPUT__) -> Vertex3D {
  let slot = arena[32u + draw.render.x * (1u + draw.render.y) + instance];
  let position = vec3f(f3D(slot, 0u), f3D(slot, 1u), f3D(slot, 2u));
  let age = f3D(slot, 3u); let lifetime = f3D(slot, 7u);
  let velocity = vec3f(f3D(slot, 4u), f3D(slot, 5u), f3D(slot, 6u));
  let size = vec2f(f3D(slot, 8u), f3D(slot, 9u)); let angle = f3D(slot, 10u);
  let packed = state[12u * draw.render.x + slot];
  let srgb = vec3f(f32(packed & 255u), f32((packed >> 8u) & 255u), f32((packed >> 16u) & 255u)) / 255.0;
  var alpha = f32(packed >> 24u) / 255.0;
  if (draw.surface.z > 0.0) { alpha *= clamp(age / max(lifetime * draw.surface.z, 1e-6), 0.0, 1.0); }
  if (draw.surface.w > 0.0) { alpha *= clamp((lifetime - age) / max(lifetime * draw.surface.w, 1e-6), 0.0, 1.0); }
  let corners = array<vec2f, 6>(vec2f(-0.5,-0.5),vec2f(0.5,-0.5),vec2f(0.5,0.5),vec2f(-0.5,-0.5),vec2f(0.5,0.5),vec2f(-0.5,0.5));
  var corner = corners[vertex % 6u];
  var uv = corner + 0.5;
  let center = (draw.world * vec4f(position, 1.0)).xyz;
  var right = draw.right.xyz; var up = draw.up.xyz;
  let worldVelocity = (draw.world * vec4f(velocity, 0.0)).xyz;
  let mode = draw.render.z;
  if (mode == 1u) { up = vec3f(0.0,1.0,0.0); right = safeNormalize3D(vec3f(draw.right.x,0.0,draw.right.z),vec3f(1.0,0.0,0.0)); }
  if (mode == 2u) { right = safeNormalize3D(draw.world[0].xyz, vec3f(1.0,0.0,0.0)); up = safeNormalize3D(draw.world[1].xyz,vec3f(0.0,1.0,0.0)); }
  if (mode == 3u || mode == 4u) {
    let screen = vec2f(dot(worldVelocity, draw.right.xyz), dot(worldVelocity, draw.up.xyz));
    let axis = select(vec2f(0.0,1.0), screen * inverseSqrt(max(dot(screen,screen),1e-20)), dot(screen,screen)>1e-12);
    up = draw.right.xyz * axis.x + draw.up.xyz * axis.y; right = draw.right.xyz * axis.y - draw.up.xyz * axis.x;
  }
  let scale = vec2f(length(draw.world[0].xyz),length(draw.world[1].xyz));
  let c = cos(angle); let s = sin(angle);
  var extent = size * scale;
  if (mode == 4u) { extent.y += length(worldVelocity) * draw.effects.w; }
  let scaledCorner = corner * extent;
  let rotated = vec2f(c*scaledCorner.x-s*scaledCorner.y,s*scaledCorner.x+c*scaledCorner.y);
  var worldPosition = center + right * rotated.x + up * rotated.y;
  if (mode == 2u) {
    let local = corner * size;
    let oriented = vec2f(c*local.x-s*local.y,s*local.x+c*local.y);
    worldPosition = center + draw.world[0].xyz * oriented.x + draw.world[1].xyz * oriented.y;
  }
  var normal = safeNormalize3D(cross(right,up),vec3f(0.0,0.0,1.0));
  __MESH_VERTEX__
  let frame = u32(max(0.0, floor(age * draw.sheet.z))) % max(1u, u32(draw.sheet.x * draw.sheet.y));
  uv = (uv + vec2f(f32(frame % u32(draw.sheet.x)), f32(frame / u32(draw.sheet.x)))) / draw.sheet.xy;
  uv = draw.uvRect.xy + uv * draw.uvRect.zw;
  if (draw.textureFlags.z != 0u) { uv.y = 1.0 - uv.y; }
  var out: Vertex3D;
  out.clip = draw.projection * vec4f(worldPosition,1.0);
  out.uv=uv; out.color=vec4f(linear3D(srgb),alpha); out.normal=normal;
  out.distance = -(draw.view * vec4f(worldPosition,1.0)).z;
  out.local=corner*2.0;
  return out;
}
fn viewDistance3D(depth: f32) -> f32 {
  return -(draw.depth.y - depth * draw.depth.w) / (depth * draw.depth.z - draw.depth.x);
}
fn shade3D(in: Vertex3D) -> vec4f {
  var tex = textureSample(colorTexture,colorSampler,in.uv);
  if (draw.textureFlags.y != 0u) { tex.a = 1.0; }
  if (draw.textureFlags.x != 0u && tex.a > 1e-6) { tex = vec4f(tex.rgb/tex.a,tex.a); }
  var alpha=tex.a*in.color.a;
  if (draw.sheet.w > 0.0) { alpha *= pow(max(0.0,1.0-dot(in.local,in.local)),2.0); }
  if (draw.effects.y > 0.0) { alpha *= clamp(in.distance/draw.effects.y,0.0,1.0); }
  __DEPTH_FADE__
  var illumination=vec3f(1.0);
  if (draw.render.w != 0u) { illumination=draw.ambient.xyz + draw.sunColor.xyz*max(0.0,dot(normalize(in.normal),-draw.sunDirection.xyz)); }
  return vec4f(tex.rgb*in.color.rgb*(illumination+draw.effects.z),alpha);
}
@fragment fn fragmentMain(in: Vertex3D) -> @location(0) vec4f {
  let color = shade3D(in);
  return vec4f(color.rgb*color.a,color.a);
}
struct Weighted3D { @location(0) accumulation: vec4f, @location(1) revealage: vec4f }
@fragment fn weightedFragmentMain(in: Vertex3D) -> Weighted3D {
  let color = shade3D(in);
  let weight=clamp(color.a*max(1e-2,3e3*pow(max(1.0-max(in.distance,0.1)/90.0,0.02),3.0)),1e-3,1e3);
  var result: Weighted3D;
  result.accumulation=vec4f(color.rgb*color.a*weight,color.a*weight); result.revealage=vec4f(color.a);
  return result;
}
