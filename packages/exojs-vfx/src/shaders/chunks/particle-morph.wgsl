@group(2) @binding(1) var uOutgoing: texture_2d<f32>;
@group(2) @binding(2) var uOutgoingSampler: sampler;
@group(2) @binding(3) var uIncoming: texture_2d<f32>;
@group(2) @binding(4) var uIncomingSampler: sampler;

struct MorphInput {
    @location(0) origin: vec2<f32>,
    @location(1) destination: vec2<f32>,
    @location(2) cell: vec4<f32>,
    @location(6) nodeIndex: u32,
};
struct MorphOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) sourceUv: vec2<f32>,
    @location(1) destinationUv: vec2<f32>,
    @location(2) blend: f32,
};
fn morphHash(value: u32) -> u32 {
    var x = value;
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
fn morphRandom(x: u32) -> f32 { return f32(morphHash(x) >> 8u) / 16777216.0; }

@vertex
fn vertexMain(input: MorphInput) -> MorphOutput {
    // The cell index rides in the four color bytes, low byte first.
    let cell = vec4<u32>(round(input.cell * 255.0));
    let seed = morphHash((cell.x | (cell.y << 8u) | (cell.z << 16u) | (cell.w << 24u)) ^ uniforms.seed);
    let delay = morphRandom(seed) * 0.35;
    let t = clamp((uniforms.motion.z - delay) / (1.0 - delay), 0.0, 1.0);
    let angle = morphRandom(seed + 1u) * 6.28318530718;
    let wave = sin(t * 3.14159265359);
    let swing = vec2(cos(angle), sin(angle)) * uniforms.motion.w * wave * wave;
    let position = mix(input.origin, input.destination, t * t * (3.0 - 2.0 * t)) * uniforms.motion.xy + swing;
    var output: MorphOutput;
    output.position = vec4(exoInstanceClipPosition(position, input.nodeIndex), 0.0, 1.0);
    output.sourceUv = vec2(input.origin.x, 0.5 + (input.origin.y - 0.5) * uniforms.orientation);
    output.destinationUv = vec2(input.destination.x, 0.5 + (input.destination.y - 0.5) * uniforms.orientation);
    output.blend = smoothstep(0.3, 0.7, t);
    return output;
}

@fragment
fn fragmentMain(input: MorphOutput) -> @location(0) vec4<f32> {
    // Sample both captures in uniform control flow before mixing.
    let outgoing = textureSample(uOutgoing, uOutgoingSampler, input.sourceUv);
    let incoming = textureSample(uIncoming, uIncomingSampler, input.destinationUv);
    return mix(outgoing, incoming, input.blend);
}
