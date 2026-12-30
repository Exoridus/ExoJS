// The inverse, for an authored colour that must reach an sRGB-encoded
// attachment or a packed authored byte unchanged.
fn linearToSrgb(value: vec3<f32>) -> vec3<f32> {
    let clamped = max(value, vec3<f32>(0.0));
    let low = clamped * 12.92;
    let high = 1.055 * pow(clamped, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);

    return select(high, low, clamped <= vec3<f32>(0.0031308));
}
