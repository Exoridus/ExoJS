#version 300 es
precision highp float;
precision highp int;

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
  vec4 u_screenParams;
  vec4 u_pointLightPos[8];
  vec4 u_pointLightCol[8];
};

uniform sampler2D u_textures[12];
uniform sampler2D u_shadowMap;
uniform sampler2D u_opaqueDepth;
uniform int u_renderMode;
uniform int u_flipYMask;
uniform int u_opaqueMask;

in vec3 v_worldPos;
in vec3 v_normal;
in vec2 v_uv;
in vec2 v_uv1;
in vec4 v_tangent;
in vec4 v_color;
in vec4 v_meta;
in vec4 v_shadowCoord;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outReveal;
#ifdef EXO_SPATIAL_CAPTURE_PBR
layout(location = 2) out vec4 outRadiance;
layout(location = 3) out vec4 outShaded;
#endif

const float PBR_PI = 3.141592653589793;

vec4 pbrParameter(int index) {
  return texelFetch(u_textures[8], ivec2(index, 0), 0);
}

vec3 pbrNormalize(vec3 value, vec3 fallback) {
  float magnitude = max(max(abs(value.x), abs(value.y)), abs(value.z));
  if (magnitude <= 1e-20) { return fallback; }
  vec3 scaled = value / magnitude;
  return scaled * inversesqrt(dot(scaled, scaled));
}

vec3 pbrDielectricF0;
vec3 pbrDiffuseF0;
float pbrDielectricWeight;
vec2 pbrCoat;
vec3 pbrCoatNormal;
vec3 pbrCoatEncoded;
vec2 pbrCoatDx;
vec2 pbrCoatDy;
float pbrCoatFresnel;
float pbrGrazing;
// #exo-pbr-volume
vec2 pbrMapUv(int index, int slot) {
  vec4 transform = pbrParameter(6 + index * 3);
  vec4 rotation = pbrParameter(7 + index * 3);
  vec2 uv = (rotation.z < 0.5 ? v_uv : v_uv1) * transform.zw;
  uv = transform.xy + vec2(rotation.x * uv.x - rotation.y * uv.y, rotation.y * uv.x + rotation.x * uv.y);
  if ((u_flipYMask & (1 << slot)) != 0) { uv.y = 1.0 - uv.y; }
  return uv;
}

vec2 pbrUv(int slot) {
  return pbrMapUv(slot, slot);
}

vec3 pbrNormal(vec3 encoded, vec2 uvDx, vec2 uvDy, vec3 positionDx, vec3 positionDy, float scale, float authored, int slot) {
  vec3 normal = pbrNormalize(v_normal, vec3(0.0, 1.0, 0.0));
  vec3 mapped = vec3((encoded.xy * 2.0 - 1.0) * scale, encoded.z * 2.0 - 1.0);
  vec3 tangent;
  vec3 bitangent;
  if (abs(v_tangent.w) > 0.5 && authored > 0.5 && (u_flipYMask & (1 << slot)) == 0) {
    tangent = pbrNormalize(v_tangent.xyz - normal * dot(normal, v_tangent.xyz), vec3(1.0, 0.0, 0.0));
    bitangent = cross(normal, tangent) * sign(v_tangent.w);
  } else {
    float determinant = uvDx.x * uvDy.y - uvDx.y * uvDy.x;
    if (abs(determinant) < 1e-12) { return gl_FrontFacing ? normal : -normal; }
    vec3 rawTangent = (positionDx * uvDy.y - positionDy * uvDx.y) / determinant;
    vec3 rawBitangent = (positionDy * uvDx.x - positionDx * uvDy.x) / determinant;
    tangent = pbrNormalize(rawTangent - normal * dot(normal, rawTangent), vec3(1.0, 0.0, 0.0));
    bitangent = cross(normal, tangent) * (dot(cross(normal, tangent), rawBitangent) < 0.0 ? -1.0 : 1.0);
  }
  normal = pbrNormalize(tangent * mapped.x + bitangent * mapped.y + normal * mapped.z, normal);
  return gl_FrontFacing ? normal : -normal;
}

vec4 pbrBilinear(sampler2D source, vec2 uv, ivec2 size, int row, bool longitudeWrap) {
  vec2 coordinate = uv * vec2(size) - 0.5;
  ivec2 first = ivec2(floor(coordinate));
  vec2 fraction = fract(coordinate);
  int x0 = longitudeWrap ? ((first.x % size.x) + size.x) % size.x : clamp(first.x, 0, size.x - 1);
  int x1 = longitudeWrap ? (x0 + 1) % size.x : clamp(first.x + 1, 0, size.x - 1);
  int y0 = clamp(first.y, 0, size.y - 1) + row;
  int y1 = clamp(first.y + 1, 0, size.y - 1) + row;
  vec4 top = mix(texelFetch(source, ivec2(x0, y0), 0), texelFetch(source, ivec2(x1, y0), 0), fraction.x);
  vec4 bottom = mix(texelFetch(source, ivec2(x0, y1), 0), texelFetch(source, ivec2(x1, y1), 0), fraction.x);
  return mix(top, bottom, fraction.y);
}

vec3 pbrBrdfLookup(float normalView, float roughness) {
  return pbrBilinear(u_textures[7], vec2(clamp(normalView, 0.0, 1.0), roughness), ivec2(int(pbrParameter(23).x)), int(pbrParameter(23).y), false).rgb;
}

// Reciprocal multiple-scattering lobe (Kulla and Conty); mirrors pbrMath.ts.
vec3 pbrMultipleScattering(float nv, float nl, float roughness, vec3 f0) {
  vec3 view = pbrBrdfLookup(nv, roughness);
  vec2 light = pbrBrdfLookup(nl, roughness).rg;
  float missing = max(view.b, 1e-4);
  vec3 averageFresnel = f0 + (vec3(pbrGrazing) - f0) / 21.0;
  vec3 fresnel = averageFresnel * averageFresnel * (1.0 - missing) / (vec3(1.0) - averageFresnel * missing);
  return fresnel * (max(1.0 - view.r - view.g, 0.0) * max(1.0 - light.x - light.y, 0.0) / (PBR_PI * missing));
}

float pbrGgx(float roughness, float nh, float nl, float nv) {
  float alphaSquared = pow(max(roughness, 0.045), 4.0);
  float denominator = nh * nh * (alphaSquared - 1.0) + 1.0;
  float distribution = alphaSquared / max(PBR_PI * denominator * denominator, 1e-12);
  float masking = nl * sqrt(nv * nv * (1.0 - alphaSquared) + alphaSquared)
    + nv * sqrt(nl * nl * (1.0 - alphaSquared) + alphaSquared);
  float visibility = 0.5 / max(masking, 1e-12);
  return distribution * visibility;
}

vec3 pbrDirect(vec3 base, float metallic, float roughness, vec3 normal, vec3 view, vec3 light, out vec3 diffuseRadiance) {
  float nl = max(dot(normal, light), 0.0);
  float nv = max(dot(normal, view), 1e-4);
  vec3 halfway = pbrNormalize(view + light, normal);
  float nh = max(dot(normal, halfway), 0.0);
  float vh = clamp(dot(view, halfway), 0.0, 1.0);
  vec3 f0 = mix(pbrDielectricF0, base, metallic);
  vec3 fresnel = f0 + (vec3(pbrGrazing) - f0) * pow(1.0 - vh, 5.0);
  vec3 viewTransmission = vec3(1.0) - mix(pbrDiffuseF0, vec3(pbrGrazing), pow(1.0 - nv, 5.0));
  vec3 lightTransmission = vec3(1.0) - mix(pbrDiffuseF0, vec3(pbrGrazing), pow(1.0 - nl, 5.0));
  vec3 diffuse = PBR_DIFFUSE viewTransmission * lightTransmission * (1.0 - metallic) * base / PBR_PI;
  vec3 result = (diffuse + fresnel * pbrGgx(roughness, nh, nl, nv) + pbrMultipleScattering(nv, nl, roughness, f0)) * nl;
  if (pbrCoatFresnel > 0.0) {
    float topLight = max(dot(pbrCoatNormal, light), 0.0);
    float topView = max(dot(pbrCoatNormal, view), 1e-4);
    float topHalf = clamp(dot(pbrCoatNormal, halfway), 0.0, 1.0);
    result = mix(result, vec3(pbrGgx(pbrCoat.y, topHalf, topLight, topView) * topLight), pbrCoatFresnel);
  }
  diffuseRadiance = diffuse * nl * (1.0 - pbrCoatFresnel);
  return result;
}

vec2 pbrEnvironmentUv(vec3 direction) {
  vec4 environment = pbrParameter(3);
  vec3 rotated = vec3(environment.z * direction.x - environment.w * direction.z, direction.y,
    environment.w * direction.x + environment.z * direction.z);
  // Longitude is undefined at either pole. Use the center meridian there.
  float longitude = 0.0;
  if (rotated.x != 0.0 || rotated.z != 0.0) {
    longitude = atan(rotated.z, rotated.x);
  }
  return vec2(longitude / (2.0 * PBR_PI) + 0.5, acos(clamp(rotated.y, -1.0, 1.0)) / PBR_PI);
}

vec3 pbrSpecularLevel(vec2 uv, int level) {
  int size = int(pbrParameter(4).x + 0.5);
  int height = max(size >> level, 1);
  return pbrBilinear(u_textures[6], uv, ivec2(height * 2, height), 2 * (size - height), true).rgb;
}

vec3 pbrReflection(vec3 normal, vec3 view, float roughness) {
  vec2 reflectedUv = pbrEnvironmentUv(reflect(-view, normal));
  float lod = roughness * max(pbrParameter(4).y - 1.0, 0.0);
  int first = int(floor(lod));
  int last = min(first + 1, int(pbrParameter(4).y + 0.5) - 1);
  vec3 radiance = mix(pbrSpecularLevel(reflectedUv, first), pbrSpecularLevel(reflectedUv, last), fract(lod));
  return radiance;
}

vec3 pbrMultipleWeight(vec3 f0, vec3 specularWeight, float missing) {
  vec3 averageFresnel = f0 + (vec3(pbrGrazing) - f0) / 21.0;
  return specularWeight * averageFresnel * missing / (vec3(1.0) - missing * averageFresnel);
}

vec3 pbrIndirect(vec3 base, float metallic, float roughness, vec3 normal, vec3 view) {
  vec3 f0 = mix(pbrDielectricF0, base, metallic);
  vec4 environment = pbrParameter(3);
  if (environment.x < 0.5) {
    vec3 ambient = mix(u_groundAmbient.rgb, u_skyAmbient.rgb, clamp(normal.y * 0.5 + 0.5, 0.0, 1.0)) * u_sunColor.w;
    return PBR_DIFFUSE base * (1.0 - metallic) * (vec3(1.0) - pbrDiffuseF0) * ambient * (1.0 - pbrCoatFresnel);
  }
  vec2 normalUv = pbrEnvironmentUv(normal);
  vec3 irradiance = pbrBilinear(u_textures[5], normalUv, ivec2(vec2(2.0, 1.0) * pbrParameter(4).z), int(pbrParameter(4).w), true).rgb;
  vec3 radiance = pbrReflection(normal, view, roughness);
  vec2 coefficients = pbrBilinear(u_textures[7], vec2(max(dot(normal, view), 0.0), roughness), ivec2(int(pbrParameter(23).x)), int(pbrParameter(23).y), false).rg;
  vec3 specularWeight = clamp(f0 * coefficients.x + pbrGrazing * coefficients.y, vec3(0.0), vec3(1.0));
  // Multiple scattering (Fdez-Aguera): the energy missing from the single-scattering split sum, lit by irradiance.
  float missing = clamp(1.0 - coefficients.x - coefficients.y, 0.0, 1.0);
  vec3 multipleWeight = pbrMultipleWeight(f0, specularWeight, missing);
  vec3 diffuseWeight = clamp(pbrDiffuseF0 * coefficients.x + pbrGrazing * coefficients.y, vec3(0.0), vec3(1.0));
  vec3 reflectedWeight = diffuseWeight + pbrMultipleWeight(pbrDiffuseF0, diffuseWeight, missing);
  vec3 diffuse = PBR_DIFFUSE base * (1.0 - metallic) * max(vec3(1.0) - reflectedWeight, vec3(0.0)) * irradiance / PBR_PI;
  vec3 reflected = diffuse + radiance * specularWeight + multipleWeight * irradiance / PBR_PI;
  if (pbrCoatFresnel > 0.0) {
    vec3 lut = pbrBrdfLookup(max(dot(pbrCoatNormal, view), 0.0), pbrCoat.y);
    reflected = mix(reflected, pbrReflection(pbrCoatNormal, view, pbrCoat.y) * (lut.x + lut.y), pbrCoatFresnel);
  }
  return reflected * environment.y;
}

float pbrShadow(vec3 normal) {
  if (u_cameraPos.w < 0.5) { return 1.0; }
  vec3 projected = v_shadowCoord.xyz / max(v_shadowCoord.w, 1e-5);
  vec2 uv = projected.xy * 0.5 + 0.5;
  float depth = projected.z * 0.5 + 0.5;
  if (uv.x <= 0.01 || uv.x >= 0.99 || uv.y <= 0.01 || uv.y >= 0.99 || depth < 0.0 || depth > 1.0) { return 1.0; }
  float nl = max(dot(normal, normalize(u_sunDir.xyz)), 0.0);
  float bias = max(u_cameraRight.w * (1.0 - nl), u_cameraRight.w * 0.35);
  vec2 texel = 1.0 / vec2(textureSize(u_shadowMap, 0));
  float lit = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      lit += depth - bias <= texture(u_shadowMap, uv + vec2(x, y) * texel).r ? 1.0 : 0.0;
    }
  }
  return lit / 9.0;
}

vec3 pbrPointLight(uint lightIndex, vec3 base, float metallic, float roughness, vec3 normal, vec3 view, out vec3 diffuseRadianceOut) {
  vec4 point = spatialLightPosition(lightIndex);
  vec4 color = spatialLightColor(lightIndex);
  vec3 delta = point.xyz - v_worldPos;
  float distance = length(delta);
  float attenuation = pow(clamp(1.0 - distance / max(point.w, 0.001), 0.0, 1.0), 2.0);
  vec3 diffuseLight;
  vec3 directColor = pbrDirect(base, metallic, roughness, normal, view, delta / max(distance, 1e-5), diffuseLight);
  diffuseRadianceOut = diffuseLight * color.rgb * (color.w * attenuation);
  return directColor * color.rgb * (color.w * attenuation);
}

void main() {
  vec2 uv0 = pbrUv(0);
  vec2 uv1 = pbrUv(1);
  vec2 uv2 = pbrUv(2);
  vec2 uv3 = pbrUv(3);
  vec2 uv4 = pbrUv(4);
  vec2 dx0 = dFdx(uv0); vec2 dy0 = dFdy(uv0);
  vec2 dx1 = dFdx(uv1); vec2 dy1 = dFdy(uv1);
  vec2 dx2 = dFdx(uv2); vec2 dy2 = dFdy(uv2);
  vec2 dx3 = dFdx(uv3); vec2 dy3 = dFdy(uv3);
  vec2 dx4 = dFdx(uv4); vec2 dy4 = dFdy(uv4);
  vec3 positionDx = dFdx(v_worldPos);
  vec3 positionDy = dFdy(v_worldPos);
  vec4 specular = pbrParameter(21);
  vec4 layers = pbrParameter(22);
  pbrCoat = layers.yz;
  // #exo-pbr-layer-reads
  pbrDielectricWeight = specular.a;
  pbrDielectricF0 = min(vec3(1.0), specular.rgb * layers.x) * pbrDielectricWeight;
  pbrCoat.y = clamp(pbrCoat.y, 0.045, 1.0);
  vec4 baseSample = textureGrad(u_textures[0], uv0, dx0, dy0);
  if ((u_opaqueMask & 1) != 0) { baseSample.a = 1.0; }
  vec4 base = baseSample * pbrParameter(0) * v_color;
  vec4 surface = pbrParameter(2);
  int flags = int(v_meta.y + 0.5);
  if ((flags & 8) != 0 && base.a < surface.w) { discard; }
  if (u_renderMode == 3) { outColor = vec4(1.0); outReveal = vec4(1.0); return; }
  if (u_renderMode == 2 && gl_FragCoord.z > texture(u_opaqueDepth, gl_FragCoord.xy * u_screenParams.xy).r + 1e-5) { discard; }

  vec3 finalRgb = base.rgb;
  vec3 normal = pbrNormalize(v_normal, vec3(0.0, 1.0, 0.0)) * (gl_FrontFacing ? 1.0 : -1.0);
#ifdef EXO_SPATIAL_CAPTURE_PBR
  vec4 diffuseResponse = vec4(0.0);
  vec3 diffuseRadiance = vec3(0.0);
#endif
  if ((flags & 4) == 0) {
    vec4 packed = textureGrad(u_textures[1], uv1, dx1, dy1);
    float metallic = clamp(packed.b * pbrParameter(1).w, 0.0, 1.0);
    float roughness = clamp(packed.g * surface.x, 0.045, 1.0);
    pbrCoatNormal = normal;
    // #exo-pbr-coat-normal
    pbrDiffuseF0 = mix(vec3(max(max(pbrDielectricF0.r, pbrDielectricF0.g), pbrDielectricF0.b)), base.rgb, metallic);
    pbrGrazing = mix(pbrDielectricWeight, 1.0, metallic);
    if ((int(pbrParameter(5).x + 0.5) & 4) != 0) {
      normal = pbrNormal(textureGrad(u_textures[2], uv2, dx2, dy2).rgb, dx2, dy2, positionDx, positionDy, surface.y, pbrParameter(5).y, 2);
    }
    vec3 view = pbrNormalize(u_cameraPos.xyz - v_worldPos, normal);
    pbrCoatFresnel = pbrCoat.x * (0.04 + 0.96 * pow(1.0 - clamp(dot(pbrCoatNormal, view), 0.0, 1.0), 5.0));
    vec3 light = normalize(u_sunDir.xyz);
    float shadow = (flags & 16) != 0 ? pbrShadow(normal) : 1.0;
    vec3 diffuseLight;
    vec3 directColor = pbrDirect(base.rgb, metallic, roughness, normal, view, light, diffuseLight);
    finalRgb = directColor * u_sunColor.rgb * (u_sunDir.w * shadow);
#ifdef EXO_SPATIAL_CAPTURE_PBR
    diffuseRadiance = diffuseLight * u_sunColor.rgb * (u_sunDir.w * shadow);
#endif
    uvec2 lightCluster = spatialLightCluster(v_worldPos, u_viewProj * vec4(v_worldPos, 1.0));
    vec3 pointDiffuse;
    // List mode walks the light records directly, so the per-light loop carries no mode branch.
    if (lightCluster.x == SPATIAL_LIGHT_LIST_MODE) {
      for (uint lightIndex = 0u; lightIndex < lightCluster.y; lightIndex++) {
        finalRgb += pbrPointLight(lightIndex, base.rgb, metallic, roughness, normal, view, pointDiffuse);
#ifdef EXO_SPATIAL_CAPTURE_PBR
        diffuseRadiance += pointDiffuse;
#endif
      }
    } else {
      for (uint entry = 0u; entry < lightCluster.y; entry++) {
        finalRgb += pbrPointLight(spatialLightIndex(lightCluster, entry), base.rgb, metallic, roughness, normal, view, pointDiffuse);
#ifdef EXO_SPATIAL_CAPTURE_PBR
        diffuseRadiance += pointDiffuse;
#endif
      }
    }
    float occlusion = mix(1.0, textureGrad(u_textures[3], uv3, dx3, dy3).r, surface.z);
    finalRgb += pbrIndirect(base.rgb, metallic, roughness, normal, view) * occlusion;
    vec3 emission = textureGrad(u_textures[4], uv4, dx4, dy4).rgb * pbrParameter(1).rgb * pbrParameter(22).w * (1.0 - pbrCoatFresnel);
    // #exo-pbr-transmit
    finalRgb += emission;
#ifdef EXO_SPATIAL_CAPTURE_PBR
    diffuseResponse = vec4(
      base.rgb * (1.0 - pbrCoatFresnel) * (1.0 - metallic) * (vec3(1.0) - pbrDiffuseF0),
      pbrParameter(3).x < 0.5 ? occlusion : 0.0
    );
    diffuseRadiance += emission;
#endif
  }
  if (u_fogColor.w > 0.0001) {
    float fog = clamp((length(u_cameraPos.xyz - v_worldPos) - u_skyAmbient.w) / max(u_groundAmbient.w - u_skyAmbient.w, 0.001), 0.0, 1.0);
    finalRgb = mix(finalRgb, u_fogColor.rgb PBR_FOG, clamp(fog * u_fogColor.w, 0.0, 0.92));
  }
#ifdef EXO_SPATIAL_CAPTURE_PBR
  float linearDepth = dot(u_cameraPos.xyz - v_worldPos, cross(u_cameraRight.xyz, u_cameraUp.xyz));
  outColor = vec4(normal, linearDepth);
  outReveal = diffuseResponse;
  outRadiance = vec4(diffuseRadiance, 1.0);
  outShaded = vec4(finalRgb, 1.0);
#else
  if (u_renderMode == 2) {
    float distance = max(length(u_cameraPos.xyz - v_worldPos), 0.1);
    float weight = clamp(base.a * max(1e-2, 3e3 * pow(max(1.0 - distance / 90.0, 0.02), 3.0)), 1e-3, 1e3);
    outColor = vec4(finalRgb * base.a * weight, base.a * weight);
    outReveal = vec4(base.a);
  } else {
    float alpha = u_renderMode == 0 ? 1.0 : base.a;
    outColor = vec4(finalRgb * alpha, alpha);
    outReveal = vec4(0.0);
  }
#endif
}
