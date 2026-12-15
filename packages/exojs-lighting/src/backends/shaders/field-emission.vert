// Vertex stage of a field-emission gather. The quad covers the field's domain
// grown by the gather radius; nothing outside it can receive emitted light.
out vec2 v_world;

void main() {
    gl_Position = vec4(exoInstanceClipPosition(a_position, a_nodeIndex), 0.0, 1.0);
    v_world = uniforms.u_emissionRect.xy + uniforms.u_emissionRect.zw * a_position;
}
