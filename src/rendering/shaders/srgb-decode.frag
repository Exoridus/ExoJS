highp vec3 srgbToLinear(highp vec3 value) {
    // pow() is undefined for a negative base, and internal HDR work may hand
    // this a negative component.
    highp vec3 clamped = max(value, vec3(0.0));
    highp vec3 low = clamped / 12.92;
    highp vec3 high = pow((clamped + vec3(0.055)) / 1.055, vec3(2.4));

    return mix(high, low, lessThanEqual(clamped, vec3(0.04045)));
}
