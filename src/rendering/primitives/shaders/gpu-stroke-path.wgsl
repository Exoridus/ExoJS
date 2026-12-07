fn strokeWidth(encoded: vec4<f32>) -> f32 {
    let bytes = vec4<u32>(floor(encoded * 255.0 + vec4<f32>(0.5)));
    return bitcast<f32>(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

fn expandStroke(transform: mat3x3<f32>, viewport: vec4<f32>, center: vec2<f32>, unitOffset: vec2<f32>, encoded: vec4<f32>, role: u32) -> VertexOutput {
    let width = strokeWidth(encoded);
    let scale = length(transform[0].xy * viewport.zw * 0.5) / uniforms.uStroke.x;
    var halfWidth = max(width * 0.5, uniforms.uStroke.y / (2.0 * scale));
    if (width < 0.0) {
        halfWidth = max(abs(width), uniforms.uStroke.y) / (2.0 * scale);
    }
    var output: VertexOutput;
    output.position = vec4<f32>((transform * vec3<f32>(center, 1.0)).xy + (transform * vec3<f32>(unitOffset * halfWidth, 0.0)).xy, 0.0, 1.0);
    output.color = vec4<f32>(1.0);
    return output;
}
