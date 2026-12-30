highp vec3 linearToSrgb(highp vec3 value) {
    highp vec3 clamped = max(value, vec3(0.0));
    highp vec3 low = clamped * 12.92;
    highp vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - vec3(0.055);

    return mix(high, low, lessThanEqual(clamped, vec3(0.0031308)));
}
