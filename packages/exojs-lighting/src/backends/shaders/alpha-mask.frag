#version 300 es
precision highp float;

in vec2 v_uv;
flat in float v_threshold;
uniform highp sampler2D uAlbedo;

out vec4 fragColor;

void main() {
    // Test before blending: overlapping rejected pixels must stay unblocked.
    // Equality is opaque, including zero alpha within a zero-threshold quad.
    float blocked = step(v_threshold, texture(uAlbedo, v_uv).a);
    fragColor = vec4(vec3(blocked), blocked);
}
