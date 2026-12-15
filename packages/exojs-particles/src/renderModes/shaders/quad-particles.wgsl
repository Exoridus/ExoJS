struct ProjectionUniforms {
    projection: mat4x4<f32>,
    translation: mat4x4<f32>,
    flags: vec4<f32>,
    localBounds: vec4<f32>,    // quadMin.xy, quadSize.xy
    uvBounds: vec4<f32>,       // uvMin.xy, uvMax.xy
    tint: vec4<f32>,           // linear RGB, straight alpha; appended at byte 176
};

@group(0) @binding(0)
var<uniform> uniforms: ProjectionUniforms;

@group(1) @binding(0)
var particleTexture: texture_2d<f32>;

@group(1) @binding(1)
var particleSampler: sampler;

// Per-instance attributes (one entry per particle, 40 bytes total).
struct VertexInput {
    @builtin(vertex_index) vertexIndex: u32,
    @location(0) translation: vec2<f32>,
    @location(1) scale: vec2<f32>,
    @location(2) rotation: f32,
    @location(3) color: vec4<f32>,
    @location(4) uvMin: vec2<f32>,            // pre-resolved frame UV (top-left)
    @location(5) uvMax: vec2<f32>,            // pre-resolved frame UV (bottom-right)
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) texcoord: vec2<f32>,
    @location(1) color: vec4<f32>,
};

@vertex
fn vertexMain(input: VertexInput) -> VertexOutput {
    let quadMin = uniforms.localBounds.xy;
    let quadSize = uniforms.localBounds.zw;

    // Unit-quad corner from the index buffer's value: 0 -> (0,0), 1 -> (1,0),
    // 2 -> (1,1), 3 -> (0,1) — the same mapping the GLSL derives from gl_VertexID.
    let unitPosition = vec2<f32>(
        f32(((input.vertexIndex + 1u) >> 1u) & 1u),
        f32(input.vertexIndex >> 1u)
    );

    let localPosition = quadMin + (unitPosition * quadSize);
    let radians = radians(input.rotation);
    let sinValue = sin(radians);
    let cosValue = cos(radians);
    let rotated = vec2<f32>(
        (localPosition.x * (input.scale.x * cosValue)) + (localPosition.y * (input.scale.y * sinValue)) + input.translation.x,
        (localPosition.x * (input.scale.x * -sinValue)) + (localPosition.y * (input.scale.y * cosValue)) + input.translation.y
    );

    var output: VertexOutput;

    output.position = uniforms.projection * uniforms.translation * vec4<f32>(rotated, 0.0, 1.0);
    output.texcoord = input.uvMin + ((input.uvMax - input.uvMin) * unitPosition);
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
