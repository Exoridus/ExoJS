#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uTexture;
uniform sampler2D uDye;
uniform sampler2D uVelocity;
uniform float uOrientation;
uniform vec4 uStyle;
uniform vec4 uDomain;
uniform vec4 uColor;
uniform vec4 uLight;
uniform vec4 uClock;
in vec2 vUv;
out vec4 fragColor;

vec4 field(sampler2D source, vec2 uv) {
    ivec2 size = textureSize(source, 0);
    vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
    ivec2 a = ivec2(floor(p));
    ivec2 b = min(a + 1, size - 1);
    vec2 t = fract(p);
    return mix(mix(texelFetch(source, a, 0), texelFetch(source, ivec2(b.x, a.y), 0), t.x),
               mix(texelFetch(source, ivec2(a.x, b.y), 0), texelFetch(source, b, 0), t.x), t.y);
}

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x), f.y);
}

vec3 thermal(float heat) {
    vec3 coal = vec3(0.52, 0.012, 0.001);
    vec3 orange = vec3(1.0, 0.19, 0.008);
    vec3 gold = vec3(1.0, 0.68, 0.12);
    vec3 white = vec3(1.0, 0.92, 0.66);
    vec3 c = mix(coal, orange, smoothstep(0.08, 0.6, heat));
    c = mix(c, gold, smoothstep(0.55, 1.3, heat));
    return mix(c, white, smoothstep(1.2, 2.7, heat));
}

void main() {
    vec4 sampleValue = field(uTexture, vUv);
    float density = max(0.0, sampleValue.r);
    float heat = max(0.0, sampleValue.g);
    vec2 velocity = field(uVelocity, vUv).rg;
    vec2 domainUv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    vec2 p = domainUv * uDomain.zw;
    float grain = noise(p * 0.051 + vec2(-uClock.x * 0.15, uClock.x * 1.1));
    grain = grain * 0.65 + noise(p * 0.109 - velocity * 0.004) * 0.35;
    density *= mix(1.0, 0.55 + 0.9 * grain, uStyle.w);
    float alpha = 1.0 - exp(-density * min(uStyle.y, 100.0));
    vec2 lightStep = uLight.xy / max(length(uLight.xy), 0.000001) * 11.0 / uDomain.zw;
    lightStep.y *= uOrientation;
    float shadow = 0.0;
    for (int i = 1; i <= 4; i++) {
        shadow += max(0.0, field(uTexture, vUv + lightStep * float(i)).r - density * 0.15);
    }
    float illumination = uLight.z + (1.0 - uLight.z) * exp(-shadow * 0.24 * uLight.w);
    vec3 dye = max(vec3(0.0), field(uDye, vUv).rgb) / max(sampleValue.r, 0.0001);
    vec3 base = uColor.rgb * mix(vec3(1.0), clamp(dye, 0.0, 2.0), 0.55);
    vec3 color = base * illumination * alpha;
    if (uStyle.x > 0.5 && uStyle.x < 1.5) {
        float flame = smoothstep(0.38, 1.1, heat) * (1.0 - exp(-density * 2.5));
        color += thermal(heat) * flame * min(uStyle.z, 64.0) * (0.25 + min(heat, 4.0) * 0.55);
    } else if (uStyle.x > 1.5 && uStyle.x < 2.5) {
        color = mix(base * 0.36, base * 1.45, illumination) * alpha;
    } else if (uStyle.x > 2.5 && uStyle.x < 3.5) {
        color = vec3(1.0 - exp(-max(0.0, sampleValue.r)));
        alpha = 1.0;
    } else if (uStyle.x > 3.5 && uStyle.x < 4.5) {
        color = thermal(heat) * (1.0 - exp(-heat));
        alpha = 1.0;
    } else if (uStyle.x > 4.5) {
        color = vec3(0.5 + velocity * 0.003, 0.5);
        alpha = 1.0;
    }
    fragColor = vec4(color, alpha);
}
