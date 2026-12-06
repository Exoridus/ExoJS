float strokeWidth(vec4 encoded) {
    uvec4 bytes = uvec4(floor(encoded * 255.0 + 0.5));
    return uintBitsToFloat(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

void expandStroke(mat3 transform, vec2 center, vec2 angles, vec4 encoded, uint role) {
    bool first = angles.x > 4.0;
    bool last = angles.y > 4.0;
    angles -= vec2(first ? 8.0 : 0.0, last ? 8.0 : 0.0);
    vec2 previous = vec2(cos(angles.x), sin(angles.x));
    vec2 next = vec2(cos(angles.y), sin(angles.y));
    vec2 normalPrevious = vec2(-previous.y, previous.x);
    vec2 normalNext = vec2(-next.y, next.x);
    float width = strokeWidth(encoded);
    float scale = length(transform[0].xy * u_viewport.zw * 0.5) / uniforms.uStroke.x;
    float halfWidth = width < 0.0 ? max(abs(width), uniforms.uStroke.y) / (2.0 * scale) : max(width * 0.5, uniforms.uStroke.y / (2.0 * scale));
    float side = (role & 1u) == 0u ? 1.0 : -1.0;
    vec2 offset = normalNext * side;
    if (!first && !last) {
        vec2 miter = (normalPrevious + normalNext) / (1.0 + dot(previous, next));
        float turn = previous.x * next.y - previous.y * next.x;
        bool inner = side * turn > 0.0;
        if (inner || (uniforms.uStroke.w == 0.0 && length(miter) <= uniforms.uStroke.z)) {
            offset = miter * side;
        } else {
            offset = ((role & 2u) == 0u ? normalPrevious : normalNext) * side;
        }
    }
#if EXO_GPU_CAP == 2
    offset += next * (last ? 1.0 : first ? -1.0 : 0.0);
#endif
    // Eligibility proves similarity and that this fixed strip cannot fold or overlap.
    gl_Position = vec4((transform * vec3(center, 1.0)).xy + (transform * vec3(offset * halfWidth, 0.0)).xy, 0.0, 1.0);
    v_color = vec4(1.0);
    v_position = vec2(0.0);
    v_pixelPosition = vec2(0.0);
    v_halfLength = 0.0;
}
