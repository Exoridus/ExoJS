#version 300 es
precision highp float;

uniform sampler2D u_accumTex;
uniform sampler2D u_revealTex;

in vec2 v_uv;
out vec4 outColor;

void main() {
  vec4 accum = texture(u_accumTex, v_uv);
  float reveal = texture(u_revealTex, v_uv).r;
  if (reveal >= 0.9999) {
    discard;
  }
  vec3 avg = accum.rgb / max(accum.a, 1e-4);
  float alpha = clamp(1.0 - reveal, 0.0, 1.0);
  // Premultiplied output for BlendModes.Normal (ONE, ONE_MINUS_SRC_ALPHA)
  outColor = vec4(avg * alpha, alpha);
}
