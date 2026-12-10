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
uniform int u_useOrderIndex;    // 1 = fetch a_instanceIndex, 0 = use gl_InstanceID directly (repack mode)
uniform int u_shadowPass;       // 1 = render from lightViewProj

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_color;
layout(location = 4) in uint a_instanceIndex;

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

void main() {
  int slot = (u_useOrderIndex != 0) ? int(a_instanceIndex) : gl_InstanceID;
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
  float sx = length(r0.xyz);
  float sy = length(r1.xyz);

  if ((flags & 1) != 0) {
    // Cylindrical (Y-axis locked) billboard for HD-2D sprites & foliage
    vec3 camRightXZ = vec3(u_cameraRight.x, 0.0, u_cameraRight.z);
    float rLen = length(camRightXZ);
    vec3 rightDir = (rLen > 1e-4) ? (camRightXZ / rLen) : vec3(1.0, 0.0, 0.0);
    worldPos = instOrigin + rightDir * (a_position.x * sx) + vec3(0.0, a_position.y * sy, 0.0);
    // Face softly toward camera horizontal plane for clean lighting
    vec3 toCam = u_cameraPos.xyz - instOrigin;
    toCam.y = 0.0;
    float cLen = length(toCam);
    worldNormal = (cLen > 1e-4) ? (toCam / cLen) : vec3(0.0, 0.0, 1.0);
  } else if ((flags & 2) != 0) {
    // Full spherical billboard for sparks, halos, glows
    worldPos = instOrigin + u_cameraRight.xyz * (a_position.x * sx) + u_cameraUp.xyz * (a_position.y * sy);
    vec3 toCam = u_cameraPos.xyz - instOrigin;
    float cLen = length(toCam);
    worldNormal = (cLen > 1e-4) ? (toCam / cLen) : vec3(0.0, 1.0, 0.0);
  } else {
    mat3 m3 = mat3(r0.xyz, r1.xyz, r2.xyz);
    worldPos = m3 * a_position + instOrigin;
    // Cofactor / inverse-transpose for non-uniform scale & reflections
    float det = determinant(m3);
    mat3 normalMat = (abs(det) > 1e-6) ? transpose(inverse(m3)) : m3;
    worldNormal = normalize(normalMat * a_normal);
  }

  v_worldPos = worldPos;
  v_normal = worldNormal;
  v_uv = uvRect.xy + a_uv * uvRect.zw;
  v_color = a_color * instColor;
  v_meta = meta;
  v_shadowCoord = u_lightViewProj * vec4(worldPos, 1.0);

  if (u_shadowPass != 0) {
    gl_Position = v_shadowCoord;
  } else {
    gl_Position = u_viewProj * vec4(worldPos, 1.0);
  }
}
