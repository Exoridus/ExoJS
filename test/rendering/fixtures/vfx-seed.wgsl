@group(0) @binding(3) var<uniform> uOrientation: f32;
@group(1) @binding(1) var uData: texture_2d<f32>;
@group(1) @binding(2) var uDataSampler: sampler;
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let extent = vec2<i32>(textureDimensions(uData));
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    return textureLoad(uData, clamp(vec2<i32>(uv * vec2<f32>(extent)), vec2<i32>(0), extent - 1), 0);
}
