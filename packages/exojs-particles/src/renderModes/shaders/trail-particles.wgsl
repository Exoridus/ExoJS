struct ProjectionUniforms {
    projection: mat4x4<f32>,
    translation: mat4x4<f32>,
    flags: vec4<f32>,
    localBounds: vec4<f32>,    // quadMin.xy, quadSize.xy - unused by this mode
    uvBounds: vec4<f32>,       // uvMin.xy, uvMax.xy - unused by this mode
    tint: vec4<f32>,           // linear RGB, straight alpha; appended at byte 176
};

@group(0) @binding(0)
var<uniform> uniforms: ProjectionUniforms;

@group(1) @binding(0)
var particleTexture: texture_2d<f32>;

@group(1) @binding(1)
var particleSampler: sampler;

// Per-vertex attributes (two vertices per recorded trail position, 20 bytes each).
struct VertexInput {
    @location(0) position: vec2<f32>,         // strip vertex in system-local space
    @location(1) texcoord: vec2<f32>,         // u along the trail, v across it
    @location(2) color: vec4<f32>,            // particle tint, alpha already faded towards the tail
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) texcoord: vec2<f32>,
    @location(1) color: vec4<f32>,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    var output: VertexOutput;

    // Every trail is expanded on the CPU from the particle's recorded positions,
    // so each vertex carries its final system-local position and there is no
    // per-particle transform to rebuild here.
    output.position = uniforms.projection * uniforms.translation * vec4<f32>(input.position, 0.0, 1.0);
    output.texcoord = input.texcoord;

    // input.color.rgb is the authored sRGB tint byte-for-byte, not yet
    // decoded; decode it to linear before it is premultiplied and
    // interpolated.
    let linearTint = srgbToLinear(input.color.rgb) * uniforms.tint.rgb;
    let alpha = input.color.a * uniforms.tint.a;
    output.color = vec4(linearTint * alpha, alpha);

    return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let sample = textureSample(particleTexture, particleSampler, input.texcoord);
    let premultipliedSample = select(sample, vec4(sample.rgb * sample.a, sample.a), uniforms.flags.x > 0.5);

    return premultipliedSample * input.color;
}
