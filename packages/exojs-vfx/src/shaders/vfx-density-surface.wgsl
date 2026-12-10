@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
struct SurfaceUniforms {
    settings: vec4<f32>,
    color: vec4<f32>,
};
@group(1) @binding(0) var<uniform> surface: SurfaceUniforms;

fn density(uv: vec2<f32>) -> f32 {
    let size = vec2<i32>(textureDimensions(uTexture));
    let p = clamp(uv * vec2<f32>(size) - 0.5, vec2<f32>(0.0), vec2<f32>(size - 1));
    let a = vec2<i32>(floor(p));
    let b = min(a + 1, size - 1);
    let t = fract(p);
    return max(0.0, mix(mix(textureLoad(uTexture, a, 0).r, textureLoad(uTexture, vec2<i32>(b.x, a.y), 0).r, t.x),
                       mix(textureLoad(uTexture, vec2<i32>(a.x, b.y), 0).r, textureLoad(uTexture, b, 0).r, t.x), t.y));
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let stepUv = 1.0 / vec2<f32>(textureDimensions(uTexture));
    let value = density(vUv);
    let antialias = max(fwidth(value), surface.settings.x * 0.001);
    let alpha = smoothstep(surface.settings.x - antialias, surface.settings.x + antialias, value) * surface.settings.y;
    var slope = vec2<f32>(density(vUv + vec2<f32>(stepUv.x, 0.0)) - density(vUv - vec2<f32>(stepUv.x, 0.0)),
                          density(vUv + vec2<f32>(0.0, stepUv.y)) - density(vUv - vec2<f32>(0.0, stepUv.y))) / max(surface.settings.x, 0.0001);
    slope.y *= uOrientation;
    let normal = normalize(vec3<f32>(-slope * 4.0, 1.0));
    let light = normalize(vec3<f32>(-0.5, -0.7, 0.6));
    let diffuse = 0.3 + 0.7 * max(0.0, dot(normal, light));
    let highlight = pow(max(0.0, dot(normal, normalize(light + vec3<f32>(0.0, 0.0, 1.0)))), 40.0);
    let color = surface.color.rgb * (diffuse + surface.settings.z) + vec3<f32>(highlight * 1.6);
    return vec4<f32>(min(color * alpha, vec3<f32>(16000.0)), alpha);
}
