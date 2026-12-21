#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

layout(std140) uniform SpatialSceneUniforms {
  mat4 u_viewProj;
  mat4 u_lightViewProj;
  vec4 u_cameraPos;
  vec4 u_cameraRight;
  vec4 u_cameraUp;
  vec4 u_sunDir;
  vec4 u_sunColor;
  vec4 u_skyAmbient;
  vec4 u_groundAmbient;
  vec4 u_fogColor;
  vec4 u_screenParams;   // xy = invScreenSize, z = min(pointLights, 8), w = useTextureArray
  vec4 u_pointLightPos[8];
  vec4 u_pointLightCol[8];
};

uniform sampler2D u_textures[12];
uniform sampler2DArray u_texArray;
uniform sampler2D u_shadowMap;
uniform sampler2D u_opaqueDepth;
uniform int u_textureArray;
uniform int u_premultiplyMask;
uniform int u_straightMask;
uniform int u_opaqueMask;
uniform int u_renderMode; // 0 = opaque/cutout, 1 = sorted transparent, 2 = WBOIT MRT, 3 = shadow depth-only

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;
in vec4 v_color;
in vec4 v_meta;
in vec4 v_shadowCoord;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outReveal;

vec4 sampleMaterialTexture(int slot, vec2 uv) {
  if (u_textureArray != 0) {
    return texture(u_texArray, vec3(uv, float(slot)));
  }
  switch (slot) {
    case 0: return texture(u_textures[0], uv);
    case 1: return texture(u_textures[1], uv);
    case 2: return texture(u_textures[2], uv);
    case 3: return texture(u_textures[3], uv);
    case 4: return texture(u_textures[4], uv);
    case 5: return texture(u_textures[5], uv);
    case 6: return texture(u_textures[6], uv);
    case 7: return texture(u_textures[7], uv);
    case 8: return texture(u_textures[8], uv);
    case 9: return texture(u_textures[9], uv);
    case 10: return texture(u_textures[10], uv);
    default: return texture(u_textures[11], uv);
  }
}

vec3 normalizeSpatial(vec3 value, vec3 fallback) {
  float maximum = max(max(abs(value.x), abs(value.y)), abs(value.z));
  if (maximum == 0.0) { return fallback; }
  vec3 scaled = value / maximum;
  return scaled * inversesqrt(dot(scaled, scaled));
}

float computeShadow(vec4 shadowCoord, vec3 normal) {
  if (u_cameraPos.w < 0.5) {
    return 1.0;
  }
  vec3 proj = shadowCoord.xyz / max(shadowCoord.w, 1e-5);
  vec2 uv = proj.xy * 0.5 + 0.5;
  float depth = proj.z * 0.5 + 0.5; // WebGL2 NDC [-1,1] -> [0,1]
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth > 1.0 || depth < 0.0) {
    return 1.0;
  }
  float ndl = max(dot(normal, normalize(u_sunDir.xyz)), 0.0);
  float bias = max(u_cameraRight.w * (1.0 - ndl), u_cameraRight.w * 0.35);
  vec2 texel = 1.0 / vec2(textureSize(u_shadowMap, 0));
  float lit = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      float mapDepth = texture(u_shadowMap, uv + vec2(float(x), float(y)) * texel).r;
      lit += (depth - bias <= mapDepth) ? 1.0 : 0.0;
    }
  }
  return mix(0.32, 1.0, lit / 9.0);
}

vec3 spatialPointLight(uint lightIndex, vec3 worldPos, vec3 N) {
  vec4 lp = spatialLightPosition(lightIndex);
  vec4 lc = spatialLightColor(lightIndex);
  vec3 toL = lp.xyz - worldPos;
  float dist = length(toL);
  float atten = clamp(1.0 - dist / max(lp.w, 0.001), 0.0, 1.0);
  atten *= atten;
  float pNdl = max(dot(N, toL / max(dist, 1e-4)), 0.18);
  return lc.rgb * (lc.w * atten * pNdl);
}

void main() {
  int slot = int(v_meta.x + 0.5);
  int flags = int(v_meta.y + 0.5);
  float emissive = v_meta.z;
  float specPower = v_meta.w;

  vec4 tex = sampleMaterialTexture(slot, v_uv);
  tex = forceOpaqueSampleAlpha(tex, u_textureArray == 0 && (u_opaqueMask & (1 << slot)) != 0);
  float alpha = tex.a * v_color.a;

  // Alpha cutout check (also respected during shadow pass)
  if ((flags & 8) != 0 && alpha < 0.45) {
    discard;
  }

  if (u_renderMode == 3) {
    outColor = vec4(1.0);
    outReveal = vec4(1.0);
    return;
  }

  // WBOIT depth test against opaque DepthTexture
  if (u_renderMode == 2) {
    vec2 screenUv = gl_FragCoord.xy * u_screenParams.xy;
    float opaqueDepth = texture(u_opaqueDepth, screenUv).r;
    if (gl_FragCoord.z > opaqueDepth + 1e-5) {
      discard;
    }
  }

  // Native textures are resolved to linear light by Core before sampling.
  tex = associateSampledColor(tex, (u_premultiplyMask & (1 << slot)) != 0 && u_textureArray == 0);
  bool straight = u_textureArray == 0 && (u_straightMask & (1 << slot)) != 0;
  vec3 unassociated = straight ? tex.rgb : (tex.a > 1e-8 ? tex.rgb / tex.a : vec3(0.0));
  vec3 albedo = unassociated * v_color.rgb;
  vec3 finalRgb;

  if ((flags & 4) != 0) {
    finalRgb = albedo * (1.0 + emissive);
  } else {
    vec3 N = normalizeSpatial(v_normal, vec3(0.0, 1.0, 0.0));
    if (!gl_FrontFacing) {
      N = -N;
    }
    vec3 V = normalizeSpatial(u_cameraPos.xyz - v_worldPos, N);
    vec3 L = normalize(u_sunDir.xyz);
    float ndl = max(dot(N, L), 0.0);

    // Hemisphere sky/ground ambient
    float hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 ambient = mix(u_groundAmbient.rgb, u_skyAmbient.rgb, hemi) * u_sunColor.w;

    float shadow = ((flags & 16) != 0) ? computeShadow(v_shadowCoord, N) : 1.0;
    vec3 diffuse = u_sunColor.rgb * (ndl * u_sunDir.w * shadow);

    // Subtle Blinn-Phong specular highlight
    vec3 H = normalizeSpatial(L + V, N);
    float spec = pow(max(dot(N, H), 0.0), 32.0) * specPower * shadow * step(0.01, ndl);
    vec3 specular = u_sunColor.rgb * spec;

    // Dynamic point lights
    uvec2 lightCluster = spatialLightCluster(v_worldPos, u_viewProj * vec4(v_worldPos, 1.0));
    vec3 pointContrib = vec3(0.0);
    // List mode walks the light records directly, so the per-light loop carries no mode branch.
    if (lightCluster.x == SPATIAL_LIGHT_LIST_MODE) {
      for (uint lightIndex = 0u; lightIndex < lightCluster.y; lightIndex++) {
        pointContrib += spatialPointLight(lightIndex, v_worldPos, N);
      }
    } else {
      for (uint entry = 0u; entry < lightCluster.y; entry++) {
        pointContrib += spatialPointLight(spatialLightIndex(lightCluster, entry), v_worldPos, N);
      }
    }

    finalRgb = albedo * (ambient + diffuse + pointContrib) + specular + albedo * emissive;
  }

  // Atmospheric distance fog
  if (u_fogColor.w > 0.0001) {
    float dist = length(u_cameraPos.xyz - v_worldPos);
    float fogFactor = clamp((dist - u_skyAmbient.w) / max(u_groundAmbient.w - u_skyAmbient.w, 0.001), 0.0, 1.0);
    fogFactor = clamp(fogFactor * u_fogColor.w, 0.0, 0.92);
    finalRgb = mix(finalRgb, u_fogColor.rgb, fogFactor);
  }

  if (u_renderMode == 2) {
    // Weighted blended transparency is an order-independent approximation.
    float zView = max(length(u_cameraPos.xyz - v_worldPos), 0.1);
    float w = clamp(alpha * max(1e-2, 3e3 * pow(max(1.0 - zView / 90.0, 0.02), 3.0)), 1e-3, 1e3);
    outColor = vec4(finalRgb * alpha * w, alpha * w);
    outReveal = vec4(alpha, alpha, alpha, alpha);
  } else {
    // ExoJS linear working targets expect premultiplied alpha output
    float outA = (u_renderMode == 0) ? 1.0 : alpha;
    outColor = vec4(finalRgb * outA, outA);
    outReveal = vec4(0.0);
  }
}
