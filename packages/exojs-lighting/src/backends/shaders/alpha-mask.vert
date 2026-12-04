// A texture-alpha caster uses its own frame and world placement, independent
// of the material used to paint it into the scene.
in vec4 aFrame;
in float aThreshold;

out vec2 v_uv;
flat out float v_threshold;
flat out vec4 v_frame;

void main() {
    gl_Position = vec4(exoInstanceClipPosition(a_position, a_nodeIndex), 0.0, 1.0);
    vec2 local = vec2(a_position.x, uniforms.uFlipY > 0.5 ? 1.0 - a_position.y : a_position.y);
    v_uv = aFrame.xy + local * aFrame.zw;
    v_threshold = aThreshold;
    v_frame = aFrame;
}
