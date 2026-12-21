// Clustered point-light lookup; layout documented by the CPU SpatialLightAssignment.
uniform highp usampler2D u_spatialLights;

uvec4 spatialLightTexel(uint index) {
  return texelFetch(u_spatialLights, ivec2(int(index % 2048u), int(index / 2048u)), 0);
}

// x: first index word of the fragment's cluster, y: its light count.
uvec2 spatialLightCluster(vec3 worldPos, vec4 clipPos) {
  vec4 depthRow = uintBitsToFloat(spatialLightTexel(0u));
  uvec4 slicing = spatialLightTexel(1u);
  vec2 transform = uintBitsToFloat(slicing.xy);
  float depth = -(dot(depthRow.xyz, worldPos) + depthRow.w);
  float position = slicing.z != 0u ? log(max(depth, 1e-30)) : depth;
  int slice = clamp(int(floor(position * transform.x + transform.y)), 0, 23);
  vec2 ndc = clipPos.xy / clipPos.w;
  ivec2 tile = clamp(ivec2(floor((ndc * 0.5 + 0.5) * vec2(16.0, 9.0))), ivec2(0), ivec2(15, 8));
  return spatialLightTexel(uint(2 + (slice * 9 + tile.y) * 16 + tile.x)).xy;
}

uint spatialLightIndex(uint word) {
  return spatialLightTexel(word >> 2u)[word & 3u];
}

vec4 spatialLightPosition(uint light) {
  return uintBitsToFloat(spatialLightTexel(4096u + light * 2u));
}

vec4 spatialLightColor(uint light) {
  return uintBitsToFloat(spatialLightTexel(4097u + light * 2u));
}
