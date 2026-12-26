highp float exo_snapBoundary(highp float value, highp float scale) {
    if (abs(scale) < 1e-6) return value;
    return floor(value * scale + 0.5) / scale;
}
