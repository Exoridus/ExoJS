// The host declares `uEmissionField` and its sampler after the walk textures, whose count it owns.

// Emission met along the visible part of a stretch, as radiance; see `emission-cascade.frag`.
fn fieldEmissionAlong(rayStart: vec2<f32>, rayEnd: vec2<f32>) -> vec3<f32> {
    return uniforms.uEmissionColor.rgb * (fieldIntegral(uEmissionField, uniforms.uEmissionDomain, uniforms.uEmissionControls, rayStart, rayEnd).x * uniforms.uEmissionColor.w);
}
