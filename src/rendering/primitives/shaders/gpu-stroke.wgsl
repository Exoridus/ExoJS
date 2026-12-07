struct MeshUniforms {
    projection: mat3x3<f32>,
    translation: mat3x3<f32>,
    tint: vec4<f32>,
    viewport: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u_mesh: MeshUniforms;

struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(1) texcoord: vec2<f32>,
    @location(2) color: vec4<f32>,
    @builtin(vertex_index) vertexIndex: u32,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output = expandStroke(u_mesh.projection * u_mesh.translation, u_mesh.viewport, input.position, input.texcoord, input.color, input.vertexIndex % 4u);
    output.tint = u_mesh.tint;
    return output;
}
