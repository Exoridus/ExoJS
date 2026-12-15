@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct DisplayUniforms {
    style: vec4<f32>,
    domain: vec4<f32>,
    color: vec4<f32>,
    light: vec4<f32>,
    clock: vec4<f32>,
};
@group(1) @binding(0) var<uniform> display: DisplayUniforms;
@group(1) @binding(1) var uDye: texture_2d<f32>;
@group(1) @binding(2) var uDyeSampler: sampler;
@group(1) @binding(3) var uVelocity: texture_2d<f32>;
@group(1) @binding(4) var uVelocitySampler: sampler;

fn field(source: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
    let size = vec2<i32>(textureDimensions(source));
    let p = clamp(uv * vec2<f32>(size) - 0.5, vec2<f32>(0.0), vec2<f32>(size - 1));
    let a = vec2<i32>(floor(p));
    let b = min(a + 1, size - 1);
    let t = fract(p);
    return mix(mix(textureLoad(source, a, 0), textureLoad(source, vec2<i32>(b.x, a.y), 0), t.x),
               mix(textureLoad(source, vec2<i32>(a.x, b.y), 0), textureLoad(source, b, 0), t.x), t.y);
}

fn hash21(position: vec2<f32>) -> f32 {
    var p = fract(position * vec2<f32>(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

fn noise(p: vec2<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), f.x),
               mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0)), f.x), f.y);
}

fn thermal(heat: f32) -> vec3<f32> {
    let coal = vec3<f32>(0.52, 0.012, 0.001);
    let orange = vec3<f32>(1.0, 0.19, 0.008);
    let gold = vec3<f32>(1.0, 0.68, 0.12);
    let white = vec3<f32>(1.0, 0.92, 0.66);
    var c = mix(coal, orange, smoothstep(0.08, 0.6, heat));
    c = mix(c, gold, smoothstep(0.55, 1.3, heat));
    return mix(c, white, smoothstep(1.2, 2.7, heat));
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let sampleValue = field(uTexture, vUv);
    var density = max(0.0, sampleValue.r);
    let heat = max(0.0, sampleValue.g);
    let velocity = field(uVelocity, vUv).rg;
    let domainUv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let p = domainUv * display.domain.zw;
    var grain = noise(p * 0.051 + vec2<f32>(-display.clock.x * 0.15, display.clock.x * 1.1));
    grain = grain * 0.65 + noise(p * 0.109 - velocity * 0.004) * 0.35;
    density *= mix(1.0, 0.55 + 0.9 * grain, display.style.w);
    var alpha = 1.0 - exp(-density * min(display.style.y, 100.0));
    var lightStep = display.light.xy / max(length(display.light.xy), 0.000001) * 11.0 / display.domain.zw;
    lightStep.y *= uOrientation;
    var shadow = 0.0;
    for (var i = 1; i <= 4; i++) {
        shadow += max(0.0, field(uTexture, vUv + lightStep * f32(i)).r - density * 0.15);
    }
    let illumination = display.light.z + (1.0 - display.light.z) * exp(-shadow * 0.24 * display.light.w);
    let dye = max(vec3<f32>(0.0), field(uDye, vUv).rgb) / max(sampleValue.r, 0.0001);
    let base = display.color.rgb * mix(vec3<f32>(1.0), clamp(dye, vec3<f32>(0.0), vec3<f32>(2.0)), 0.55);
    var color = base * illumination * alpha;
    if (display.style.x > 0.5 && display.style.x < 1.5) {
        let flame = smoothstep(0.38, 1.1, heat) * (1.0 - exp(-density * 2.5));
        color += thermal(heat) * flame * min(display.style.z, 64.0) * (0.25 + min(heat, 4.0) * 0.55);
    } else if (display.style.x > 1.5 && display.style.x < 2.5) {
        color = mix(base * 0.36, base * 1.45, illumination) * alpha;
    } else if (display.style.x > 2.5 && display.style.x < 3.5) {
        color = vec3<f32>(1.0 - exp(-max(0.0, sampleValue.r)));
        alpha = 1.0;
    } else if (display.style.x > 3.5 && display.style.x < 4.5) {
        color = thermal(heat) * (1.0 - exp(-heat));
        alpha = 1.0;
    } else if (display.style.x > 4.5) {
        color = vec3<f32>(vec2<f32>(0.5) + velocity * 0.003, 0.5);
        alpha = 1.0;
    }
    return vec4<f32>(color, alpha);
}
