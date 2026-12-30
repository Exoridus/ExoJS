// The single point where a sampled colour's alpha association is applied. See
// the WGSL twin for the contract: the flag is resolved by the engine per
// sampled source, never inferred from the backend or the texture class.
highp vec4 associateSampledColor(highp vec4 sampleColor, bool premultiplySample) {
    return premultiplySample ? vec4(sampleColor.rgb * sampleColor.a, sampleColor.a) : sampleColor;
}
