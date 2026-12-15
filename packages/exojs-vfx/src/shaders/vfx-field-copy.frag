#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTexture;
out vec4 fragColor;
void main() {
    fragColor = clamp(texture(uTexture, vUv), vec4(-16000.0), vec4(16000.0));
}
