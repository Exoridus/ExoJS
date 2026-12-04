#version 300 es
precision highp float;

in vec2 v_uv;
flat in float v_threshold;
flat in vec4 v_frame;
uniform highp sampler2D uAlbedo;

out vec4 fragColor;

void main() {
    // Keep each filter footprint inside the selected base-level frame.
    // Neighboring atlas pixels and generated mipmaps must not add blockers.
    vec2 inset = min(0.5 / vec2(textureSize(uAlbedo, 0)), v_frame.zw * 0.5);
    vec2 uv = clamp(v_uv, v_frame.xy + inset, v_frame.xy + v_frame.zw - inset);
    // Test before blending: overlapping rejected pixels must stay unblocked.
    // Equality is opaque, including zero alpha within a zero-threshold quad.
    float blocked = step(v_threshold, textureLod(uAlbedo, uv, 0.0).a);
    fragColor = vec4(vec3(blocked), blocked);
}
