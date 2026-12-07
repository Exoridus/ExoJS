// Width occupies the private native color word; exposing public colors disables
// this representation before the mesh renderer can consume authored colors.
float strokeWidth(vec4 encoded) {
    uvec4 bytes = uvec4(floor(encoded * 255.0 + 0.5));
    return uintBitsToFloat(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

void expandStroke(mat3 transform, vec2 center, vec2 halfDelta, vec4 encoded, uint role) {
    mat2 physical = mat2(transform[0].xy * u_viewport.zw * 0.5, transform[1].xy * u_viewport.zw * 0.5);
    float width = strokeWidth(encoded);
    float halfLength = length(halfDelta);
    vec2 tangent = halfLength > 0.0 ? halfDelta / halfLength : vec2(1.0, 0.0);
    vec2 along = physical * tangent;
    vec2 across = physical * vec2(-tangent.y, tangent.x);
    float halfWidth = abs(width) * 0.5;
    if (width < 0.0) {
        halfLength = length(physical * halfDelta) / uniforms.uStroke.x;
        along = normalize(along) * uniforms.uStroke.x;
        across = vec2(-along.y, along.x);
        halfWidth = max(abs(width), uniforms.uStroke.y) * 0.5;
    } else if (uniforms.uStroke.y > 0.0) {
        float factor = length(along);
        if (halfLength == 0.0) {
            float x = dot(physical[0], physical[0]);
            float y = dot(physical[1], physical[1]);
            float z = dot(physical[0], physical[1]);
            factor = sqrt(0.5 * (x + y + length(vec2(x - y, 2.0 * z))));
        }
        halfWidth = max(halfWidth, uniforms.uStroke.y * uniforms.uStroke.x * factor / (2.0 * abs(determinant(physical))));
    }
    float inverseArea = 2.0 / abs(along.x * across.y - along.y * across.x);
    vec2 padding = vec2(length(across), length(along)) * inverseArea;
    float bodyExtent = halfLength;
#if EXO_GPU_CAP == 2
    bodyExtent += halfWidth;
#endif
    vec2 extent = vec2(bodyExtent, halfWidth) + padding;
#if EXO_GPU_CAP == 1
    float roundExtent = halfWidth + max(padding.x, padding.y);
    extent = vec2(halfLength + roundExtent, roundExtent);
    bodyExtent = halfWidth;
#endif
    vec2 side = vec2((role & 1u) == 0u ? -1.0 : 1.0, (role & 2u) == 0u ? -1.0 : 1.0);
    vec2 offset = along * (side.x * extent.x) + across * (side.y * extent.y);
    gl_Position = vec4((transform * vec3(center, 1.0)).xy + offset * 2.0 / u_viewport.zw, 0.0, 1.0);
    v_pixelPosition = u_viewport.xy + (gl_Position.xy * 0.5 + 0.5) * u_viewport.zw;
    v_position = side * extent / vec2(bodyExtent, halfWidth);
    v_halfLength = halfLength / halfWidth;
    v_color = vec4(1.0);
}
