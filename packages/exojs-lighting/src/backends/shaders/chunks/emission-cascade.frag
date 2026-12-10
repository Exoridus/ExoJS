uniform highp sampler2D uEmissionField;

// Emission met along the visible part of a stretch, as radiance: the field's integral over the part
// inside its domain, per emission radius.
vec3 fieldEmissionAlong(vec2 rayStart, vec2 rayEnd) {
    return uniforms.uEmissionColor.rgb * (fieldIntegral(uEmissionField, uniforms.uEmissionDomain, uniforms.uEmissionControls, rayStart, rayEnd).x * uniforms.uEmissionColor.w);
}
