// The single point where a sampled colour's alpha association is applied.
//
// `premultiplySample` is the engine's resolved answer for the sampled source:
// a straight source arrives unpremultiplied and is associated here, while an
// already-associated source, one normalized at upload, and numeric data are
// passed through untouched. It is never inferred from the backend, from the
// texture class, or from the sampled value itself.
fn associateSampledColor(sampleColor: vec4<f32>, premultiplySample: bool) -> vec4<f32> {
    return select(sampleColor, vec4<f32>(sampleColor.rgb * sampleColor.a, sampleColor.a), premultiplySample);
}
