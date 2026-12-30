@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
    let sampled = textureSample(particleTexture, particleSampler, input.texcoord);
    return associateSampledColor(sampled, uniforms.flags.x > 0.5) * input.color;
}
