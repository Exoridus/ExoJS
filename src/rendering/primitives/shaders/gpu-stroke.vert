#version 300 es
precision highp float;

layout(location = 0) in vec2 a_position;
layout(location = 1) in vec2 a_texcoord;
layout(location = 2) in vec4 a_color;

uniform mat3 u_projection;
uniform mat3 u_translation;
uniform vec4 u_tint;
uniform vec4 u_viewport;

out vec2 v_position;
out vec4 v_color;
out vec4 v_tint;
out vec2 v_pixelPosition;
flat out float v_halfLength;

void main() {
    expandStroke(u_projection * u_translation, a_position, a_texcoord, a_color, uint(gl_VertexID) % 4u);
    v_tint = vec4(u_tint.rgb / 255.0, u_tint.a);
}
