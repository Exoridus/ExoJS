// Rays start at the nearest emitter point: the center for a point light, the segment for a line.
vec3 mediumTransmission(out vec3 scatter) {
    vec2 axis = v_surface.zw;
    float along = clamp(v_local.x, -v_half, v_half);
    vec2 rel = v_local - vec2(along, 0.0);
    vec2 ray = vec2(axis.x * rel.x - axis.y * rel.y, axis.y * rel.x + axis.x * rel.y) * v_surface.x;
    vec2 origin = v_transmissionOrigin + axis * (along * v_surface.x);
    scatter = mediumScatterAt(origin + ray);
    return mediumTransmit(origin, ray);
}
