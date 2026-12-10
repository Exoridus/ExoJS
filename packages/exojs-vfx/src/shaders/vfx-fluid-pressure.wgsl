struct Parameters {
    // width, height, fused sweeps per dispatch
    size: vec4<u32>,
    // x and y nb weights, right-hand-side scale, relaxation factor
    weights: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Parameters;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;
@group(0) @binding(3) var dv: texture_2d<f32>;
@group(0) @binding(4) var sl: texture_2d<f32>;
const S = 32u;
var<workgroup> tl: array<array<f32, 1024>, 2>;
var<workgroup> ts: array<f32, 1024>;
fn nb(n: u32, w: f32, pr: u32) -> vec2<f32> {
    return select(vec2<f32>(w, w * tl[pr][n]), vec2<f32>(0.0), ts[n] > 0.5);
}
@compute @workgroup_size(16, 16)
fn relax(@builtin(local_invocation_id) local: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>) {
    let size = vec2<i32>(u.size.xy);
    let halo = u.size.z;
    let ex = 16u + 2u * halo;
    let origin = vec2<i32>(group.xy) * 16 - vec2<i32>(i32(halo));
    var rhs = array<f32, 4>(0.0, 0.0, 0.0, 0.0);
    for (var k = 0u; k < 4u; k++) {
        let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
        let g = origin + vec2<i32>(t);
        if (t.x < ex && t.y < ex) {
            let index = t.y * S + t.x;
            let inside = all(g >= vec2<i32>(0)) && all(g < size);
            let solid = !inside || textureLoad(sl, g, 0).r > 0.5;
            ts[index] = select(0.0, 1.0, solid);
            if (inside) { rhs[k] = textureLoad(dv, g, 0).r * u.weights.z; }
            let value = select(src[u32(g.y * size.x + g.x)], 0.0, solid);
            tl[0][index] = value;
            tl[1][index] = value;
        }
    }
    workgroupBarrier();
    var pr = 0u;
    for (var sw = 0u; sw < halo; sw++) {
        for (var k = 0u; k < 4u; k++) {
            let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
            let mg = sw + 1u;
            let index = t.y * S + t.x;
            if (t.x >= mg && t.y >= mg && t.x + mg < ex && t.y + mg < ex && ts[index] < 0.5) {
                let wx = u.weights.x;
                let wy = u.weights.y;
                let sum = nb(index - 1u, wx, pr) + nb(index + 1u, wx, pr) + nb(index - S, wy, pr) + nb(index + S, wy, pr);
                tl[1u - pr][index] = select(0.0, clamp(mix(tl[pr][index], (sum.y - rhs[k]) / sum.x, u.weights.w), -2048.0, 2048.0), sum.x > 0.0);
            }
        }
        workgroupBarrier();
        pr = 1u - pr;
    }
    for (var k = 0u; k < 4u; k++) {
        let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
        let g = origin + vec2<i32>(t);
        if (t.x >= halo && t.y >= halo && t.x < halo + 16u && t.y < halo + 16u && all(g < size)) {
            dst[u32(g.y * size.x + g.x)] = tl[pr][t.y * S + t.x];
        }
    }
}
@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
    return vec4<f32>(vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u)) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn writePressure(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let c = vec2<u32>(position.xy);
    return vec4<f32>(src[c.y * u.size.x + c.x], 0.0, 0.0, 1.0);
}
