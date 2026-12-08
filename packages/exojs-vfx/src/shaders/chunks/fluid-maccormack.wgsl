@group(1) @binding(17) var uScratch: texture_2d<f32>;
// The forward counterpart of trace(), with the same velocity cap and solid-wall stops.
fn traceForward(p: vec2<f32>) -> vec2<f32> {
    let v = velocity(p);
    let delta = uniforms.uStep.x*v*min(1.0,uniforms.uStep.z/max(length(v),0.000001));
    var result = p;
    for (var k = 1; k <= 4; k++) {
        let candidate = p+delta*(f32(k)*0.25);
        if (solid(vec2<i32>(floor((candidate-uniforms.uDomain.xy)/spacing()))).x > 0.5) { break; }
        result = candidate;
    }
    return result;
}
fn transportSource(c: vec2<i32>, scalars: bool) -> vec4<f32> {
    if (scalars) { return readCell(uScalars,c); }
    return readCell(uDye,c);
}
// uStep.y == 2 corrects the forward prediction held in uScratch; the prediction keeps the plain sample.
fn transport(value: vec4<f32>, c: vec2<i32>) -> vec4<f32> {
    if (uniforms.uStep.y != 2.0) { return value; }
    let p = point(c);
    let previous = trace(p);
    let scalars = i32(uniforms.uControl.x) == 7;
    let next = traceForward(p);
    // Near walls and obstacles the round trip is truncated and its error estimate is wrong;
    // there, keep the plain semi-Lagrangian sample, as unbounded corrections streak along walls.
    let base = vec2<i32>(floor((previous-uniforms.uDomain.xy)/spacing()-0.5));
    let ahead = vec2<i32>(floor((next-uniforms.uDomain.xy)/spacing()-0.5));
    var lo = vec4<f32>(1e30);
    var hi = vec4<f32>(-1e30);
    for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
        let n = base+vec2<i32>(i,j);
        if (solid(n).x > 0.5 || solid(ahead+vec2<i32>(i,j)).x > 0.5) { return value; }
        let s = transportSource(n,scalars);
        lo = min(lo,s);
        hi = max(hi,s);
    }}
    let forward = readCell(uScratch,c);
    // Clamp to the extrema of the backtrace donors, so no new extremum appears.
    return clamp(forward+0.5*(transportSource(c,scalars)-centered(uScratch,next)),lo,hi);
}
