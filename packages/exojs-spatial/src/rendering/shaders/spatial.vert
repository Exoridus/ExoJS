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

mat3 spatialNormalMatrix(mat3 matrix) {
  vec3 largest = max(max(abs(matrix[0]), abs(matrix[1])), abs(matrix[2]));
  float maximum = max(max(largest.x, largest.y), largest.z);
  if (maximum == 0.0) { return mat3(0.0); }
  mat3 scaled = matrix / maximum;
  vec3 c0 = cross(scaled[1], scaled[2]);
  vec3 c1 = cross(scaled[2], scaled[0]);
  vec3 c2 = cross(scaled[0], scaled[1]);
  float orientation = dot(scaled[0], c0) < 0.0 ? -1.0 : 1.0;
  // Inverse-transpose direction without dividing by a tiny determinant.
  return mat3(c0, c1, c2) * orientation;
}

void main() {
  vec3 spatialPosition = a_position;
  vec3 spatialNormal = a_normal;
  // #exo-spatial-vertex-deformation
  int slot = int(a_instanceIndex);
  vec4 r0 = fetchInstTexel(slot, 0);
  vec4 r1 = fetchInstTexel(slot, 1);
  vec4 r2 = fetchInstTexel(slot, 2);
  vec4 instColor = fetchInstTexel(slot, 3);
  vec4 uvRect = fetchInstTexel(slot, 4);
  vec4 meta = fetchInstTexel(slot, 5);

  int flags = int(meta.y + 0.5);
  vec3 worldPos;
  vec3 worldNormal;

  vec3 instOrigin = vec3(r0.w, r1.w, r2.w);
  float orientation = dot(r0.xyz, cross(r1.xyz, r2.xyz)) < 0.0 ? -1.0 : 1.0;
  float sx = length(r0.xyz) * orientation;
  float sy = length(r1.xyz);
  float roll = float(flags >> 6) * (6.283185307179586 / 65536.0);
  vec2 scaledPosition = spatialPosition.xy * vec2(sx, sy);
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
    vec3 transformedNormal = spatialNormalMatrix(m3) * spatialNormal;
    worldNormal = normalizeSpatial(transformedNormal, vec3(0.0, 1.0, 0.0));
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
