// A native block format with no alpha channel is stored as RGBA where a backend
// requires it; force the sampled alpha to one before any association reads it.
// Mutually exclusive with `premultiplySample`, and not punchthrough BC1, whose
// alpha is real data.
highp vec4 forceOpaqueSampleAlpha(highp vec4 sampleColor, bool opaqueAlpha) {
    return opaqueAlpha ? vec4(sampleColor.rgb, 1.0) : sampleColor;
}
