// Composed after the native spatial fragment; the assembly provides the version and entry point.
layout(location = 2) out vec4 outRadiance;
layout(location = 3) out vec4 outShaded;

vec3 captureSpatialPointLight(uint lightIndex, vec3 N) {
  vec4 point = spatialLightPosition(lightIndex);
  vec4 color = spatialLightColor(lightIndex);
  vec3 delta = point.xyz - v_worldPos;
  float distanceToLight = length(delta);
  float attenuation = clamp(1.0 - distanceToLight / max(point.w, 0.001), 0.0, 1.0);
  float cosine = max(dot(N, delta / max(distanceToLight, 1e-4)), 0.18);
  return color.rgb * color.w * attenuation * attenuation * cosine;
}

void captureSpatialSurface() {
  shadeNativeColor();
  outShaded = outColor;
  int flags = int(v_meta.y + 0.5);
  int slot = int(v_meta.x + 0.5);
  vec4 tex = sampleMaterialTexture(slot, v_uv);
  tex = forceOpaqueSampleAlpha(tex, u_textureArray == 0 && (u_opaqueMask & (1 << slot)) != 0);
  tex = associateSampledColor(tex, (u_premultiplyMask & (1 << slot)) != 0 && u_textureArray == 0);
  bool straight = u_textureArray == 0 && (u_straightMask & (1 << slot)) != 0;
  vec3 albedo = (straight ? tex.rgb : (tex.a > 1e-8 ? tex.rgb / tex.a : vec3(0.0))) * v_color.rgb;
  vec3 N = normalizeSpatial(v_normal, vec3(0.0, 1.0, 0.0));
  if (!gl_FrontFacing) { N = -N; }
  vec3 radiance = albedo * v_meta.z;
  bool unlit = (flags & 4) != 0;
  if (!unlit) {
    float shadow = (flags & 16) != 0 ? computeShadow(v_shadowCoord, N) : 1.0;
    vec3 incoming = u_sunColor.rgb * max(dot(N, normalize(u_sunDir.xyz)), 0.0) * u_sunDir.w * shadow;
    uvec2 lightCluster = spatialLightCluster(v_worldPos, u_viewProj * vec4(v_worldPos, 1.0));
    if (lightCluster.x == SPATIAL_LIGHT_LIST_MODE) {
      for (uint lightIndex = 0u; lightIndex < lightCluster.y; lightIndex++) {
        incoming += captureSpatialPointLight(lightIndex, N);
      }
    } else {
      for (uint entry = 0u; entry < lightCluster.y; entry++) {
        incoming += captureSpatialPointLight(spatialLightIndex(lightCluster, entry), N);
      }
    }
    radiance += albedo * incoming;
  }
  float linearDepth = dot(u_cameraPos.xyz - v_worldPos, cross(u_cameraRight.xyz, u_cameraUp.xyz));
  outColor = vec4(N, linearDepth);
  outReveal = vec4(unlit ? vec3(0.0) : albedo, 1.0);
  outRadiance = vec4(radiance, 1.0);
}
