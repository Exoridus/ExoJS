#version 300 es
precision highp float;
uniform sampler2D u_accumTex;
uniform sampler2D u_revealTex;
uniform vec2 u_inverseSize;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy * u_inverseSize;
  vec4 accum = texture(u_accumTex, uv);
  float reveal = texture(u_revealTex, uv).r;
  float alpha = 1.0 - reveal;
  vec3 average = accum.rgb / max(accum.a, 1e-6);
  outColor = vec4(average * alpha, alpha);
}
