// Rays start at the nearest emitter point: the center for a point light, the segment for a line.
fn mediumTransmission(input: VertexOutput, scatter: ptr<function, vec3<f32>>) -> vec3<f32> {
    let axis = input.surface.zw;
    let along = clamp(input.local.x, -input.half, input.half);
    let rel = input.local - vec2<f32>(along, 0.0);
    let ray = vec2<f32>(axis.x * rel.x - axis.y * rel.y, axis.y * rel.x + axis.x * rel.y) * input.surface.x;
    let origin = input.transmissionOrigin + axis * (along * input.surface.x);
    *scatter = mediumScatterAt(origin + ray);
    return mediumTransmit(origin, ray);
}
