#version 300 es
precision highp float;
uniform sampler2D uTexture;
in vec2 vUv;
in vec4 vColor;
in vec3 vNormal;
flat in vec4 vParams;
out vec4 outColor;
void main() {
  vec4 texel = texture(uTexture, vUv);
  float alpha = texel.a * vColor.a;
  if (alpha < vParams.y) discard;
  float illumination = mix(1.0, 0.28 + 0.72 * max(dot(normalize(vNormal), normalize(vec3(0.4, 0.8, 0.3))), 0.0), vParams.z);
  outColor = vec4(texel.rgb * vColor.rgb * illumination * alpha, alpha);
}
