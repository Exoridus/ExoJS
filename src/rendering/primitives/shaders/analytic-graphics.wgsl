struct MeshUniforms {
    projection: mat3x3<f32>,
    translation: mat3x3<f32>,
    tint: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u_mesh: MeshUniforms;

struct VertexInput {
    @location(0) position: vec2<f32>,
    @location(1) texcoord: vec2<f32>,
    @location(2) color: vec4<f32>,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    output.position = vec4<f32>((u_mesh.projection * u_mesh.translation * vec3<f32>(input.position, 1.0)).xy, 0.0, 1.0);
    output.localPosition = input.texcoord;
    output.color = input.color;
    output.tint = u_mesh.tint;
    return output;
}
