uniform highp sampler2D u_density;

// The integral is over the portion inside the world domain. `mediumRate` and `mediumSpan` keep
// the last stretch's mean extinction per unit length and where it lies inside the domain.
vec3 mediumRate = vec3(0.0);
vec2 mediumSpan = vec2(0.0);
vec3 mediumDepth(vec2 a, vec2 b) {
    vec4 field = fieldIntegral(u_density, uniforms.u_mediumDomain, uniforms.u_mediumControls, a, b);
    vec3 depth = min(field.x * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb, vec3(80.0));
    mediumSpan = field.zw;
    mediumRate = field.y > 0.0 ? depth / field.y : vec3(0.0);
    return depth;
}
vec3 mediumTransmit(vec2 origin, vec2 ray) {
    return exp(-mediumDepth(origin, origin + ray));
}
// Single scattering toward the viewer from a column of the local density, saturating at the albedo.
vec3 mediumScatterAt(vec2 world) {
    vec4 scattering = uniforms.u_mediumScattering;
    vec4 domain = uniforms.u_mediumDomain;
    if (scattering.w <= 0.0 || max(scattering.r, max(scattering.g, scattering.b)) <= 0.0) return vec3(0.0);
    if (any(lessThan(world, domain.xy)) || any(greaterThan(world, domain.xy + domain.zw))) return vec3(0.0);
    vec3 depth = fieldAt(u_density, domain, uniforms.u_mediumControls, world) * scattering.w * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return scattering.rgb * (1.0 - exp(-min(depth, vec3(80.0))));
}
