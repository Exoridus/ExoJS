#version 300 es
precision highp float;

out vec2 v_position;
out vec4 v_color;
out vec4 v_tint;
out vec2 v_pixelPosition;
flat out float v_halfLength;

void main() {
    mat3 transform = exoInstanceTransform(a_nodeIndex);
    expandStroke(u_projection * u_group * transform, a_position, a_texcoord, a_color, uint(gl_VertexID) % 4u);
    v_tint = exoInstanceTint(a_nodeIndex);
}
