#version 300 es
precision highp float;

uniform sampler2D uCapture;
in vec2 v_uv;
in float v_opacity;
out vec4 fragColor;

void main() {
    // Director captures are already linear and associated. Preserve HDR and
    // multiply both RGB and alpha once when a particle fades.
    fragColor = texture(uCapture, v_uv) * v_opacity;
}
