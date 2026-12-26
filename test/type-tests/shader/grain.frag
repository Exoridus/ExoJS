#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D uTexture;
out vec4 color;
void main(){
  vec4 c = texture(uTexture,vUv);
  float mask = float((uint(gl_FragCoord.x) ^ uniforms.seed) & 1u);
  color = vec4(c.rgb * (1.0 - mask * uniforms.amount), c.a);
}
