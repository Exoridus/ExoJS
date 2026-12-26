#include "exo/insideUv"
#include "exo/random"
@group(0) @binding(0) var<uniform> uResolution: vec2<f32>;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;

fn sampleInside(uv: vec2<f32>) -> vec4<f32> {
    let inside = exo_insideUv(uv);
    return textureSampleLevel(uTexture, uSampler, uv, 0.0) * inside;
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    if (uniforms.uStrength == 0.0 && uniforms.uRgbSeparation == 0.0) {
        return textureSampleLevel(uTexture, uSampler, vUv, 0.0);
    }

    let centered = vUv * 2.0 - vec2<f32>(1.0);
    let uv = centered * (1.0 + dot(centered, centered) * 0.07 * uniforms.uStrength) * 0.5 + vec2<f32>(0.5);
    let base = sampleInside(uv);
    var channels = base;
    if (uniforms.uRgbSeparation != 0.0) {
        let red = sampleInside(uv + vec2f(uniforms.uRgbSeparation, 0.0));
        let blue = sampleInside(uv - vec2f(uniforms.uRgbSeparation, 0.0));
        channels = vec4f(red.r, base.g, blue.b, max(base.a, max(red.a, blue.a)));
    }
    let alpha = channels.a;
    let domainUv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let pixel = vec2<u32>(floor(domainUv * uResolution));
    let frame = u32(floor(uniforms.uTime * 45.0) % 65536.0);
    let noise = exo_random(pixel.x ^ exo_hash(pixel.y) ^ exo_hash(frame));
    let scan = 1.0 - 0.14 * uniforms.uStrength * (0.5 + 0.5 * sin(domainUv.y * 900.0));
    let grain = (noise - 0.5) * 0.12 * uniforms.uStrength;
    let vignette = 1.0 - smoothstep(0.42, 0.8, length(domainUv - vec2<f32>(0.5))) * 0.65 * uniforms.uStrength;
    // Each channel is already premultiplied; the added grain must carry coverage too.
    let rgb = (channels.rgb * scan + vec3<f32>(grain * alpha)) * vignette;
    return vec4<f32>(max(vec3<f32>(0.0), rgb), alpha);
}
