@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct TransitionUniforms {
    control: vec4<f32>,
    viewport: vec4<f32>,
    cover: vec4<f32>,
    edge: vec4<f32>,
};
@group(1) @binding(0) var<uniform> transition: TransitionUniforms;
fn hash21(position: vec2<f32>) -> f32 {
    var p = fract(position * vec2<f32>(123.34, 456.21) + vec2<f32>(transition.control.w, transition.viewport.z) * 0.00031);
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
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let presence = transition.control.y;
    if (presence <= 0.0) { return transition.cover; }
    if (presence >= 1.0) { return textureSampleLevel(uTexture, uSampler, vUv, 0.0); }
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let pixel = uv * transition.viewport.xy;
    let centered = (uv - 0.5) * transition.viewport.xy / min(transition.viewport.x, transition.viewport.y);
    var threshold: f32;
    var edgeWidth = 0.025;
    var sampledUv = vUv;
    if (transition.control.x < 0.5) {
        let p = pixel / (transition.control.z * 4.0);
        threshold = noise(p) * 0.65 + noise(p * 2.13) * 0.25 + noise(p * 4.39) * 0.1;
    } else if (transition.control.x < 1.5) {
        threshold = hash21(floor(pixel / transition.control.z));
        edgeWidth = 0.012;
    } else if (transition.control.x < 2.5) {
        let angle = atan2(centered.y, centered.x);
        let star = 0.66 + 0.34 * cos(angle * 5.0 - 1.570796327);
        let corner = length(transition.viewport.xy / min(transition.viewport.x, transition.viewport.y) * 0.5);
        threshold = length(centered) / (star * corner * 3.2);
        edgeWidth = max(0.001, 1.5 / min(transition.viewport.x, transition.viewport.y));
    } else {
        let radius = length(centered);
        let corner = length(transition.viewport.xy / min(transition.viewport.x, transition.viewport.y) * 0.5);
        threshold = radius / (corner * 1.05);
        edgeWidth = max(0.003, 2.0 / min(transition.viewport.x, transition.viewport.y));
        let band = exp(-abs(threshold - presence) * 45.0);
        var offset = centered * (0.055 * band * sin(presence * 12.0));
        offset.y *= uOrientation;
        sampledUv = clamp(vUv + offset, vec2<f32>(0.0), vec2<f32>(1.0));
    }
    let visible = 1.0 - smoothstep(presence - edgeWidth, presence + edgeWidth, threshold);
    let source = textureSampleLevel(uTexture, uSampler, sampledUv, 0.0);
    var result = mix(transition.cover, source, visible);
    let edge = (1.0 - smoothstep(0.0, edgeWidth * 2.0, abs(threshold - presence))) *
        smoothstep(0.0, 0.06, presence) * smoothstep(0.0, 0.06, 1.0 - presence);
    if (transition.control.x < 0.5 || transition.control.x > 2.5) {
        result = vec4<f32>(result.rgb + transition.edge.rgb * edge * 1.8, result.a);
    }
    return result;
}
