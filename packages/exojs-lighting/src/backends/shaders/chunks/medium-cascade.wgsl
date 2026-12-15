var<private> mediumPass = vec3<f32>(1.0);
var<private> mediumMean = vec3<f32>(1.0);
fn mediumTo(t: f32) -> vec3<f32> {
    return exp(-mediumRate * clamp(t - mediumSpan.x, 0.0, mediumSpan.y - mediumSpan.x));
}
fn traceMedium(a: vec2<f32>, b: vec2<f32>) -> Transfer {
    var depth = mediumDepth(a, b);
    let walked = traceSegment(a, b);
    if (walked.transmittance <= 0.0) { depth = mediumDepth(a, walked.surface); }
    mediumPass = exp(-depth);
    mediumMean = select(vec3<f32>(1.0), (1.0 - mediumPass) / max(depth, vec3<f32>(1e-4)), depth > vec3<f32>(1e-4));
    return walked;
}
