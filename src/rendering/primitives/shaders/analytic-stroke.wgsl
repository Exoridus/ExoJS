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
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;
    output.position = vec4<f32>((u_mesh.projection * u_mesh.translation * vec3<f32>(input.position, 1.0)).xy, 0.0, 1.0);
    output.pixelPosition = u_mesh.viewport.xy + vec2<f32>(0.5 + 0.5 * output.position.x, 0.5 - 0.5 * output.position.y) * u_mesh.viewport.zw;
    output.localPosition = input.texcoord;
    output.color = input.color;
    output.halfLength = max(abs(input.texcoord.x) - abs(input.texcoord.y), 0.0);
    output.tint = u_mesh.tint;
    return output;
}
