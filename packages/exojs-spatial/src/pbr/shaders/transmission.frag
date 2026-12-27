uniform highp sampler2DArray u_texArray;
flat in mat3 v_inverseBasis;
vec4 pbrVolume;

vec3 pbrFogCorrection = vec3(0.0);

// Keep foreground colors out of the bilinear footprint. Rough taps use a single texel.
vec4 pbrLoad(ivec2 p, ivec2 size, float limit) {
  vec4 s = texelFetch(u_texArray,ivec3(clamp(p,ivec2(0),size-1),0),0);
  float w = step(limit,s.a);
  return vec4(s.rgb*w,w);
}

vec4 pbrTap(vec2 uv, float limit) {
  ivec2 size = textureSize(u_texArray,0).xy;
  vec2 p = uv * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  vec4 a = mix(pbrLoad(i,size,limit),pbrLoad(i+ivec2(1,0),size,limit),f.x);
  vec4 b = mix(pbrLoad(i+ivec2(0,1),size,limit),pbrLoad(i+ivec2(1),size,limit),f.x);
  vec4 c = mix(a,b,f.y);
  return vec4(c.rgb/max(c.a,1e-6),c.a);
}

vec3 pbrTransmit(vec3 base, float metallic, float roughness, vec3 n, vec3 v) {
  if (pbrVolume.x <= 0.0 || metallic >= 1.0) { return vec3(0.0); }
  if (u_viewProj[0].w == 0.0 && u_viewProj[1].w == 0.0 && u_viewProj[2].w == 0.0) { v = normalize(cross(u_cameraRight.xyz, u_cameraUp.xyz)); }
  float ior = pbrVolume.z;
  vec3 ray = refract(-v, n, 1.0 / ior);
  float path = pbrVolume.y / max(length(v_inverseBasis * ray), 1e-8);
  vec4 start = u_viewProj * vec4(v_worldPos, 1.0);
  vec4 end = u_viewProj * vec4(v_worldPos + ray * path, 1.0);
  vec2 origin = start.xy / start.w * 0.5 + 0.5;
  vec2 uv = end.xy / max(end.w, 1e-5) * 0.5 + 0.5;
  vec2 edge = min(uv, 1.0 - uv);
  float limit = 0.5 + log2(max(gl_FragCoord.z, 1.0 / 16777216.0) / max(1.0 - gl_FragCoord.z, 1.0 / 16777216.0)) / 48.0 - 0.0005;
  uv = mix(origin, uv, smoothstep(0.0, 0.025, min(edge.x,edge.y)) * step(1e-5,end.w));
  vec4 center = pbrTap(uv, limit);
  // The hardware depth test already accepted this pixel. Avoid rejecting it again after quantization.
  if (center.a < 0.5) { uv = origin; center = pbrTap(origin, 0.0); }
  vec3 radiance = center.rgb;
  vec2 size = vec2(textureSize(u_texArray, 0).xy);
  float radius = roughness * roughness * clamp(2.0 * (ior - 1.0), 0.0, 1.0) * min(size.x,size.y) * 0.09;
  if (radius > 0.5) {
    vec2 axis = vec2(1.0,0.0);
    float weight = 1.0;
    for (int i=1; i<=24; ++i) {
      float t = float(i) / 25.0;
      vec4 tap = pbrLoad(ivec2(uv * size + axis * (radius * sqrt(t))), ivec2(size), limit);
      float w = tap.a * (1.0 - t);
      radiance += tap.rgb * w;
      weight += w;
      axis = mat2(-0.737369,0.67549,-0.67549,-0.737369) * axis;
    }
    radiance /= weight;
  }
  if (path > 0.0 && pbrVolume.w > 0.0) {
    radiance *= pow(pbrParameter(PBR_ATTENUATION).rgb,vec3(path / pbrVolume.w));
  }
  float nv = clamp(dot(n, v), 0.0, 1.0);
  vec3 f = mix(pbrDielectricF0,vec3(pbrDielectricWeight),pow(1.0-nv,5.0));
  vec3 throughput = base * (1.0-f) * ((1.0-metallic) * (1.0-pbrCoatFresnel) * pbrVolume.x);
  // The scene already includes fog. Apply only the local share to this interface.
  pbrFogCorrection = throughput * (radiance - u_fogColor.rgb);
  return radiance * throughput;
}
