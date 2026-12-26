fn exo_snapBoundary(value: f32, scale: f32) -> f32 {
    if (abs(scale) < 1e-6) { return value; }
    return floor(value * scale + 0.5) / scale;
}
