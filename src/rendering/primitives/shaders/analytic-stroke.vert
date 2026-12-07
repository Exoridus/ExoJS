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
    gl_Position = vec4((u_projection * u_translation * vec3(a_position, 1.0)).xy, 0.0, 1.0);
    v_pixelPosition = u_viewport.xy + (gl_Position.xy * 0.5 + 0.5) * u_viewport.zw;
    v_position = a_texcoord;
    v_color = a_color;
    v_halfLength = max(abs(a_texcoord.x) - abs(a_texcoord.y), 0.0);
    // The legacy GLSL mesh contract uploads authored RGB as bytes.
    v_tint = vec4(u_tint.rgb / 255.0, u_tint.a);
}
