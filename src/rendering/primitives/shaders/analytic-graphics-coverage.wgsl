struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) localPosition: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) tint: vec4<f32>,
};

// Return the level-set value followed by its gradient in coverage coordinates.
fn shapeDistance(position: vec2<f32>) -> vec3<f32> {
    let radius = length(position);
    return vec3<f32>(radius - 1.0, position / max(radius, 1e-12));
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    // Differentiate the cell's affine coordinate field before applying distance.
    let pixelDx = dpdx(input.localPosition);
    let pixelDy = dpdy(input.localPosition);
    let field = shapeDistance(input.localPosition);
    let gradient = vec2<f32>(dot(field.yz, pixelDx), dot(field.yz, pixelDy));
    let coverage = clamp(0.5 - field.x / max(length(gradient), 1e-12), 0.0, 1.0);
    let alpha = input.color.a * input.tint.a * coverage;
    let color = srgbToLinear(input.color.rgb) * srgbToLinear(input.tint.rgb);

    return vec4<f32>(color * alpha, alpha);
}
