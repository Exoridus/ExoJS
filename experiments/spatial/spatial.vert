#version 300 es
precision highp float;
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv;
layout(location=3) in vec4 i0;
layout(location=4) in vec4 i1;
layout(location=5) in vec4 i2;
layout(location=6) in vec4 i3;
layout(location=7) in vec4 iColor;
layout(location=8) in vec4 iParams;
uniform mat4 uViewProjection;
uniform vec4 uRight;
uniform vec4 uUp;
uniform vec4 uEye;
out vec2 vUv;
out vec4 vColor;
out vec3 vNormal;
flat out vec4 vParams;
void main() {
  vec3 p;
  vec3 n;
  if (iParams.x > 0.5) {
    vec3 right = uRight.xyz;
    vec3 up = uUp.xyz;
    if (iParams.x > 1.5) {
      up = vec3(0.0, 1.0, 0.0);
      vec3 toward = uEye.xyz - i3.xyz;
      right = normalize(vec3(toward.z, 0.0, -toward.x) + vec3(1e-8, 0.0, 0.0));
    }
    p = i3.xyz + right * aPosition.x * length(i0.xyz) + up * aPosition.y * length(i1.xyz);
    n = cross(right, up);
  } else {
    p = (mat4(i0, i1, i2, i3) * vec4(aPosition, 1.0)).xyz;
    // Cofactor normal transform, for the positive-scale prototype contract.
    n = cross(i1.xyz, i2.xyz) * aNormal.x + cross(i2.xyz, i0.xyz) * aNormal.y + cross(i0.xyz, i1.xyz) * aNormal.z;
  }
  gl_Position = uViewProjection * vec4(p, 1.0);
  vUv = aUv;
  vColor = iColor;
  vNormal = normalize(n);
  vParams = iParams;
}
