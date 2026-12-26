fn exo_insideUv(uv: vec2f) -> f32 {
    return step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
}
