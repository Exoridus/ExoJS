@group(2) @binding(1) var uCapture: texture_2d<f32>;
@group(2) @binding(2) var uCaptureSampler: sampler;

struct ParticleInput {
    @location(0) position: vec2<f32>,
    @location(1) center: vec2<f32>,
    @location(6) nodeIndex: u32,
};
struct ParticleOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) opacity: f32,
};
fn particleHash(value: u32) -> u32 {
    var x = value;
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
fn particleRandom(x: u32) -> f32 { return f32(particleHash(x) >> 8u) / 16777216.0; }

@vertex
fn vertexMain(input: ParticleInput) -> ParticleOutput {
    let seed = particleHash(bitcast<u32>(input.center.x) ^ (bitcast<u32>(input.center.y) * 8191u) ^ uniforms.seed);
    let delay = particleRandom(seed) * 0.3;
    let t = clamp((uniforms.motion.z - delay) / (1.0 - delay), 0.0, 1.0);
    let angle = particleRandom(seed + 1u) * 6.28318530718;
    let direction = vec2(cos(angle), sin(angle));
    let normal = vec2(-direction.y, direction.x);
    let distance = uniforms.motion.w * (0.25 + 0.75 * particleRandom(seed + 2u));
    var movement = direction * distance * t + normal * (sin(t * 3.14159265359) * uniforms.motion.w * 0.2);
    movement.y -= uniforms.motion.w * t * t * 0.25;
    var local = (input.position - input.center) * uniforms.motion.xy;
    let spin = (particleRandom(seed + 3u) * 2.0 - 1.0) * t * 4.0;
    local = vec2(cos(spin) * local.x - sin(spin) * local.y, sin(spin) * local.x + cos(spin) * local.y);
    local *= 1.0 - t;
    let position = input.center * uniforms.motion.xy + local + movement;
    var output: ParticleOutput;
    output.position = vec4(exoInstanceClipPosition(position, input.nodeIndex), 0.0, 1.0);
    output.uv = mix(input.position, input.center, smoothstep(0.0, 0.3, t));
    output.uv.y = 0.5 + (output.uv.y - 0.5) * uniforms.orientation;
    output.opacity = 1.0 - smoothstep(0.55, 1.0, t);
    return output;
}

@fragment
fn fragmentMain(input: ParticleOutput) -> @location(0) vec4<f32> {
    return textureSample(uCapture, uCaptureSampler, input.uv) * input.opacity;
}
