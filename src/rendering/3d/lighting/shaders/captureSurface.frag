// Composed after the native spatial fragment; the assembly provides the version and entry point.
layout(location = 2) out vec4 outRadiance;
layout(location = 3) out vec4 outShaded;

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
    radiance += albedo * (incoming + spatialIrradiance(N));
  }
  float linearDepth = dot(u_cameraPos.xyz - v_worldPos, cross(u_cameraRight.xyz, u_cameraUp.xyz));
  outColor = vec4(N, linearDepth);
  outReveal = vec4(unlit ? vec3(0.0) : albedo, 1.0);
  outRadiance = vec4(radiance, 1.0);
}
