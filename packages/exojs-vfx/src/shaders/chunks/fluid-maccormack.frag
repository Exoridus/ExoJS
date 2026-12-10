uniform sampler2D uScratch;
// The forward counterpart of trace(), with the same velocity cap and solid-wall stops.
vec2 traceForward(vec2 p) {
    vec2 v = velocity(p);
    vec2 delta = uStep.x * v * min(1.0, uStep.z / max(length(v), 0.000001));
    vec2 result = p;
    for (int k = 1; k <= 4; k++) {
        vec2 candidate = p + delta * (float(k) * 0.25);
        if (solid(ivec2(floor((candidate-uDomain.xy)/spacing()))).x > 0.5) break;
        result = candidate;
    }
    return result;
}
// uStep.y == 2 corrects the forward prediction held in uScratch; the prediction keeps the plain sample.
vec4 transport(vec4 value, ivec2 c) {
    if (uStep.y != 2.0) return value;
    vec2 p = point(c);
    vec2 previous = trace(p);
    bool scalars = int(uControl.x) == 7;
    vec2 next = traceForward(p);
    // Near walls and obstacles the round trip is truncated and its error estimate is wrong;
    // there, keep the plain semi-Lagrangian sample, as unbounded corrections streak along walls.
    ivec2 base = ivec2(floor((previous - uDomain.xy) / spacing() - 0.5));
    ivec2 ahead = ivec2(floor((next - uDomain.xy) / spacing() - 0.5));
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
        ivec2 n = base + ivec2(i,j);
        if (solid(n).x > 0.5 || solid(ahead + ivec2(i,j)).x > 0.5) return value;
        vec4 s = scalars ? readCell(uScalars,n) : readCell(uDye,n);
        lo = min(lo,s);
        hi = max(hi,s);
    }
    vec4 forward = readCell(uScratch,c);
    // Clamp to the extrema of the backtrace donors, so no new extremum appears.
    return clamp(forward + 0.5*((scalars ? readCell(uScalars,c) : readCell(uDye,c)) - centered(uScratch,next)),lo,hi);
}
