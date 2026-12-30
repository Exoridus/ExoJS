// See `field-integral.frag`.
fn fieldClipAxis(origin: f32, direction: f32, low: f32, high: f32, span: vec2<f32>) -> vec2<f32> {
    if (abs(direction) < 1e-10) {
        if (origin < low || origin > high) { return vec2<f32>(1.0, 0.0); }
        return span;
    }
    let cuts = (vec2<f32>(low, high) - origin) / direction;
    return vec2<f32>(max(span.x, min(cuts.x, cuts.y)), min(span.y, max(cuts.x, cuts.y)));
}
fn fieldSample(field: texture_2d<f32>, domain: vec4<f32>, controls: vec4<f32>, world: vec2<f32>) -> vec4<f32> {
    var uv = (world - domain.xy) / domain.zw;
    uv.y = 0.5 + (uv.y - 0.5) * controls.y;
    let size = vec2<i32>(textureDimensions(field));
    let p = clamp(uv * vec2<f32>(size) - 0.5, vec2<f32>(0.0), vec2<f32>(size - 1));
    let a = vec2<i32>(floor(p));
    let b = min(a + 1, size - 1);
    let f = fract(p);
    let value = mix(mix(textureLoad(field, a, 0), textureLoad(field, vec2<i32>(b.x, a.y), 0), f.x),
                    mix(textureLoad(field, vec2<i32>(a.x, b.y), 0), textureLoad(field, b, 0), f.x), f.y);
    return value;
}
fn fieldAt(field: texture_2d<f32>, domain: vec4<f32>, controls: vec4<f32>, world: vec2<f32>) -> f32 {
    return clamp(fieldSample(field, domain, controls, world)[i32(controls.z)] - controls.w, 0.0, 65504.0);
}
fn fieldIntegral(field: texture_2d<f32>, domain: vec4<f32>, controls: vec4<f32>, a: vec2<f32>, b: vec2<f32>) -> vec4<f32> {
    let ray = b - a;
    var span = fieldClipAxis(a.x, ray.x, domain.x, domain.x + domain.z, vec2<f32>(0.0, 1.0));
    span = fieldClipAxis(a.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) { return vec4<f32>(0.0); }
    let inside = length(ray) * (span.y - span.x);
    let texel = domain.zw / vec2<f32>(textureDimensions(field));
    let count = clamp(i32(ceil(inside / min(texel.x, texel.y))), 1, i32(controls.x));
    var total = 0.0;
    for (var i = 0; i < 64; i++) {
        if (i >= count) { break; }
        total += fieldAt(field, domain, controls, a + ray * mix(span.x, span.y, (f32(i) + 0.5) / f32(count)));
    }
    return vec4<f32>(total * inside / f32(count), inside, length(ray) * span);
}
