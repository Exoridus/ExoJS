@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> accumulator: array<atomic<i32>>;
const SCALE = 16384.0;
@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
    let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
    return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}
fn cell(position: vec4<f32>) -> vec2<i32> { return vec2<i32>(position.xy); }
fn offset(c: vec2<i32>) -> u32 { return u32(c.y) * textureDimensions(source).x + u32(c.x); }
// Velocity faces receive planes 0 and 1.
@fragment
fn applyVelocity(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let c = cell(position);
    let n = textureDimensions(source).x * textureDimensions(source).y;
    let old = textureLoad(source, c, 0);
    let change = vec2<f32>(f32(atomicLoad(&accumulator[offset(c)])), f32(atomicLoad(&accumulator[n + offset(c)])));
    return vec4<f32>(old.rg + change / SCALE, old.ba);
}
// Scalars receive planes 2 and 3; this pass runs second and clears all four planes.
@fragment
fn applyScalars(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    let c = cell(position);
    let n = textureDimensions(source).x * textureDimensions(source).y;
    let old = textureLoad(source, c, 0);
    let at = offset(c);
    let change = vec2<f32>(f32(atomicLoad(&accumulator[2u * n + at])), f32(atomicLoad(&accumulator[3u * n + at])));
    for (var plane = 0u; plane < 4u; plane++) { atomicStore(&accumulator[plane * n + at], 0); }
    return vec4<f32>(old.rg + change / SCALE, old.ba);
}
