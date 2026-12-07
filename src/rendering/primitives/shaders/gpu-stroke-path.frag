#version 300 es
precision highp float;

in vec4 v_tint;
layout(location = 0) out vec4 fragColor;

void main() {
    fragColor = vec4(srgbToLinear(v_tint.rgb) * v_tint.a, v_tint.a);
}
