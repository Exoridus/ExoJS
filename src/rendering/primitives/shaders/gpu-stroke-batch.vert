#version 300 es
precision highp float;

out vec2 v_position;
out vec4 v_color;
out vec4 v_tint;
out vec2 v_pixelPosition;
flat out float v_halfLength;

void main() {
    vec4 m0 = texelFetch(u_transforms, exoTransformTexel(int(a_nodeIndex), 0), 0);
    vec4 m1 = texelFetch(u_transforms, exoTransformTexel(int(a_nodeIndex), 1), 0);
    mat3 transform = mat3(m0.x, m0.z, 0.0, m0.y, m0.w, 0.0, m1.x, m1.y, 1.0);
    expandStroke(u_projection * u_group * transform, a_position, a_texcoord, a_color, uint(gl_VertexID) % 4u);
    v_tint = exoInstanceTint(a_nodeIndex);
}
