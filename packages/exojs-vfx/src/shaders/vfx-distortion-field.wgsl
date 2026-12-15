struct Settings {
    domain: vec4<f32>,
    mapDomain: vec4<f32>,
    settings: vec4<f32>,
    mapSettings: vec4<f32>,
};
@group(0) @binding(3) var<uniform> uOrientation: f32;
@group(1) @binding(0) var<uniform> uniforms: Settings;
@group(1) @binding(1) var uSources: texture_2d<f32>;
@group(1) @binding(2) var uSourcesSampler: sampler;
@group(1) @binding(3) var uMap: texture_2d<f32>;
@group(1) @binding(4) var uMapSampler: sampler;

fn mapValue(uv: vec2<f32>) -> vec4<f32> {
    let nativeUv = vec2<f32>(uv.x, 0.5 + (uv.y - 0.5) * uOrientation);
    let extent = vec2<i32>(textureDimensions(uMap));
    let p = nativeUv * vec2<f32>(extent) - 0.5;
    let base = vec2<i32>(floor(p));
    let f = fract(p);
    let a = textureLoad(uMap, clamp(base, vec2<i32>(0), extent - 1), 0);
    let b = textureLoad(uMap, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), extent - 1), 0);
    let c = textureLoad(uMap, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), extent - 1), 0);
    let d = textureLoad(uMap, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), extent - 1), 0);
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
    let position = uniforms.domain.xy + uv * uniforms.domain.zw;
    var displacement = vec2<f32>(0.0);
    var chromatic = 0.0;
    for (var i = 0; i < 128; i++) {
        if (i >= i32(uniforms.settings.x)) { break; }
        let a = textureLoad(uSources, vec2<i32>(0, i), 0);
        let b = textureLoad(uSources, vec2<i32>(1, i), 0);
        let c = textureLoad(uSources, vec2<i32>(2, i), 0);
        let d = textureLoad(uSources, vec2<i32>(3, i), 0);
        if (d.w < 0.5 || a.z <= 0.0) { continue; }
        let cs = cos(d.z);
        let sn = sin(d.z);
        let relative = (position - a.xy) / a.z;
        let local = vec2<f32>(cs * relative.x + sn * relative.y, (-sn * relative.x + cs * relative.y) / d.y);
        let radius = length(local);
        let kind = i32(b.x);
        if (radius > 1.0 + select(0.0, b.z, kind == 2)) { continue; }
        let direction = relative / max(length(relative), 0.00001);
        let envelope = pow(max(1.0 - radius, 0.0), b.y);
        var contribution = vec2<f32>(0.0);
        var coverage = envelope;
        if (kind == 0) {
            contribution = direction * envelope * min(1.0, radius * 6.0);
        } else if (kind == 1) {
            contribution = vec2<f32>(-direction.y, direction.x) * envelope * min(1.0, radius * 6.0);
        } else if (kind == 2) {
            let q = (radius - 1.0) / b.z;
            coverage = max(0.0, 1.0 - abs(q));
            contribution = direction * sin(q * 3.14159265359) * coverage * coverage;
        } else if (kind == 3) {
            let q = local * b.w;
            let t = uniforms.settings.y * c.x + c.y;
            let fine = cos(q.x * 1.7 - q.y * 1.3 + t * 0.4);
            let curl = vec2<f32>(sin(q.x + t) * cos(q.y - 0.7 * t) - 0.65 * fine,
                                -cos(q.x + t) * sin(q.y - 0.7 * t) - 0.85 * fine) * 0.5;
            contribution = vec2<f32>(cs * curl.x - sn * curl.y, sn * curl.x + cs * curl.y) * envelope;
        } else {
            contribution = c.zw / max(length(c.zw), 0.00001) * envelope;
        }
        displacement += contribution * a.w;
        chromatic += coverage * d.x;
    }
    if (uniforms.mapSettings.x > 0.5) {
        let mapUv = (position - uniforms.mapDomain.xy) / uniforms.mapDomain.zw;
        if (all(mapUv >= vec2<f32>(0.0)) && all(mapUv <= vec2<f32>(1.0))) {
            var mapped: vec2<f32>;
            if (uniforms.mapSettings.x > 1.5) {
                let texel = 1.0 / vec2<f32>(textureDimensions(uMap));
                let channel = i32(uniforms.mapSettings.z);
                let l = mapValue(mapUv - vec2<f32>(texel.x, 0.0))[channel];
                let r = mapValue(mapUv + vec2<f32>(texel.x, 0.0))[channel];
                let t = mapValue(mapUv - vec2<f32>(0.0, texel.y))[channel];
                let b = mapValue(mapUv + vec2<f32>(0.0, texel.y))[channel];
                mapped = vec2<f32>(r - l, b - t) / (2.0 * texel * uniforms.mapDomain.zw);
            } else {
                mapped = mapValue(mapUv).rg;
            }
            displacement += mapped * uniforms.mapSettings.y;
        }
    }
    displacement *= min(1.0, uniforms.settings.z / max(length(displacement), 0.00001));
    return vec4<f32>(displacement, clamp(chromatic, 0.0, 0.5), 1.0);
}
