// Clustered point-light lookup; layout documented by the CPU SpatialLightAssignment.
// Requires the spatialLights texture binding declared by the native spatial shader.
const spatialLightListMode = 0xffffffffu;

fn spatialLightTexel(index: u32) -> vec4<u32> {
  return textureLoad(spatialLights, vec2<u32>(index % 2048u, index / 2048u), 0);
}

// x: first index word of the fragment's cluster, or 0xffffffffu when every light record applies
// (list mode); y: the light count.
fn spatialLightCluster(worldPos: vec3<f32>, clipPos: vec4<f32>) -> vec2<u32> {
  let slicing = spatialLightTexel(1u);
  if ((slicing.z & 2u) != 0u) {
    return vec2<u32>(spatialLightListMode, (slicing.w - 4096u) / 2u);
  }
  let depthRow = bitcast<vec4<f32>>(spatialLightTexel(0u));
  let transform = bitcast<vec2<f32>>(slicing.xy);
  let depth = -(dot(depthRow.xyz, worldPos) + depthRow.w);
  let position = select(depth, log(max(depth, 1e-30)), (slicing.z & 1u) != 0u);
  let slice = clamp(i32(floor(position * transform.x + transform.y)), 0, 23);
  let ndc = clipPos.xy / clipPos.w;
  let tile = clamp(vec2<i32>(floor((ndc * 0.5 + 0.5) * vec2<f32>(16.0, 9.0))), vec2<i32>(0), vec2<i32>(15, 8));
  return spatialLightTexel(u32(2 + (slice * 9 + tile.y) * 16 + tile.x)).xy;
}

// Cluster lists only: list mode (x == spatialLightListMode) indexes the light records directly.
fn spatialLightIndex(cluster: vec2<u32>, entry: u32) -> u32 {
  let word = cluster.x + entry;
  return spatialLightTexel(word >> 2u)[word & 3u];
}

fn spatialLightPosition(light: u32) -> vec4<f32> {
  return bitcast<vec4<f32>>(spatialLightTexel(4096u + light * 2u));
}

fn spatialLightColor(light: u32) -> vec4<f32> {
  return bitcast<vec4<f32>>(spatialLightTexel(4097u + light * 2u));
}

// xyz: surface-to-light direction, w: distance and cone attenuation.
fn spatialLightSample(point: vec4<f32>, worldPos: vec3<f32>, epsilon: f32) -> vec4<f32> {
  let delta = point.xyz - worldPos;
  let distanceToLight = length(delta);
  if (point.w >= 0.0) {
    let falloff = clamp(1.0 - distanceToLight / max(point.w, 0.001), 0.0, 1.0);
    return vec4<f32>(delta / max(distanceToLight, epsilon), falloff * falloff);
  }

  let extra = u32(-point.w);
  let axis = bitcast<vec4<f32>>(spatialLightTexel(extra));
  let cone = bitcast<vec3<f32>>(spatialLightTexel(extra + 1u).xyz);
  if (cone.x == 3.0) { return vec4<f32>(-axis.xyz, 1.0); }

  let direction = delta / max(distanceToLight, 1e-10);
  var attenuation = 1.0 / max(dot(delta, delta), 1e-20);
  if (axis.w > 0.0) {
    let ratio = min(distanceToLight / axis.w, 1.0);
    let squared = ratio * ratio;
    attenuation *= 1.0 - squared * squared;
  }
  if (cone.x == 2.0) {
    let chord = direction + axis.xyz;
    let angular = clamp(1.0 + (cone.z - dot(chord, chord)) * cone.y, 0.0, 1.0);
    attenuation *= angular * angular;
  }
  return vec4<f32>(direction, attenuation);
}
