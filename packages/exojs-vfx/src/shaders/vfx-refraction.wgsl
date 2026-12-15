struct Settings {
    world0: vec4<f32>,
    world1: vec4<f32>,
    clip0: vec4<f32>,
    clip1: vec4<f32>,
    domain: vec4<f32>,
    viewport: vec4<f32>,
    options: vec4<f32>,
};
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
@group(1) @binding(0) var<uniform> uniforms: Settings;
@group(1) @binding(1) var uField: texture_2d<f32>;
@group(1) @binding(2) var uFieldSampler: sampler;

fn fieldValue(uv: vec2<f32>) -> vec4<f32> {
    if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return vec4<f32>(0.0); }
    let nativeUv = vec2<f32>(uv.x, 0.5 + (uv.y - 0.5) * uOrientation);
    let extent = vec2<i32>(textureDimensions(uField));
    let p = nativeUv * vec2<f32>(extent) - 0.5;
    let base = vec2<i32>(floor(p));
    let f = fract(p);
    let a = textureLoad(uField, clamp(base, vec2<i32>(0), extent - 1), 0);
    let b = textureLoad(uField, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), extent - 1), 0);
    let c = textureLoad(uField, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), extent - 1), 0);
    let d = textureLoad(uField, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn sceneColor(uv: vec2<f32>) -> vec4<f32> {
    let low = uniforms.viewport.xy;
    let high = low + uniforms.viewport.zw;
    if (uniforms.options.z < 0.5 && (any(uv < low) || any(uv > high))) { return vec4<f32>(0.0); }
    let extent = vec2<i32>(textureDimensions(uTexture));
    let halfTexel = min(0.5 / vec2<f32>(extent), uniforms.viewport.zw * 0.5);
    let topUv = clamp(uv, low + halfTexel, high - halfTexel);
    let nativeUv = vec2<f32>(topUv.x, 0.5 + (topUv.y - 0.5) * uOrientation);
    let p = nativeUv * vec2<f32>(extent) - 0.5;
    let base = vec2<i32>(floor(p));
    let f = fract(p);
    let a = textureLoad(uTexture, clamp(base, vec2<i32>(0), extent - 1), 0);
    let b = textureLoad(uTexture, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), extent - 1), 0);
    let c = textureLoad(uTexture, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), extent - 1), 0);
    let d = textureLoad(uTexture, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let viewportUv = (uv - uniforms.viewport.xy) / uniforms.viewport.zw;
    if (any(viewportUv < vec2<f32>(0.0)) || any(viewportUv > vec2<f32>(1.0))) {
        return textureSampleLevel(uTexture, uSampler, vUv, 0.0);
    }
    let clip = vec2<f32>(viewportUv.x * 2.0 - 1.0, 1.0 - viewportUv.y * 2.0);
    let world = vec2<f32>(dot(uniforms.world0.xy, clip) + uniforms.world0.z, dot(uniforms.world1.xy, clip) + uniforms.world1.z);
    let field = fieldValue((world - uniforms.domain.xy) / uniforms.domain.zw);
    let displacement = field.rg * uniforms.options.x;
    let offset = vec2<f32>(dot(uniforms.clip0.xy, displacement), -dot(uniforms.clip1.xy, displacement)) * 0.5 * uniforms.viewport.zw;
    let central = sceneColor(uv + offset);
    let separation = clamp(uniforms.options.y + field.b, 0.0, 0.5);
    if (separation <= 0.0 || central.a <= 0.000001) {
        return central;
    }
    let red = sceneColor(uv + offset * (1.0 + separation));
    let blue = sceneColor(uv + offset * (1.0 - separation));
    let straight = vec3<f32>(red.r / max(red.a, 0.000001), central.g / central.a, blue.b / max(blue.a, 0.000001));
    return vec4<f32>(straight * central.a, central.a);
}
