@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct MetaballUniforms {
    domain: vec4<f32>,
    settings: vec4<f32>,
};
@group(1) @binding(0) var<uniform> metaball: MetaballUniforms;
@group(1) @binding(1) var uSources: texture_2d<f32>;
@group(1) @binding(2) var uSourcesSampler: sampler;

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let position = uv * metaball.domain.xy;
    var density = 0.0;
    for (var i = 0; i < 128; i++) {
        if (i >= i32(metaball.settings.x)) { break; }
        let source = textureLoad(uSources, vec2<i32>(i, 0), 0);
        if (source.w <= 0.0) { continue; }
        let delta = position - source.xy;
        let radiusSquared = source.z * source.z;
        density += source.w * radiusSquared / max(dot(delta, delta), radiusSquared * 0.04);
    }
    return vec4<f32>(min(density, 16000.0), 0.0, 0.0, 0.0);
}
