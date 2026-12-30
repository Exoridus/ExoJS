// The sRGB electro-optical transfer function, for an authoring byte that
// reaches a linear pipeline without a hardware sRGB view decoding it. A sampleColor
// taken through an sRGB view is already linear: calling this on such a sampleColor
// decodes it twice, so the resolved storage format - not the shader - decides
// whether a transfer function runs at all.
fn srgbToLinear(value: vec3<f32>) -> vec3<f32> {
    // pow() is undefined for a negative base, and internal HDR work may hand
    // this a negative component.
    let clamped = max(value, vec3<f32>(0.0));
    let low = clamped / 12.92;
    let high = pow((clamped + vec3<f32>(0.055)) / 1.055, vec3<f32>(2.4));

    return select(high, low, clamped <= vec3<f32>(0.04045));
}
