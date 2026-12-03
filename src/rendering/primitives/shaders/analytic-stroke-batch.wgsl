struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(1) texcoord: vec2<f32>,
    @location(2) color: vec4<f32>,
    @location(6) nodeIndex: u32,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    output.position = vec4<f32>(exoInstanceClipPosition(input.position, input.nodeIndex), 0.0, 1.0);
    output.pixelPosition = exoUniforms.viewport.xy + vec2<f32>(0.5 + 0.5 * output.position.x, 0.5 - 0.5 * output.position.y) * exoUniforms.viewport.zw;
    output.localPosition = input.texcoord;
    output.color = input.color;
    output.halfLength = max(abs(input.texcoord.x) - abs(input.texcoord.y), 0.0);
    output.tint = exoInstanceTint(input.nodeIndex);
    return output;
}
