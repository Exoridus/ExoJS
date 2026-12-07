float strokeWidth(vec4 encoded) {
    uvec4 bytes = uvec4(floor(encoded * 255.0 + 0.5));
    return uintBitsToFloat(bytes.x | (bytes.y << 8u) | (bytes.z << 16u) | (bytes.w << 24u));
}

void expandStroke(mat3 transform, vec2 center, vec2 unitOffset, vec4 encoded, uint role) {
    float width = strokeWidth(encoded);
    float scale = length(transform[0].xy * u_viewport.zw * 0.5) / uniforms.uStroke.x;
    float halfWidth = width < 0.0 ? max(abs(width), uniforms.uStroke.y) / (2.0 * scale) : max(width * 0.5, uniforms.uStroke.y / (2.0 * scale));
    // Eligibility proves similarity and that this fixed strip cannot fold or overlap.
    gl_Position = vec4((transform * vec3(center, 1.0)).xy + (transform * vec3(unitOffset * halfWidth, 0.0)).xy, 0.0, 1.0);
    v_color = vec4(1.0);
    v_position = vec2(0.0);
    v_pixelPosition = vec2(0.0);
    v_halfLength = 0.0;
}
