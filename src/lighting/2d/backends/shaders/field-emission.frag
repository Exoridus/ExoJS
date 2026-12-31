#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 v_world;

uniform highp sampler2D u_emission;

out vec4 fragColor;

/** Golden-angle step: consecutive taps spread evenly over the disc. */
const float GOLDEN_ANGLE = 2.39996323;

// Channel 4 selects the field's RGB as linear emission; channels 0-3 emit one scalar in every color channel.
vec3 emissionTexel(ivec2 texel, ivec2 size) {
    if (any(lessThan(texel, ivec2(0))) || any(greaterThanEqual(texel, size))) {
        return vec3(0.0);
    }
    vec4 value = texelFetch(u_emission, texel, 0);
    int channel = int(uniforms.u_emissionControls.z);
    return channel > 3 ? value.rgb : vec3(value[channel]);
}

// Manual bilinear reconstruction with zero outside the domain, so an edge texel
// is not stretched past the field and no float-filterable format is needed.
vec3 emissionAt(vec2 world) {
    vec2 uv = (world - uniforms.u_emissionDomain.xy) / uniforms.u_emissionDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.u_emissionControls.y;
    ivec2 size = textureSize(u_emission, 0);
    vec2 p = uv * vec2(size) - 0.5;
    if (any(lessThan(p, vec2(-1.0))) || any(greaterThan(p, vec2(size)))) {
        return vec3(0.0);
    }
    ivec2 a = ivec2(floor(p));
    vec2 f = p - floor(p);
    vec3 value = mix(mix(emissionTexel(a, size), emissionTexel(a + ivec2(1, 0), size), f.x),
                      mix(emissionTexel(a + ivec2(0, 1), size), emissionTexel(a + ivec2(1, 1), size), f.x), f.y);
    return clamp(value - uniforms.u_emissionControls.w, 0.0, 65504.0);
}

void main() {
    int count = int(uniforms.u_emissionControls.x);
    float radius = uniforms.u_emissionColor.w;
    vec3 total = vec3(0.0);
    float weights = 0.0;
    for (int i = 0; i < 64; i++) {
        if (i >= count) break;
        // Squared distance fraction, area-uniform over the disc; the weight reaches zero at the rim.
        float reach = (float(i) + 0.5) / float(count);
        float angle = float(i) * GOLDEN_ANGLE;
        float weight = (1.0 - reach) * (1.0 - reach);
        total += weight * emissionAt(v_world + vec2(cos(angle), sin(angle)) * (sqrt(reach) * radius));
        weights += weight;
    }
    fragColor = vec4(uniforms.u_emissionColor.rgb * (total / weights), 1.0);
}
