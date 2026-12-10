in vec2 v_mediumWorld;

// A directional light crosses the medium from the domain edge along its planar direction.
vec3 mediumSunTransmission() {
    vec2 toward = normalize(v_toLight.xy);
    return mediumTransmit(v_mediumWorld, toward * (uniforms.u_mediumDomain.z + uniforms.u_mediumDomain.w));
}
vec3 mediumSunScatter() {
    return mediumScatterAt(v_mediumWorld);
}
