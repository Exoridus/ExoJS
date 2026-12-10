// The visible part of a walk: `mediumPass` reaches its near end from its far end, `mediumMean` is
// the mean transmittance of light collected uniformly along it. `mediumTo` attenuates a source met
// `t` along the walk by the mean extinction over the part inside the domain.
vec3 mediumPass = vec3(1.0);
vec3 mediumMean = vec3(1.0);
vec3 mediumTo(float t) {
    return exp(-mediumRate * clamp(t - mediumSpan.x, 0.0, mediumSpan.y - mediumSpan.x));
}
Transfer traceMedium(vec2 a, vec2 b) {
    vec3 depth = mediumDepth(a, b);
    Transfer walked = traceSegment(a, b);
    if (walked.transmittance <= 0.0) depth = mediumDepth(a, walked.surface);
    mediumPass = exp(-depth);
    mediumMean = mix(vec3(1.0), (1.0 - mediumPass) / max(depth, vec3(1e-4)), greaterThan(depth, vec3(1e-4)));
    return walked;
}
