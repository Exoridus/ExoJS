uniform highp sampler2D uEmissionField;

// Channel 4 selects the field's RGB as linear emission; channels 0-3 emit one scalar in every color channel.
vec3 fieldEmissionValue(vec2 world) {
    vec4 value = fieldSample(uEmissionField, uniforms.uEmissionDomain, uniforms.uEmissionControls, world);
    int channel = int(uniforms.uEmissionControls.z);
    return clamp((channel > 3 ? value.rgb : vec3(value[channel])) - uniforms.uEmissionControls.w, 0.0, 65504.0);
}

// Emission met along the visible part of a stretch, as radiance: the field's integral over the part
// inside its domain, per emission radius. Sampling follows `fieldIntegral`.
vec3 fieldEmissionAlong(vec2 rayStart, vec2 rayEnd) {
    vec4 domain = uniforms.uEmissionDomain;
    vec2 ray = rayEnd - rayStart;
    vec2 span = fieldClipAxis(rayStart.x, ray.x, domain.x, domain.x + domain.z, vec2(0.0, 1.0));
    span = fieldClipAxis(rayStart.y, ray.y, domain.y, domain.y + domain.w, span);
    if (span.y <= span.x) return vec3(0.0);
    float inside = length(ray) * (span.y - span.x);
    vec2 texel = domain.zw / vec2(textureSize(uEmissionField, 0));
    int count = clamp(int(ceil(inside / min(texel.x, texel.y))), 1, int(uniforms.uEmissionControls.x));
    vec3 total = vec3(0.0);
    for (int i = 0; i < 64; i++) {
        if (i >= count) break;
        total += fieldEmissionValue(rayStart + ray * mix(span.x, span.y, (float(i) + 0.5) / float(count)));
    }
    return uniforms.uEmissionColor.rgb * total * (inside / float(count) * uniforms.uEmissionColor.w);
}
