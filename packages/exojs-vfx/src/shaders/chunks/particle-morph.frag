#version 300 es
precision highp float;

uniform sampler2D uOutgoing;
uniform sampler2D uIncoming;
in vec2 v_from;
in vec2 v_to;
in float v_blend;
out vec4 fragColor;

void main() {
    // Both captures are linear and associated, so a straight mix stays premultiplied.
    fragColor = mix(texture(uOutgoing, v_from), texture(uIncoming, v_to), v_blend);
}
