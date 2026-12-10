struct Parameters {
    domain: vec4<f32>,
    linear: vec4<f32>,
    translation: vec4<f32>,
    rates: vec4<f32>,
    // x, y: half a field cell in kernel radii; z: velocity mode; w: stage filter, or -1 for every stage.
    mode: vec4<f32>,
};
@group(0) @binding(0) var<uniform> parameters: Parameters;
@group(0) @binding(1) var<storage, read> arena: array<u32>;
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) radial: vec2<f32>,
    @location(1) @interpolate(flat) increment: vec4<f32>,
};
@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @location(0) position: vec2<f32>, @location(1) motion: vec2<f32>, @location(2) stage: u32) -> VertexOutput {
    let corners = array<vec2<f32>, 4>(vec2<f32>(-1, -1), vec2<f32>(1, -1), vec2<f32>(1, 1), vec2<f32>(-1, 1));
    let radial = corners[vertex];
    let linear = parameters.linear;
    let world = vec2<f32>(linear.x * position.x + linear.z * position.y, linear.y * position.x + linear.w * position.y) + parameters.translation.xy;
    // Clip the kernel rectangle in domain space before division. Besides ordinary culling,
    // this keeps UVs finite when a valid field has extremely small positive float32 extents.
    let clipped = clamp(world + radial * parameters.domain.z, vec2<f32>(0), parameters.domain.xy);
    let uv = clipped / parameters.domain.xy;
    let count = f32(arena[u32(parameters.translation.z)]);
    var output: VertexOutput;
    output.position = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    output.radial = (clipped - world) / parameters.domain.z;
    if (parameters.mode.z > 0.5) {
        // Velocity is a local-space vector; the same linear map takes it to field space.
        let velocity = vec2<f32>(linear.x * motion.x + linear.z * motion.y, linear.y * motion.x + linear.w * motion.y);
        let peak = abs(parameters.rates.x) * parameters.domain.w * max(abs(velocity.x), abs(velocity.y));
        let gain = min(1.0, 4096.0 / max(1.0, count * peak));
        output.increment = vec4<f32>(velocity * parameters.rates.x * parameters.domain.w * gain, 0.0, 0.0);
    } else {
        let peak = max(max(abs(parameters.rates.x), abs(parameters.rates.y)), max(abs(parameters.rates.z), abs(parameters.rates.w)));
        let gain = min(1.0, 4096.0 / max(1.0, count * peak * parameters.domain.w));
        output.increment = parameters.rates * parameters.domain.w * gain;
    }
    if (parameters.mode.w >= 0.0 && f32(stage) != parameters.mode.w) {
        // Filtered stages collapse to a zero-area quad.
        output.position = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    }
    return output;
}
fn falloff(radial: vec2<f32>) -> f32 {
    let f = max(0.0, 1.0 - dot(radial, radial));
    return f * f;
}
@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    // A staggered field stores each component on its own face: x half a cell right, y half a cell down.
    let x = falloff(input.radial + vec2<f32>(parameters.mode.x, 0.0));
    let y = falloff(input.radial + vec2<f32>(0.0, parameters.mode.y));
    let center = falloff(input.radial);
    return input.increment * vec4<f32>(x, y, center, center);
}
