#version 300 es
precision highp float;
in vec2 vUv;
uniform float uOrientation;
uniform vec4 uDensity;
out vec4 fragColor;
void main() {
    float top = 0.5 + (vUv.y - 0.5) * uOrientation;
    fragColor = vec4(uDensity.x + top * uDensity.y, 0.0, 0.0, 1.0);
}
