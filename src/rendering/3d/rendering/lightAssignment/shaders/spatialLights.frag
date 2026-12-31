// Clustered point-light lookup; layout documented by the CPU SpatialLightAssignment.
uniform highp usampler2D u_spatialLights;

const uint SPATIAL_LIGHT_LIST_MODE = 0xffffffffu;

uvec4 spatialLightTexel(uint index) {
  return texelFetch(u_spatialLights, ivec2(int(index % 2048u), int(index / 2048u)), 0);
}

// x: first index word of the fragment's cluster, or 0xffffffffu when every light record applies
// (list mode); y: the light count.
uvec2 spatialLightCluster(vec3 worldPos, vec4 clipPos) {
  uvec4 slicing = spatialLightTexel(1u);
  if ((slicing.z & 2u) != 0u) {
    return uvec2(SPATIAL_LIGHT_LIST_MODE, (slicing.w - 4096u) / 2u);
  }
  vec4 depthRow = uintBitsToFloat(spatialLightTexel(0u));
  vec2 transform = uintBitsToFloat(slicing.xy);
  float depth = -(dot(depthRow.xyz, worldPos) + depthRow.w);
  float position = (slicing.z & 1u) != 0u ? log(max(depth, 1e-30)) : depth;
  int slice = clamp(int(floor(position * transform.x + transform.y)), 0, 23);
  vec2 ndc = clipPos.xy / clipPos.w;
  ivec2 tile = clamp(ivec2(floor((ndc * 0.5 + 0.5) * vec2(16.0, 9.0))), ivec2(0), ivec2(15, 8));
  return spatialLightTexel(uint(2 + (slice * 9 + tile.y) * 16 + tile.x)).xy;
}

// Cluster lists only: list mode (x == SPATIAL_LIGHT_LIST_MODE) indexes the light records directly.
uint spatialLightIndex(uvec2 cluster, uint entry) {
  uint word = cluster.x + entry;
  return spatialLightTexel(word >> 2u)[word & 3u];
}

vec4 spatialLightPosition(uint light) {
  return uintBitsToFloat(spatialLightTexel(4096u + light * 2u));
}

vec4 spatialLightColor(uint light) {
  return uintBitsToFloat(spatialLightTexel(4097u + light * 2u));
}

// xyz: surface-to-light direction, w: distance and cone attenuation.
vec4 spatialLightSample(vec4 point, vec3 worldPos, float epsilon) {
  vec3 delta = point.xyz - worldPos;
  float distanceToLight = length(delta);
  if (point.w >= 0.0) {
    float falloff = clamp(1.0 - distanceToLight / max(point.w, 0.001), 0.0, 1.0);
    return vec4(delta / max(distanceToLight, epsilon), falloff * falloff);
  }

  uint extra = uint(-point.w);
  vec4 axis = uintBitsToFloat(spatialLightTexel(extra));
  vec3 cone = uintBitsToFloat(spatialLightTexel(extra + 1u).xyz);
  if (cone.x == 3.0) { return vec4(-axis.xyz, 1.0); }

  vec3 direction = delta / max(distanceToLight, 1e-10);
  float attenuation = 1.0 / max(dot(delta, delta), 1e-20);
  if (axis.w > 0.0) {
    float ratio = min(distanceToLight / axis.w, 1.0);
    float squared = ratio * ratio;
    attenuation *= 1.0 - squared * squared;
  }
  if (cone.x == 2.0) {
    vec3 chord = direction + axis.xyz;
    float angular = clamp(1.0 + (cone.z - dot(chord, chord)) * cone.y, 0.0, 1.0);
    attenuation *= angular * angular;
  }
  return vec4(direction, attenuation);
}
