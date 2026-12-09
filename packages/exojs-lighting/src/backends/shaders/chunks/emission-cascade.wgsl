@group(1) @binding(19) var uEmissionField: texture_2d<f32>;
@group(1) @binding(20) var uEmissionFieldSampler: sampler;

fn emissionFieldAt(world: vec2<f32>) -> f32 {
    var uv = (world - uniforms.uEmissionDomain.xy) / uniforms.uEmissionDomain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * uniforms.uEmissionControls.y;
    let size = vec2<i32>(textureDimensions(uEmissionField));
    let p = clamp(uv * vec2<f32>(size) - 0.5, vec2<f32>(0.0), vec2<f32>(size - 1));
    let a = vec2<i32>(floor(p));
    let b = min(a + 1, size - 1);
    let f = fract(p);
    let value = mix(mix(textureLoad(uEmissionField, a, 0), textureLoad(uEmissionField, vec2<i32>(b.x, a.y), 0), f.x),
                    mix(textureLoad(uEmissionField, vec2<i32>(a.x, b.y), 0), textureLoad(uEmissionField, b, 0), f.x), f.y);
    return clamp(value[i32(uniforms.uEmissionControls.z)] - uniforms.uEmissionControls.w, 0.0, 65504.0);
}
fn emissionClipAxis(origin: f32, direction: f32, low: f32, high: f32, span: vec2<f32>) -> vec2<f32> {
    if (abs(direction) < 1e-10) {
        if (origin < low || origin > high) { return vec2<f32>(1.0, 0.0); }
        return span;
    }
    let cuts = (vec2<f32>(low, high) - origin) / direction;
    return vec2<f32>(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
// Emission met along the visible part of a stretch, as radiance; see `emission-cascade.frag`.
fn fieldEmissionAlong(rayStart: vec2<f32>, rayEnd: vec2<f32>) -> vec3<f32> {
    let domain = uniforms.uEmissionDomain;
    let ray = rayEnd - rayStart;
    var span = emissionClipAxis(rayStart.x, ray.x, domain.x, domain.x + domain.z, vec2<f32>(0.0, 1.0));
    span = emissionClipAxis(rayStart.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) { return vec3<f32>(0.0); }
    let inside = length(ray) * (span.y - span.x);
    let texel = domain.zw / vec2<f32>(textureDimensions(uEmissionField));
    let count = clamp(i32(ceil(inside / min(texel.x, texel.y))), 1, i32(uniforms.uEmissionControls.x));
    var total = 0.0;
    for (var i = 0; i < 64; i++) {
        if (i >= count) { break; }
        total += emissionFieldAt(rayStart + ray * mix(span.x, span.y, (f32(i) + 0.5) / f32(count)));
    }
    return uniforms.uEmissionColor.rgb * (total * inside / f32(count) * uniforms.uEmissionColor.w);
}
