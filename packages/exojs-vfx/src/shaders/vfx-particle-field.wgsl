struct Parameters {
    domain: vec4<f32>,
    linear: vec4<f32>,
    translation: vec4<f32>,
    rates: vec4<f32>,
};
@group(0) @binding(0) var<uniform> parameters: Parameters;
@group(0) @binding(1) var<storage, read> arena: array<u32>;
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) radial: vec2<f32>,
    @location(1) @interpolate(flat) increment: vec4<f32>,
};
@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @location(0) position: vec2<f32>) -> VertexOutput {
    let corners = array<vec2<f32>, 4>(vec2<f32>(-1, -1), vec2<f32>(1, -1), vec2<f32>(1, 1), vec2<f32>(-1, 1));
    let radial = corners[vertex];
    let linear = parameters.linear;
    let world = vec2<f32>(linear.x * position.x + linear.z * position.y, linear.y * position.x + linear.w * position.y) + parameters.translation.xy;
    // Clip the kernel rectangle in domain space before division. Besides ordinary culling,
    // this keeps UVs finite when a valid field has extremely small positive float32 extents.
    let clipped = clamp(world + radial * parameters.domain.z, vec2<f32>(0), parameters.domain.xy);
    let uv = clipped / parameters.domain.xy;
    let peak = max(max(abs(parameters.rates.x), abs(parameters.rates.y)), max(abs(parameters.rates.z), abs(parameters.rates.w)));
    let gain = min(1.0, 4096.0 / max(1.0, f32(arena[u32(parameters.translation.z)]) * peak * parameters.domain.w));
    var output: VertexOutput;
    output.position = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
    output.radial = (clipped - world) / parameters.domain.z;
    output.increment = parameters.rates * parameters.domain.w * gain;
    return output;
}
@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let falloff = max(0.0, 1.0 - dot(input.radial, input.radial));
    return input.increment * falloff * falloff;
}
