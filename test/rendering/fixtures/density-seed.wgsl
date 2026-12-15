@group(0) @binding(3) var<uniform> uOrientation: f32;
@group(1) @binding(0) var<uniform> density: vec4<f32>;
@fragment fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let top = 0.5 + (uv.y - 0.5) * uOrientation;
    return vec4<f32>(density.x + top * density.y, 0.0, 0.0, 1.0);
}
