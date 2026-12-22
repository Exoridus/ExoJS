#version 300 es
precision highp float;
precision highp int;

layout(std140) uniform SpatialSceneUniforms {
  mat4 u_viewProj;
  mat4 u_lightViewProj;
  vec4 u_cameraPos;      // xyz = eye, w = shadowEnabled
  vec4 u_cameraRight;    // xyz = right, w = shadowBias
  vec4 u_cameraUp;       // xyz = up, w = isWebGpu (0.0 for WebGL2)
  vec4 u_sunDir;         // xyz = dir toward sun, w = sunIntensity
  vec4 u_sunColor;       // rgb = sun color, w = ambientIntensity
  vec4 u_skyAmbient;     // rgb = sky, w = fogStart
  vec4 u_groundAmbient;  // rgb = ground, w = fogEnd
  vec4 u_fogColor;       // rgb = fog color, w = fogDensity
  vec4 u_screenParams;   // xy = invScreenSize, z = numPointLights, w = useTextureArray
  vec4 u_pointLightPos[8];
  vec4 u_pointLightCol[8];
};

uniform highp sampler2D u_instanceTex;
uniform int u_instanceTexWidth; // in texels (multiple of 6)
uniform int u_textureArray;
uniform int u_flipYMask;
uniform int u_shadowPass;       // 1 = render from lightViewProj
uniform int u_localRecords;     // 1 = compose records with u_population
uniform vec4 u_population[3];   // xyz = linear column, w = translation component

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_color;
layout(location = 4) in uint a_instanceIndex;

// #exo-spatial-vertex-declarations

out vec3 v_worldPos;
out vec3 v_normal;
out vec2 v_uv;
out vec4 v_color;
out vec4 v_meta;       // x = texSlot, y = flags, z = emissive, w = specular
out vec4 v_shadowCoord;

vec4 fetchInstTexel(int slot, int offset) {
  int texelIndex = slot * 6 + offset;
  int tx = texelIndex % u_instanceTexWidth;
  int ty = texelIndex / u_instanceTexWidth;
  return texelFetch(u_instanceTex, ivec2(tx, ty), 0);
}

vec3 normalizeSpatial(vec3 value, vec3 fallback) {
  float maximum = max(max(abs(value.x), abs(value.y)), abs(value.z));
  if (maximum == 0.0) { return fallback; }
  vec3 scaled = value / maximum;
  return scaled * inversesqrt(dot(scaled, scaled));
}

float spatialMaximum(vec3 value) {
  return max(max(abs(value.x), abs(value.y)), abs(value.z));
}

vec3 spatialColumn(vec3 value) {
  float maximum = spatialMaximum(value);
  if (maximum == 0.0) { return vec3(0.0); }
  return value / maximum;
}

float spatialAxisOffset(float position, vec3 axis) {
  float maximum = spatialMaximum(axis);
  if (maximum == 0.0) { return 0.0; }
  return (position * maximum) * length(axis / maximum);
}

vec3 spatialNormal(mat3 matrix, vec3 normal) {
  vec3 scales = vec3(spatialMaximum(matrix[0]), spatialMaximum(matrix[1]), spatialMaximum(matrix[2]));
  mat3 scaled = mat3(spatialColumn(matrix[0]), spatialColumn(matrix[1]), spatialColumn(matrix[2]));
  vec3 c0 = cross(scaled[1], scaled[2]);
  vec3 c1 = cross(scaled[2], scaled[0]);
  vec3 c2 = cross(scaled[0], scaled[1]);
  float orientation = dot(scaled[0], c0) < 0.0 ? -1.0 : 1.0;
  vec3 weights = normalizeSpatial(normal, vec3(0.0));
  if (all(greaterThan(scales, vec3(0.0)))) {
    // Scale only participating inverse-transpose columns; unused tiny axes
    // must not erase a valid normal through a common underflowing cofactor.
    float reference = max(max(scales.x, scales.y), scales.z);
    if (weights.x != 0.0) { reference = min(reference, scales.x); }
    if (weights.y != 0.0) { reference = min(reference, scales.y); }
    if (weights.z != 0.0) { reference = min(reference, scales.z); }
    weights *= vec3(reference) / max(scales, vec3(reference));
  }
  return normalizeSpatial((c0 * weights.x + c1 * weights.y + c2 * weights.z) * orientation, vec3(0.0, 1.0, 0.0));
}

void main() {
  vec3 spatialPosition = a_position;
  vec3 vertexNormal = a_normal;
  // #exo-spatial-vertex-deformation
  int slot = int(a_instanceIndex);
  vec4 r0 = fetchInstTexel(slot, 0);
  vec4 r1 = fetchInstTexel(slot, 1);
  vec4 r2 = fetchInstTexel(slot, 2);
  vec4 instColor = fetchInstTexel(slot, 3);
  vec4 uvRect = fetchInstTexel(slot, 4);
  vec4 meta = fetchInstTexel(slot, 5);

  if (u_localRecords != 0) {
    mat3 population = mat3(u_population[0].xyz, u_population[1].xyz, u_population[2].xyz);
    vec3 origin = population * vec3(r0.w, r1.w, r2.w) + vec3(u_population[0].w, u_population[1].w, u_population[2].w);
    r0 = vec4(population * r0.xyz, origin.x);
    r1 = vec4(population * r1.xyz, origin.y);
    r2 = vec4(population * r2.xyz, origin.z);
  }

  int flags = int(meta.y + 0.5);
  vec3 worldPos;
  vec3 worldNormal;

  vec3 instOrigin = vec3(r0.w, r1.w, r2.w);
  float orientation = dot(spatialColumn(r0.xyz), cross(spatialColumn(r1.xyz), spatialColumn(r2.xyz))) < 0.0 ? -1.0 : 1.0;
  float roll = float(flags >> 6) * (6.283185307179586 / 65536.0);
  vec2 scaledPosition = vec2(spatialAxisOffset(spatialPosition.x, r0.xyz) * orientation, spatialAxisOffset(spatialPosition.y, r1.xyz));
  vec2 billboardPosition = vec2(cos(roll) * scaledPosition.x - sin(roll) * scaledPosition.y,
    sin(roll) * scaledPosition.x + cos(roll) * scaledPosition.y);

  if ((flags & 1) != 0) {
    // Cylindrical (Y-axis locked) billboard for HD-2D sprites & foliage
    vec3 camRightXZ = vec3(u_cameraRight.x, 0.0, u_cameraRight.z);
    float rLen = length(camRightXZ);
    vec3 rightDir = (rLen > 1e-4) ? (camRightXZ / rLen) : vec3(1.0, 0.0, 0.0);
    worldPos = instOrigin + rightDir * billboardPosition.x + vec3(0.0, billboardPosition.y, 0.0);
    // Face softly toward camera horizontal plane for clean lighting
    vec3 toCam = u_cameraPos.xyz - instOrigin;
    toCam.y = 0.0;
    float cLen = length(toCam);
    worldNormal = (cLen > 1e-4) ? (toCam / cLen) : vec3(0.0, 0.0, 1.0);
  } else if ((flags & 2) != 0) {
    // Full spherical billboard for sparks, halos, glows
    worldPos = instOrigin + u_cameraRight.xyz * billboardPosition.x + u_cameraUp.xyz * billboardPosition.y;
    vec3 toCam = u_cameraPos.xyz - instOrigin;
    float cLen = length(toCam);
    worldNormal = (cLen > 1e-4) ? (toCam / cLen) : vec3(0.0, 1.0, 0.0);
  } else {
    mat3 m3 = mat3(r0.xyz, r1.xyz, r2.xyz);
    worldPos = m3 * spatialPosition + instOrigin;
    // Cofactor / inverse-transpose for non-uniform scale & reflections
    worldNormal = spatialNormal(m3, vertexNormal);
  }

  v_worldPos = worldPos;
  v_normal = worldNormal;
  bool flipY = u_textureArray == 0 && (u_flipYMask & (1 << int(meta.x + 0.5))) != 0;
  vec2 materialUv = vec2(a_uv.x, flipY ? 1.0 - a_uv.y : a_uv.y);
  v_uv = uvRect.xy + materialUv * uvRect.zw;
  v_color = a_color * instColor;
  v_meta = meta;
  v_shadowCoord = u_lightViewProj * vec4(worldPos, 1.0);

  if (u_shadowPass != 0) {
    gl_Position = v_shadowCoord;
  } else {
    gl_Position = u_viewProj * vec4(worldPos, 1.0);
  }
}
