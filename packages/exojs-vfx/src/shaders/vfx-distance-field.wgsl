@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
struct JumpUniforms {
    jump: vec4<f32>,
    scale: vec4<f32>,
};
@group(1) @binding(0) var<uniform> flood: JumpUniforms;

// See vfx-distance-field.frag.
@fragment
fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let size = vec2<i32>(flood.scale.zw);
    let p = clamp(vec2<i32>(vUv * flood.scale.zw), vec2<i32>(0), size - 1);
    let own = vec2<f32>(p);
    if (flood.jump.x < 0.5) {
        let extent = vec2<i32>(textureDimensions(uTexture));
        let mask = textureLoad(uTexture, clamp(vec2<i32>(vUv * vec2<f32>(extent)), vec2<i32>(0), extent - 1), 0);
        if (mask[i32(flood.jump.w)] > flood.jump.z) { return vec4<f32>(own, -1.0, -1.0); }
        return vec4<f32>(-1.0, -1.0, own);
    }
    var best = textureLoad(uTexture, p, 0);
    if (flood.jump.x < 1.5) {
        var inner = select(dot(best.xy - own, best.xy - own), 1e20, best.x < 0.0);
        var outer = select(dot(best.zw - own, best.zw - own), 1e20, best.z < 0.0);
        let stride = i32(flood.jump.y);
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let q = p + vec2<i32>(x, y) * stride;
                if (any(q < vec2<i32>(0)) || any(q >= size)) { continue; }
                let c = textureLoad(uTexture, q, 0);
                var d = dot(c.xy - own, c.xy - own);
                if (c.x >= 0.0 && d < inner) { inner = d; best.x = c.x; best.y = c.y; }
                d = dot(c.zw - own, c.zw - own);
                if (c.z >= 0.0 && d < outer) { outer = d; best.z = c.z; best.w = c.w; }
            }
        }
        return best;
    }
    let halfTexel = 0.5 * min(flood.scale.x, flood.scale.y);
    let inside = best.x == own.x && best.y == own.y;
    let seed = select(best.xy, best.zw, inside);
    let d = select(length((seed - own) * flood.scale.xy) - halfTexel, 16000.0, seed.x < 0.0);
    return vec4<f32>(clamp(select(d, -d, inside), -16000.0, 16000.0), 0.0, 0.0, 0.0);
}
