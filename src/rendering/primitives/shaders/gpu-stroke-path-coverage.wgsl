struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) localPosition: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) tint: vec4<f32>,
    @location(3) @interpolate(flat) halfLength: f32,
    @location(4) pixelPosition: vec2<f32>,
};

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    return vec4<f32>(srgbToLinear(input.tint.rgb) * input.tint.a, input.tint.a);
}
