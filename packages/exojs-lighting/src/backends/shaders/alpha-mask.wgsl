struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(6) nodeIndex: u32,
    @location(7) frame: vec4<f32>,
    @location(8) threshold: f32,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) @interpolate(flat) threshold: f32,
};

@group(2) @binding(1) var uAlbedo: texture_2d<f32>;
@group(2) @binding(2) var uAlbedoSampler: sampler;

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;

    output.position = vec4<f32>(exoInstanceClipPosition(input.position, input.nodeIndex), 0.0, 1.0);
    let local = vec2<f32>(input.position.x, select(input.position.y, 1.0 - input.position.y, uniforms.uFlipY > 0.5));
    output.uv = input.frame.xy + local * input.frame.zw;
    output.threshold = input.threshold;

    return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let blocked = select(0.0, 1.0, textureSample(uAlbedo, uAlbedoSampler, input.uv).a >= input.threshold);

    return vec4<f32>(vec3<f32>(blocked), blocked);
}
