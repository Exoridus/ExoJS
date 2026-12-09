uniform highp sampler2D uEmissionField;

float emissionFieldAt(vec2 world) {
    vec2 uv = (world - uniforms.uEmissionDomain.xy) / uniforms.uEmissionDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.uEmissionControls.y;
    ivec2 size = textureSize(uEmissionField, 0);
    vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
    ivec2 a = ivec2(floor(p));
    ivec2 b = min(a + 1, size - 1);
    vec2 f = fract(p);
    vec4 value = mix(mix(texelFetch(uEmissionField, a, 0), texelFetch(uEmissionField, ivec2(b.x, a.y), 0), f.x),
                     mix(texelFetch(uEmissionField, ivec2(a.x, b.y), 0), texelFetch(uEmissionField, b, 0), f.x), f.y);
    return clamp(value[int(uniforms.uEmissionControls.z)] - uniforms.uEmissionControls.w, 0.0, 65504.0);
}
vec2 emissionClipAxis(float origin, float direction, float low, float high, vec2 span) {
    if (abs(direction) < 1e-10) {
        return origin < low || origin > high ? vec2(1.0, 0.0) : span;
    }
    vec2 cuts = (vec2(low, high) - origin) / direction;
    return vec2(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
// Emission met along the visible part of a stretch, as radiance: a midpoint integral of the
// field over the part inside its domain, sampled no finer than its texels, per emission radius.
vec3 fieldEmissionAlong(vec2 rayStart, vec2 rayEnd) {
    vec4 domain = uniforms.uEmissionDomain;
    vec2 ray = rayEnd - rayStart;
    vec2 span = emissionClipAxis(rayStart.x, ray.x, domain.x, domain.x + domain.z, vec2(0.0, 1.0));
    span = emissionClipAxis(rayStart.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) return vec3(0.0);
    float inside = length(ray) * (span.y - span.x);
    vec2 texel = domain.zw / vec2(textureSize(uEmissionField, 0));
    int count = clamp(int(ceil(inside / min(texel.x, texel.y))), 1, int(uniforms.uEmissionControls.x));
    float total = 0.0;
    for (int i = 0; i < 64; i++) {
        if (i >= count) break;
        total += emissionFieldAt(rayStart + ray * mix(span.x, span.y, (float(i) + 0.5) / float(count)));
    }
    return uniforms.uEmissionColor.rgb * (total * inside / float(count) * uniforms.uEmissionColor.w);
}
