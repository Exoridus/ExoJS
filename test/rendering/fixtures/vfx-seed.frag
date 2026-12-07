#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uData;
uniform float uOrientation;
in vec2 vUv;
out vec4 fragColor;
void main() {
    ivec2 extent = textureSize(uData, 0);
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    fragColor = texelFetch(uData, clamp(ivec2(uv * vec2(extent)), ivec2(0), extent - 1), 0);
}
