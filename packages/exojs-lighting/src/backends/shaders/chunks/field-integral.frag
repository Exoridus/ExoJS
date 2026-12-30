// Midpoint integral of a borrowed field along a stretch, over the part inside its domain and
// sampled no finer than its texels. `controls` is (samples, orientation, channel, threshold).
// Returns (integral, length inside, entry and exit distance along the stretch).
vec2 fieldClipAxis(float origin, float direction, float low, float high, vec2 span) {
    if (abs(direction) < 1e-10) {
        return origin < low || origin > high ? vec2(1.0, 0.0) : span;
    }
    vec2 cuts = (vec2(low, high) - origin) / direction;
    return vec2(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
vec4 fieldSample(highp sampler2D field, vec4 domain, vec4 controls, vec2 world) {
    vec2 uv = (world - domain.xy) / domain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * controls.y;
    ivec2 size = textureSize(field, 0);
    vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
    ivec2 a = ivec2(floor(p));
    ivec2 b = min(a + 1, size - 1);
    vec2 f = fract(p);
    vec4 value = mix(mix(texelFetch(field, a, 0), texelFetch(field, ivec2(b.x, a.y), 0), f.x),
                     mix(texelFetch(field, ivec2(a.x, b.y), 0), texelFetch(field, b, 0), f.x), f.y);
    return value;
}
float fieldAt(highp sampler2D field, vec4 domain, vec4 controls, vec2 world) {
    return clamp(fieldSample(field, domain, controls, world)[int(controls.z)] - controls.w, 0.0, 65504.0);
}
vec4 fieldIntegral(highp sampler2D field, vec4 domain, vec4 controls, vec2 a, vec2 b) {
    vec2 ray = b - a;
    vec2 span = fieldClipAxis(a.x, ray.x, domain.x, domain.x + domain.z, vec2(0.0, 1.0));
    span = fieldClipAxis(a.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) return vec4(0.0);
    float inside = length(ray) * (span.y - span.x);
    vec2 texel = domain.zw / vec2(textureSize(field, 0));
    int count = clamp(int(ceil(inside / min(texel.x, texel.y))), 1, int(controls.x));
    float total = 0.0;
    for (int i = 0; i < 64; i++) {
        if (i >= count) break;
        total += fieldAt(field, domain, controls, a + ray * mix(span.x, span.y, (float(i) + 0.5) / float(count)));
    }
    return vec4(total * inside / float(count), inside, length(ray) * span);
}
