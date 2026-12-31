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
    @location(2) @interpolate(flat) frame: vec4<f32>,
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
    output.frame = input.frame;

    return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    // Keep each filter footprint inside the selected base-level frame.
    // Neighboring atlas pixels and generated mipmaps must not add blockers.
    let inset = min(vec2<f32>(0.5) / vec2<f32>(textureDimensions(uAlbedo, 0)), input.frame.zw * 0.5);
    let uv = clamp(input.uv, input.frame.xy + inset, input.frame.xy + input.frame.zw - inset);
    let blocked = select(0.0, 1.0, textureSampleLevel(uAlbedo, uAlbedoSampler, uv, 0.0).a >= input.threshold);

    return vec4<f32>(vec3<f32>(blocked), blocked);
}
