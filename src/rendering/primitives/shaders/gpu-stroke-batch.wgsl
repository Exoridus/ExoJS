struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(1) texcoord: vec2<f32>,
    @location(2) color: vec4<f32>,
    @location(6) nodeIndex: u32,
    @builtin(vertex_index) vertexIndex: u32,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    let transform = exoInstanceTransform(input.nodeIndex);
    var output = expandStroke(exoUniforms.projection * exoUniforms.group * transform, exoUniforms.viewport, input.position, input.texcoord, input.color, input.vertexIndex % 4u);
    output.tint = exoInstanceTint(input.nodeIndex);
    return output;
}
