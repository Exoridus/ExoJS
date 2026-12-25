// The host declares `uEmissionField` and its sampler after the walk textures, whose count it owns.

// See `emission-cascade.frag`.
fn fieldEmissionValue(world: vec2<f32>) -> vec3<f32> {
    let value = fieldSample(uEmissionField, uniforms.uEmissionDomain, uniforms.uEmissionControls, world);
    let channel = i32(uniforms.uEmissionControls.z);
    return clamp(select(vec3<f32>(value[min(channel, 3)]), value.rgb, channel > 3) - uniforms.uEmissionControls.w, vec3<f32>(0.0), vec3<f32>(65504.0));
}

// Emission met along the visible part of a stretch, as radiance; see `emission-cascade.frag`.
fn fieldEmissionAlong(rayStart: vec2<f32>, rayEnd: vec2<f32>) -> vec3<f32> {
    let domain = uniforms.uEmissionDomain;
    let ray = rayEnd - rayStart;
    var span = fieldClipAxis(rayStart.x, ray.x, domain.x, domain.x + domain.z, vec2<f32>(0.0, 1.0));
    span = fieldClipAxis(rayStart.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) { return vec3<f32>(0.0); }
    let inside = length(ray) * (span.y - span.x);
    let texel = domain.zw / vec2<f32>(textureDimensions(uEmissionField));
    let count = clamp(i32(ceil(inside / min(texel.x, texel.y))), 1, i32(uniforms.uEmissionControls.x));
    var total = vec3<f32>(0.0);
    for (var i = 0; i < 64; i++) {
        if (i >= count) { break; }
        total += fieldEmissionValue(rayStart + ray * mix(span.x, span.y, (f32(i) + 0.5) / f32(count)));
    }
    return uniforms.uEmissionColor.rgb * total * (inside / f32(count) * uniforms.uEmissionColor.w);
}
