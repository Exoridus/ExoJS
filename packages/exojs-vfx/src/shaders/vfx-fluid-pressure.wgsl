struct Parameters {
    // width, height, fused sweeps per dispatch, smoother (0 damped Jacobi, 1 red-black Gauss-Seidel)
    size: vec4<u32>,
    // x and y neighbor weights, right-hand-side scale, relaxation factor
    weights: vec4<f32>,
};
@group(0) @binding(0) var<uniform> parameters: Parameters;
@group(0) @binding(1) var<storage, read> source: array<f32>;
@group(0) @binding(2) var<storage, read_write> destination: array<f32>;
@group(0) @binding(3) var divergenceTexture: texture_2d<f32>;
@group(0) @binding(4) var solidTexture: texture_2d<f32>;
const STRIDE = 32u;
var<workgroup> tileA: array<f32, 1024>;
var<workgroup> tileB: array<f32, 1024>;
var<workgroup> tileSolid: array<f32, 1024>;
fn neighbor(n: u32, w: f32, parity: u32) -> vec2<f32> {
    if (tileSolid[n] > 0.5) { return vec2<f32>(0.0); }
    return vec2<f32>(w, w * select(tileA[n], tileB[n], parity == 1u));
}
fn relaxedValue(index: u32, rhs: f32, parity: u32) -> f32 {
    if (tileSolid[index] > 0.5) { return 0.0; }
    let wx = parameters.weights.x;
    let wy = parameters.weights.y;
    let sum = neighbor(index - 1u, wx, parity) + neighbor(index + 1u, wx, parity) + neighbor(index - STRIDE, wy, parity) + neighbor(index + STRIDE, wy, parity);
    if (sum.x <= 0.0) { return 0.0; }
    let old = select(tileA[index], tileB[index], parity == 1u);
    return clamp(mix(old, (sum.y - rhs) / sum.x, parameters.weights.w), -2048.0, 2048.0);
}
@compute @workgroup_size(16, 16)
fn relax(@builtin(local_invocation_id) local: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>) {
    let size = vec2<i32>(i32(parameters.size.x), i32(parameters.size.y));
    let sweeps = parameters.size.z;
    let redBlack = parameters.size.w == 1u;
    let halo = sweeps * select(1u, 2u, redBlack);
    let extent = 16u + 2u * halo;
    let origin = vec2<i32>(group.xy) * 16 - vec2<i32>(i32(halo));
    var rhs = array<f32, 4>(0.0, 0.0, 0.0, 0.0);
    for (var k = 0u; k < 4u; k++) {
        let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
        if (t.x < extent && t.y < extent) {
            let g = origin + vec2<i32>(t);
            let inside = all(g >= vec2<i32>(0)) && all(g < size);
            let index = t.y * STRIDE + t.x;
            var solid = 1.0;
            var value = 0.0;
            if (inside) {
                solid = select(0.0, 1.0, textureLoad(solidTexture, g, 0).r > 0.5);
                rhs[k] = textureLoad(divergenceTexture, g, 0).r * parameters.weights.z;
                value = select(source[u32(g.y * size.x + g.x)], 0.0, solid > 0.5);
            }
            tileSolid[index] = solid;
            tileA[index] = value;
            tileB[index] = value;
        }
    }
    workgroupBarrier();
    var parity = 0u;
    for (var sweep = 0u; sweep < sweeps; sweep++) {
        for (var phase = 0u; phase < select(1u, 2u, redBlack); phase++) {
            let margin = select(sweep + 1u, 2u * sweep + phase + 1u, redBlack);
            for (var k = 0u; k < 4u; k++) {
                let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
                if (t.x >= margin && t.y >= margin && t.x + margin < extent && t.y + margin < extent) {
                    let g = origin + vec2<i32>(t);
                    let index = t.y * STRIDE + t.x;
                    if (!redBlack) {
                        let value = relaxedValue(index, rhs[k], parity);
                        if (parity == 0u) { tileB[index] = value; } else { tileA[index] = value; }
                    } else if (u32((g.x + g.y) & 1) == phase) {
                        tileA[index] = relaxedValue(index, rhs[k], 0u);
                    }
                }
            }
            workgroupBarrier();
        }
        if (!redBlack) { parity = 1u - parity; }
    }
    for (var k = 0u; k < 4u; k++) {
        let t = local.xy + vec2<u32>(16u * (k & 1u), 16u * (k >> 1u));
        let g = origin + vec2<i32>(t);
        let interior = t.x >= halo && t.y >= halo && t.x < halo + 16u && t.y < halo + 16u;
        if (interior && all(g < size)) {
            let index = t.y * STRIDE + t.x;
            destination[u32(g.y * size.x + g.x)] = select(tileA[index], tileB[index], parity == 1u);
        }
    }
}
@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
    let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}
@fragment
fn writePressure(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let c = vec2<u32>(position.xy);
    return vec4<f32>(source[c.y * parameters.size.x + c.x], 0.0, 0.0, 1.0);
}
