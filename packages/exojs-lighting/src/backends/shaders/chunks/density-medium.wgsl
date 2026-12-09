@group(2) @binding(9) var u_density: texture_2d<f32>;
@group(2) @binding(10) var u_densitySampler: sampler;

// See `density-medium.frag`.
var<private> mediumRate = vec3<f32>(0.0);
var<private> mediumSpan = vec2<f32>(0.0);
fn mediumDepth(a: vec2<f32>, b: vec2<f32>) -> vec3<f32> {
    let field = fieldIntegral(u_density, uniforms.u_mediumDomain, uniforms.u_mediumControls, a, b);
    let depth = min(field.x * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb, vec3<f32>(80.0));
    mediumSpan = field.zw;
    mediumRate = select(vec3<f32>(0.0), depth / field.y, field.y > 0.0);
    return depth;
}
fn mediumTransmit(origin: vec2<f32>, ray: vec2<f32>) -> vec3<f32> {
    return exp(-mediumDepth(origin, origin + ray));
}
// Single scattering toward the viewer from a column of the local density, saturating at the albedo.
fn mediumScatterAt(world: vec2<f32>) -> vec3<f32> {
    let scattering = uniforms.u_mediumScattering;
    let domain = uniforms.u_mediumDomain;
    if (scattering.w <= 0.0 || max(scattering.r, max(scattering.g, scattering.b)) <= 0.0) { return vec3<f32>(0.0); }
    if (any(world < domain.xy) || any(world > domain.xy + domain.zw)) { return vec3<f32>(0.0); }
    let depth = fieldAt(u_density, domain, uniforms.u_mediumControls, world) * scattering.w * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return scattering.rgb * (1.0 - exp(-min(depth, vec3<f32>(80.0))));
}
