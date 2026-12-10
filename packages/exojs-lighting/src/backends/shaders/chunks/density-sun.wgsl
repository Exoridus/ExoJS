// A directional light crosses the medium from the domain edge along its planar direction.
fn mediumSunTransmission(input: VertexOutput) -> vec3<f32> {
    let toward = normalize(input.toLight.xy);
    return mediumTransmit(input.mediumWorld, toward * (uniforms.u_mediumDomain.z + uniforms.u_mediumDomain.w));
}
fn mediumSunScatter(input: VertexOutput) -> vec3<f32> {
    return mediumScatterAt(input.mediumWorld);
}
