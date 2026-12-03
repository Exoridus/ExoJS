precision highp float;

out vec2 v_position;
out vec4 v_color;
out vec4 v_tint;
out vec2 v_pixelPosition;
flat out float v_halfLength;

void main() {
    gl_Position = vec4(exoInstanceClipPosition(a_position, a_nodeIndex), 0.0, 1.0);
    v_pixelPosition = u_viewport.xy + (gl_Position.xy * 0.5 + 0.5) * u_viewport.zw;
    v_position = a_texcoord;
    v_color = a_color;
    v_halfLength = max(abs(a_texcoord.x) - abs(a_texcoord.y), 0.0);
    v_tint = exoInstanceTint(a_nodeIndex);
}
