uniform highp sampler2D u_density;

// Midpoint optical-depth quadrature over the portion inside the world domain.
vec2 mediumClipAxis(float origin, float direction, float low, float high, vec2 span) {
    if (abs(direction) < 1e-10) {
        return origin < low || origin > high ? vec2(1.0, 0.0) : span;
    }
    vec2 cuts = (vec2(low, high) - origin) / direction;
    return vec2(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
float mediumDensity(vec2 world) {
    vec2 uv = (world - uniforms.u_mediumDomain.xy) / uniforms.u_mediumDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.u_mediumControls.y;
    ivec2 size = textureSize(u_density, 0);
    vec2 p = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
    ivec2 a = ivec2(floor(p));
    ivec2 b = min(a + 1, size - 1);
    vec2 f = fract(p);
    vec4 value = mix(mix(texelFetch(u_density, a, 0), texelFetch(u_density, ivec2(b.x, a.y), 0), f.x),
                     mix(texelFetch(u_density, ivec2(a.x, b.y), 0), texelFetch(u_density, b, 0), f.x), f.y);
    return clamp(value[int(uniforms.u_mediumControls.z)], 0.0, 65504.0);
}
vec3 mediumTransmit(vec2 origin, vec2 ray) {
    vec4 domain = uniforms.u_mediumDomain;
    vec2 span = mediumClipAxis(origin.x, ray.x, domain.x, domain.x + domain.z, vec2(0.0, 1.0));
    span = mediumClipAxis(origin.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) return vec3(1.0);
    int count = int(uniforms.u_mediumControls.x);
    float stepLength = length(ray) * (span.y - span.x) / float(count);
    float integral = 0.0;
    for (int i = 0; i < 64; i++) {
        if (i >= count) break;
        float t = mix(span.x, span.y, (float(i) + 0.5) / float(count));
        integral += mediumDensity(origin + ray * t) * stepLength;
    }
    vec3 depth = integral * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return exp(-min(depth, vec3(80.0)));
}
// Single scattering toward the viewer from a column of the local density, saturating at the albedo.
vec3 mediumScatterAt(vec2 world) {
    vec4 scattering = uniforms.u_mediumScattering;
    vec4 domain = uniforms.u_mediumDomain;
    if (scattering.w <= 0.0 || max(scattering.r, max(scattering.g, scattering.b)) <= 0.0) return vec3(0.0);
    if (any(lessThan(world, domain.xy)) || any(greaterThan(world, domain.xy + domain.zw))) return vec3(0.0);
    vec3 depth = mediumDensity(world) * scattering.w * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return scattering.rgb * (1.0 - exp(-min(depth, vec3(80.0))));
}
