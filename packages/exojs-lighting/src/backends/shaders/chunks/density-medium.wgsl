@group(2) @binding(9) var u_density: texture_2d<f32>;
@group(2) @binding(10) var u_densitySampler: sampler;

// Bounded midpoint optical-depth integration with manual bilinear texel reconstruction.
fn mediumClipAxis(origin: f32, direction: f32, low: f32, high: f32, span: vec2<f32>) -> vec2<f32> {
    if (abs(direction) < 1e-10) {
        if (origin < low || origin > high) { return vec2<f32>(1.0, 0.0); }
        return span;
    }
    let cuts = (vec2<f32>(low, high) - origin) / direction;
    return vec2<f32>(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
fn mediumDensity(world: vec2<f32>) -> f32 {
    var uv = (world - uniforms.u_mediumDomain.xy) / uniforms.u_mediumDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.u_mediumControls.y;
    let size = vec2<i32>(textureDimensions(u_density));
    let p = clamp(uv * vec2<f32>(size) - 0.5, vec2<f32>(0.0), vec2<f32>(size - 1));
    let a = vec2<i32>(floor(p));
    let b = min(a + 1, size - 1);
    let f = fract(p);
    let value = mix(mix(textureLoad(u_density, a, 0), textureLoad(u_density, vec2<i32>(b.x, a.y), 0), f.x),
                    mix(textureLoad(u_density, vec2<i32>(a.x, b.y), 0), textureLoad(u_density, b, 0), f.x), f.y);
    return clamp(value[i32(uniforms.u_mediumControls.z)], 0.0, 65504.0);
}
fn mediumTransmit(origin: vec2<f32>, ray: vec2<f32>) -> vec3<f32> {
    let domain = uniforms.u_mediumDomain;
    var span = mediumClipAxis(origin.x, ray.x, domain.x, domain.x + domain.z, vec2<f32>(0.0, 1.0));
    span = mediumClipAxis(origin.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) { return vec3<f32>(1.0); }
    let count = i32(uniforms.u_mediumControls.x);
    let stepLength = length(ray) * (span.y - span.x) / f32(count);
    var integral = 0.0;
    for (var i = 0; i < 64; i++) {
        if (i >= count) { break; }
        let t = mix(span.x, span.y, (f32(i) + 0.5) / f32(count));
        integral += mediumDensity(origin + ray * t) * stepLength;
    }
    let depth = integral * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return exp(-min(depth, vec3<f32>(80.0)));
}
// Single scattering toward the viewer from a column of the local density, saturating at the albedo.
fn mediumScatterAt(world: vec2<f32>) -> vec3<f32> {
    let scattering = uniforms.u_mediumScattering;
    let domain = uniforms.u_mediumDomain;
    if (scattering.w <= 0.0 || max(scattering.r, max(scattering.g, scattering.b)) <= 0.0) { return vec3<f32>(0.0); }
    if (any(world < domain.xy) || any(world > domain.xy + domain.zw)) { return vec3<f32>(0.0); }
    let depth = mediumDensity(world) * scattering.w * uniforms.u_mediumExtinction.w * uniforms.u_mediumExtinction.rgb;
    return scattering.rgb * (1.0 - exp(-min(depth, vec3<f32>(80.0))));
}
