fn strokeWidth(encoded: vec4<f32>) -> f32 {
    let bytes = vec4<u32>(floor(encoded * 255.0 + vec4<f32>(0.5)));
    return bitcast<f32>(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

fn expandStroke(transform: mat3x3<f32>, viewport: vec4<f32>, center: vec2<f32>, encodedAngles: vec2<f32>, encoded: vec4<f32>, role: u32) -> VertexOutput {
    let first = encodedAngles.x > 4.0;
    let last = encodedAngles.y > 4.0;
    let angles = encodedAngles - vec2<f32>(select(0.0, 8.0, first), select(0.0, 8.0, last));
    let previous = vec2<f32>(cos(angles.x), sin(angles.x));
    let next = vec2<f32>(cos(angles.y), sin(angles.y));
    let normalPrevious = vec2<f32>(-previous.y, previous.x);
    let normalNext = vec2<f32>(-next.y, next.x);
    let width = strokeWidth(encoded);
    let scale = length(transform[0].xy * viewport.zw * 0.5) / uniforms.uStroke.x;
    var halfWidth = max(width * 0.5, uniforms.uStroke.y / (2.0 * scale));
    if (width < 0.0) {
        halfWidth = max(abs(width), uniforms.uStroke.y) / (2.0 * scale);
    }
    let side = select(1.0, -1.0, (role & 1u) != 0u);
    var offset = normalNext * side;
    if (!first && !last) {
        let miter = (normalPrevious + normalNext) / (1.0 + dot(previous, next));
        let turn = previous.x * next.y - previous.y * next.x;
        let inner = side * turn > 0.0;
        if (inner || (uniforms.uStroke.w == 0.0 && length(miter) <= uniforms.uStroke.z)) {
            offset = miter * side;
        } else {
            offset = select(normalPrevious, normalNext, (role & 2u) != 0u) * side;
        }
    }
    if (gpuStrokeCap == 2u) {
        offset += next * select(select(0.0, -1.0, first), 1.0, last);
    }
    var output: VertexOutput;
    output.position = vec4<f32>((transform * vec3<f32>(center, 1.0)).xy + (transform * vec3<f32>(offset * halfWidth, 0.0)).xy, 0.0, 1.0);
    output.color = vec4<f32>(1.0);
    return output;
}
