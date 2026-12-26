// A native block format with no alpha channel (BC1 RGB) is stored as RGBA where
// a backend requires it, so its sampled alpha is whatever the unused channel
// happens to hold. Force it to one before any association reads it. This is not
// punchthrough BC1, whose alpha is real data and is associated like any other
// straight source, so the two resolve to mutually exclusive flags: an opaque
// source resolves `premultiplySample` false and is never associated.
fn forceOpaqueSampleAlpha(sampleColor: vec4<f32>, opaqueAlpha: bool) -> vec4<f32> {
    return select(sampleColor, vec4<f32>(sampleColor.rgb, 1.0), opaqueAlpha);
}
