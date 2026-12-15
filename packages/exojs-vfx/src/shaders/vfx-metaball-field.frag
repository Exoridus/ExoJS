#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform sampler2D uSources;
uniform float uOrientation;
uniform vec4 uDomain;
uniform vec4 uSettings;
in vec2 vUv;
out vec4 fragColor;

void main() {
    vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    vec2 position = uv * uDomain.xy;
    float density = 0.0;
    for (int i = 0; i < 128; i++) {
        if (i >= int(uSettings.x)) break;
        vec4 source = texelFetch(uSources, ivec2(i, 0), 0);
        if (source.w <= 0.0) continue;
        vec2 delta = position - source.xy;
        float radiusSquared = source.z * source.z;
        density += source.w * radiusSquared / max(dot(delta, delta), radiusSquared * 0.04);
    }
    fragColor = vec4(min(density, 16000.0), 0.0, 0.0, 0.0);
}
