#version 300 es
precision highp float;
precision highp int;

uniform highp sampler2D sceneColor;
uniform highp sampler2D sceneDepth;
uniform ivec2 origin;
uniform bool hasDepth;
out vec4 outColor;

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy) + origin;
  float z = hasDepth ? texelFetch(sceneDepth, pixel, 0).r : 1.0;
  float encoded = 0.5 + log2(max(z, 1.0 / 16777216.0) / max(1.0 - z, 1.0 / 16777216.0)) / 48.0;
  outColor = vec4(texelFetch(sceneColor, pixel, 0).rgb, encoded);
}
