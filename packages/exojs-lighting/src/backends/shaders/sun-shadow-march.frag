#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uTexture;
// Row 0: visible origin.xy, depth span, strip span. Row 1: travel direction.xy.
uniform highp sampler2D uLights;

in vec2 vUv;
out vec4 fragColor;

vec2 clipAxis(float origin, float direction) {
    if (direction == 0.0) {
        return abs(origin) <= 1.0 ? vec2(-1e20, 1e20) : vec2(1e20, -1e20);
    }

    vec2 ends = (vec2(-1.0, 1.0) - origin) / direction;

    return vec2(min(ends.x, ends.y), max(ends.x, ends.y));
}

void main() {
    int bin = int(floor(vUv.x * uniforms.uBins));
    int row = int(floor(vUv.y * uniforms.uRows));
    vec4 light = texelFetch(uLights, ivec2(row, 0), 0);
    vec2 direction = texelFetch(uLights, ivec2(row, 1), 0).xy;

    if (light.z <= 0.0) {
        fragColor = vec4(1.0, 0.0, 0.0, 1.0);
        return;
    }

    float across = (float(bin) + 0.5) * light.w / uniforms.uBins;
    vec2 start = light.xy + vec2(-direction.y, direction.x) * across;
    vec2 origin = vec2(dot(uniforms.uToField.xy, start), dot(uniforms.uToField.zw, start)) + uniforms.uFieldOffset;
    vec2 ray = vec2(dot(uniforms.uToField.xy, direction), dot(uniforms.uToField.zw, direction));
    vec2 xRange = clipAxis(origin.x, ray.x);
    vec2 yRange = clipAxis(origin.y, ray.y);
    // The mask extends upstream of the visible origin. Negative distances
    // are valid blockers for every visible receiver along this strip.
    float first = floor(max(xRange.x, yRange.x) / uniforms.uStep);
    float last = min(xRange.y, yRange.y) + uniforms.uStep;
    float walked = light.z;

    for (int taken = 0; taken < int(uniforms.uMaxSteps); taken++) {
        float distance = (first + float(taken)) * uniforms.uStep;

        if (distance >= light.z || distance > last) {
            break;
        }

        vec2 world = start + direction * distance;
        vec2 clip = vec2(dot(uniforms.uToField.xy, world), dot(uniforms.uToField.zw, world)) + uniforms.uFieldOffset;
        vec2 uv = clip * 0.5 + 0.5;

        if (all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) && texture(uTexture, uv).a > 0.5) {
            walked = distance;
            break;
        }
    }

    // Split depth retains subtexel precision in the half-float atlas, also
    // for the negative depths reached in the upstream field margin.
    float scaledDepth = (walked / light.z) * 2048.0;
    fragColor = vec4(floor(scaledDepth) / 2048.0, fract(scaledDepth), 0.0, 1.0);
}
