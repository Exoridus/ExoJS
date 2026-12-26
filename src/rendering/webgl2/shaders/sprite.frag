#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

// sampleBase dispatches all 16 slots and applies the packed association flag.
in highp vec2 v_texcoord;
in vec4 v_color;

layout(location = 0) out vec4 fragColor;

void main(void) {
    fragColor = sampleBase(v_textureSlot, v_texcoord) * v_color;
}
