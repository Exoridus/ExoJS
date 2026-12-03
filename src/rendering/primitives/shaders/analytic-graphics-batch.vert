precision highp float;

out vec2 v_position;
out vec4 v_color;
out vec4 v_tint;

void main() {
    gl_Position = vec4(exoInstanceClipPosition(a_position, a_nodeIndex), 0.0, 1.0);
    v_position = a_texcoord;
    v_color = a_color;
    v_tint = exoInstanceTint(a_nodeIndex);
}
