fn strokeWidth(encoded: vec4<f32>) -> f32 {
    let bytes = vec4<u32>(floor(encoded * 255.0 + vec4<f32>(0.5)));
    return bitcast<f32>(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

fn expandStroke(transform: mat3x3<f32>, viewport: vec4<f32>, center: vec2<f32>, halfDelta: vec2<f32>, encoded: vec4<f32>, role: u32) -> VertexOutput {
    let physical = mat2x2<f32>(transform[0].xy * viewport.zw * 0.5, transform[1].xy * viewport.zw * 0.5);
    let width = strokeWidth(encoded);
    var halfLength = length(halfDelta);
    var tangent = vec2<f32>(1.0, 0.0);
    if (halfLength > 0.0) {
        tangent = halfDelta / halfLength;
    }
    var along = physical * tangent;
    var across = physical * vec2<f32>(-tangent.y, tangent.x);
    var halfWidth = abs(width) * 0.5;
    if (width < 0.0) {
        halfLength = length(physical * halfDelta) / uniforms.uStroke.x;
        along = normalize(along) * uniforms.uStroke.x;
        across = vec2<f32>(-along.y, along.x);
        halfWidth = max(abs(width), uniforms.uStroke.y) * 0.5;
    } else if (uniforms.uStroke.y > 0.0) {
        var factor = length(along);
        if (halfLength == 0.0) {
            let x = dot(physical[0], physical[0]);
            let y = dot(physical[1], physical[1]);
            let z = dot(physical[0], physical[1]);
            factor = sqrt(0.5 * (x + y + length(vec2<f32>(x - y, 2.0 * z))));
        }
        halfWidth = max(halfWidth, uniforms.uStroke.y * uniforms.uStroke.x * factor / (2.0 * abs(determinant(physical))));
    }
    let inverseArea = 2.0 / abs(along.x * across.y - along.y * across.x);
    let padding = vec2<f32>(length(across), length(along)) * inverseArea;
    var bodyExtent = halfLength;
    if (gpuStrokeCap == 2u) {
        bodyExtent += halfWidth;
    }
    var extent = vec2<f32>(bodyExtent, halfWidth) + padding;
    if (gpuStrokeCap == 1u) {
        let roundExtent = halfWidth + max(padding.x, padding.y);
        extent = vec2<f32>(halfLength + roundExtent, roundExtent);
        bodyExtent = halfWidth;
    }
    let side = vec2<f32>(select(-1.0, 1.0, (role & 1u) != 0u), select(-1.0, 1.0, (role & 2u) != 0u));
    let offset = along * (side.x * extent.x) + across * (side.y * extent.y);
    var output: VertexOutput;
    output.position = vec4<f32>((transform * vec3<f32>(center, 1.0)).xy + offset * 2.0 / viewport.zw, 0.0, 1.0);
    output.pixelPosition = viewport.xy + vec2<f32>(0.5 + 0.5 * output.position.x, 0.5 - 0.5 * output.position.y) * viewport.zw;
    output.localPosition = side * extent / vec2<f32>(bodyExtent, halfWidth);
    output.halfLength = halfLength / halfWidth;
    output.color = vec4<f32>(1.0);
    return output;
}
