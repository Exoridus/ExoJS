@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    return clamp(textureSample(uTexture, uSampler, vUv), vec4<f32>(-16000.0), vec4<f32>(16000.0));
}
